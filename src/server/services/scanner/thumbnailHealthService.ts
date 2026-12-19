import fs from 'fs';
import path from 'path';
import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { logger } from '../../logger.ts';
import { ensureWebpThumbnail, resolveImageDiskPath } from './scannerMediaUtils.ts';

const MIN_VALID_WEBP_BYTES = 24;
const PERIODIC_VERIFY_INTERVAL_MS = 30 * 60 * 1000;
const STALE_TMP_AGE_MS = 5 * 60 * 1000;

export interface ThumbnailVerifyResult {
  mode: 'full' | 'recent';
  scanned: number;
  valid: number;
  repaired: number;
  missingOriginal: number;
  failed: number;
  skippedAlreadyRunning?: boolean;
  durationMs: number;
}

let activeVerifyPromise: Promise<ThumbnailVerifyResult> | null = null;
let thumbnailHealthTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Validates the 12-byte RIFF/WEBP header and declared chunk length against file size.
 * Catches 0-byte, corrupt, and mid-write truncated WebP files without invoking Sharp.
 */
function hasValidWebpHeader(header: Buffer, fileSize: number): boolean {
  if (header.length < 12 || fileSize < MIN_VALID_WEBP_BYTES) return false;
  if (header.toString('ascii', 0, 4) !== 'RIFF') return false;
  if (header.toString('ascii', 8, 12) !== 'WEBP') return false;
  const declaredChunkSize = header.readUInt32LE(4);
  if (declaredChunkSize < 12) return false;
  return fileSize >= declaredChunkSize + 8;
}

/** Synchronous WebP header + length check for hot HTTP serving paths. */
export function isValidWebpThumbnailSync(filePath: string): boolean {
  let fd: number | null = null;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < MIN_VALID_WEBP_BYTES) return false;
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, header, 0, 12, 0);
    if (bytesRead < 12) return false;
    return hasValidWebpHeader(header, stat.size);
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

/** Async WebP header + length check for background scans and atomic write verification. */
export async function isValidWebpThumbnail(filePath: string): Promise<boolean> {
  let fh: fs.promises.FileHandle | null = null;
  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile() || stat.size < MIN_VALID_WEBP_BYTES) return false;
    fh = await fs.promises.open(filePath, 'r');
    const header = Buffer.alloc(12);
    const { bytesRead } = await fh.read(header, 0, 12, 0);
    if (bytesRead < 12) return false;
    return hasValidWebpHeader(header, stat.size);
  } catch {
    return false;
  } finally {
    if (fh) {
      await fh.close().catch(() => {});
    }
  }
}

/** Removes orphaned `.tmp` files left behind if the server crashed mid-thumbnail write. */
export async function cleanupStaleThumbnailTempFiles(): Promise<number> {
  let removed = 0;
  try {
    const entries = await fs.promises.readdir(appConfig.thumbnailPath);
    const cutoffMs = Date.now() - STALE_TMP_AGE_MS;
    for (const name of entries) {
      if (!name.endsWith('.tmp')) continue;
      const fullPath = path.join(appConfig.thumbnailPath, name);
      const stat = await fs.promises.stat(fullPath).catch(() => null);
      if (stat && stat.isFile() && stat.mtimeMs < cutoffMs) {
        await fs.promises.unlink(fullPath).catch(() => {});
        removed += 1;
      }
    }
  } catch {
    // Directory may not exist yet on first run
  }
  return removed;
}

/**
 * Verifies WebP thumbnails for either recently indexed images (lightweight 30-min sweep)
 * or the entire library (startup / manual repair), atomically rebuilding any missing or corrupt files.
 */
export async function verifyAndRepairThumbnails(options?: {
  mode?: 'full' | 'recent';
  recentHours?: number;
}): Promise<ThumbnailVerifyResult> {
  const mode = options?.mode ?? 'full';
  const recentHours = Math.max(1, Math.round(options?.recentHours ?? 48));

  if (activeVerifyPromise) {
    return {
      mode,
      scanned: 0,
      valid: 0,
      repaired: 0,
      missingOriginal: 0,
      failed: 0,
      skippedAlreadyRunning: true,
      durationMs: 0,
    };
  }

  const run = async (): Promise<ThumbnailVerifyResult> => {
    const startMs = Date.now();
    let scanned = 0;
    let valid = 0;
    let repaired = 0;
    let missingOriginal = 0;
    let failed = 0;

    try {
      await cleanupStaleThumbnailTempFiles();

      const cutoffIso = new Date(Date.now() - recentHours * 60 * 60 * 1000).toISOString();
      const rows = (
        mode === 'recent'
          ? db
              .prepare(
                `SELECT id, content_hash, relative_path, thumbnail_path, COALESCE(is_uploaded_reference, 0) AS is_uploaded_reference
                 FROM images
                 WHERE is_missing = 0 AND (created_at >= ? OR file_mtime >= ?)
                 ORDER BY id DESC`
              )
              .all(cutoffIso, cutoffIso)
          : db
              .prepare(
                `SELECT id, content_hash, relative_path, thumbnail_path, COALESCE(is_uploaded_reference, 0) AS is_uploaded_reference
                 FROM images
                 WHERE is_missing = 0
                 ORDER BY id DESC`
              )
              .all()
      ) as Array<{
        id: number;
        content_hash: string;
        relative_path: string;
        thumbnail_path: string | null;
        is_uploaded_reference: number;
      }>;

      const updateStmt = db.prepare('UPDATE images SET thumbnail_path = ? WHERE id = ?');

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        scanned += 1;
        const expectedThumb = path.join(appConfig.thumbnailPath, `${row.content_hash}.webp`);
        const healthy = await isValidWebpThumbnail(expectedThumb);

        if (healthy) {
          valid += 1;
          if (row.thumbnail_path !== expectedThumb) {
            updateStmt.run(expectedThumb, row.id);
          }
          if (i % 50 === 0) {
            await new Promise((resolve) => setImmediate(resolve));
          }
          continue;
        }

        const origPath = resolveImageDiskPath(row);
        if (!fs.existsSync(origPath)) {
          missingOriginal += 1;
          continue;
        }

        const { thumbPath } = await ensureWebpThumbnail(origPath, row.content_hash, true);
        if (thumbPath && (await isValidWebpThumbnail(thumbPath))) {
          updateStmt.run(thumbPath, row.id);
          repaired += 1;
        } else {
          failed += 1;
        }
        // Yield after each Sharp rebuild so gallery requests stay responsive
        await new Promise((resolve) => setImmediate(resolve));
      }

      if (repaired > 0 || failed > 0) {
        logger.info(
          'Thumbnails',
          `Verify (${mode}) checked ${scanned} image(s): repaired=${repaired}, failed=${failed}, missingOriginal=${missingOriginal} in ${Date.now() - startMs}ms`
        );
      }
    } catch (err) {
      logger.warn('Thumbnails', `Thumbnail verification (${mode}) encountered an error`, err);
    }

    return {
      mode,
      scanned,
      valid,
      repaired,
      missingOriginal,
      failed,
      durationMs: Date.now() - startMs,
    };
  };

  activeVerifyPromise = run().finally(() => {
    activeVerifyPromise = null;
  });
  return activeVerifyPromise;
}

/** Starts the lightweight 30-minute thumbnail health check for recently generated images. */
export function startThumbnailHealthScheduler(): void {
  if (thumbnailHealthTimer) return;
  thumbnailHealthTimer = setInterval(() => {
    verifyAndRepairThumbnails({ mode: 'recent', recentHours: 48 }).catch(() => {});
  }, PERIODIC_VERIFY_INTERVAL_MS);
}

/** Stops the periodic thumbnail health scheduler during server shutdown. */
export function stopThumbnailHealthScheduler(): void {
  if (thumbnailHealthTimer) {
    clearInterval(thumbnailHealthTimer);
    thumbnailHealthTimer = null;
  }
}
