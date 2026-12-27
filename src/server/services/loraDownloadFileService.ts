import fs from 'fs';
import path from 'path';
import { db } from '../db.ts';
import { appConfig } from '../config.ts';
import { logger } from '../logger.ts';
import { MODEL_EXTS } from './fsWalkService.ts';
import { invalidateInstalledModelsCache } from './civitai/models/civitaiModelEnrichmentService.ts';
import { invalidateStorageUsageStatsCache } from './storageStatsService.ts';
import { recomputeImageDependencyStatus } from './scannerService.ts';
import { notifyWorkspaceDataChanged } from './liveMonitor/liveMonitorState.ts';

export interface LoraDownloadSourceCheck {
  filename: string;
  downloadUrl?: string | null;
  civitaiId?: string | null;
  civitaiVersionId?: string | null;
  civitaiUrl?: string | null;
  hfRepoId?: string | null;
}

export interface LoraLatestDownloadJobSummary {
  provider: string;
  sourceUrl: string | null;
  civitaiVersionId: string | null;
  hfRepoId: string | null;
}

export interface DeleteLoraDownloadResult {
  deleted: boolean;
  freedBytes: number;
  deletedPath: string | null;
  stillInstalledInComfy: boolean;
}

/** Returns true strictly when `targetPath` resolves inside `rootDir` (never equal to root). */
export function isPathStrictlyInsideDir(
  targetPath: string | null | undefined,
  rootDir: string | null | undefined
): boolean {
  if (!targetPath || !rootDir) return false;
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(rootDir);
  if (resolvedTarget === resolvedRoot) return false;
  return resolvedTarget.startsWith(resolvedRoot + path.sep);
}

/**
 * Resolves a verified regular model file strictly confined inside `DOWNLOADS_DIR`
 * (guards against path traversal, symlinks outside downloads, and non-model files).
 */
export function resolveDeletableLoraDownloadPath(row: {
  filename: string;
  filePath?: string | null;
  downloadFilePath?: string | null;
}): string | null {
  const downloadsRoot = appConfig.downloadsDir ? path.resolve(appConfig.downloadsDir) : '';
  if (!downloadsRoot) return null;

  const safeBase = path.basename(String(row.filename || '').trim());
  const candidates = [
    row.downloadFilePath,
    row.filePath,
    safeBase ? path.join(downloadsRoot, 'loras', safeBase) : null,
  ].filter((p): p is string => Boolean(p && p.trim()));

  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (!isPathStrictlyInsideDir(resolved, downloadsRoot)) continue;
    const ext = path.extname(resolved).toLowerCase();
    if (!MODEL_EXTS.has(ext)) continue;

    try {
      const lstat = fs.lstatSync(resolved);
      if (!lstat.isFile() || lstat.isSymbolicLink()) continue;
      // Double-check canonical realpath stays inside downloads root
      const realRoot = fs.realpathSync(downloadsRoot);
      const realTarget = fs.realpathSync(resolved);
      if (!isPathStrictlyInsideDir(realTarget, realRoot)) continue;
      return resolved;
    } catch {
      // File missing or unreadable
    }
  }

  return null;
}

/**
 * Checks whether a separate copy of the LoRA exists inside `COMFYUI_MODELS_DIR`
 * outside `DOWNLOADS_DIR`.
 */
export function resolveReadOnlyComfyLoraPath(row: {
  filename: string;
  filePath?: string | null;
}): string | null {
  const comfyRoot = appConfig.comfyuiModelsDir ? path.resolve(appConfig.comfyuiModelsDir) : '';
  const downloadsRoot = appConfig.downloadsDir ? path.resolve(appConfig.downloadsDir) : '';
  if (!comfyRoot) return null;

  const safeBase = path.basename(String(row.filename || '').trim());
  const candidates = [
    row.filePath,
    safeBase ? path.join(comfyRoot, 'loras', safeBase) : null,
  ].filter((p): p is string => Boolean(p && p.trim()));

  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (!isPathStrictlyInsideDir(resolved, comfyRoot)) continue;
    if (downloadsRoot && isPathStrictlyInsideDir(resolved, downloadsRoot)) continue;
    try {
      const st = fs.statSync(resolved);
      if (st.isFile() && st.size > 0) return resolved;
    } catch {
      // Not present in COMFYUI_MODELS_DIR
    }
  }
  return null;
}

/**
 * Loads the latest Civitai/Hugging Face download job metadata per lowercase filename
 * so catalog builders can detect redownloadability in O(1) per LoRA.
 */
export function loadLatestLoraDownloadJobMap(): Map<string, LoraLatestDownloadJobSummary> {
  const rows = db
    .prepare(
      `SELECT provider, source_url, destination_path, payload_json
       FROM download_jobs
       WHERE provider IN ('civitai', 'huggingface')
       ORDER BY id DESC`
    )
    .all() as Array<{
    provider: string;
    source_url: string | null;
    destination_path: string | null;
    payload_json: string | null;
  }>;

  const map = new Map<string, LoraLatestDownloadJobSummary>();
  for (const r of rows) {
    const fname = path.basename(String(r.destination_path || '')).toLowerCase();
    if (!fname || map.has(fname)) continue;
    let civitaiVersionId: string | null = null;
    let hfRepoId: string | null = null;
    if (r.payload_json) {
      try {
        const parsed = JSON.parse(r.payload_json) as {
          civitaiMeta?: { civitaiVersionId?: string | null };
          hfRepoId?: string | null;
        };
        civitaiVersionId = parsed?.civitaiMeta?.civitaiVersionId || null;
        hfRepoId = parsed?.hfRepoId || null;
      } catch {
        // Ignore malformed legacy payload JSON
      }
    }
    map.set(fname, {
      provider: r.provider,
      sourceUrl: r.source_url || null,
      civitaiVersionId,
      hfRepoId,
    });
  }
  return map;
}

/**
 * Determines whether a LoRA has a resolvable Civitai or Hugging Face download URL
 * (matching `modelRedownloadService` rules so the Redownload button is always actionable).
 */
export function detectLoraRedownloadProvider(
  row: LoraDownloadSourceCheck,
  latestJob?: LoraLatestDownloadJobSummary | null
): 'civitai' | 'huggingface' | null {
  const directUrl = row.downloadUrl?.trim() || '';
  const jobUrl = latestJob?.sourceUrl?.trim() || '';
  const civitaiVersionId = row.civitaiVersionId?.trim() || latestJob?.civitaiVersionId?.trim() || '';
  const hfRepoId = row.hfRepoId?.trim() || latestJob?.hfRepoId?.trim() || '';

  const hasHttpUrl =
    /^https?:\/\//i.test(directUrl) ||
    /^https?:\/\//i.test(jobUrl) ||
    Boolean(civitaiVersionId) ||
    Boolean(hfRepoId);
  if (!hasHttpUrl) return null;

  if (latestJob?.provider === 'civitai' || latestJob?.provider === 'huggingface') {
    return latestJob.provider;
  }
  const combinedUrl = `${directUrl} ${jobUrl}`.toLowerCase();
  if (
    combinedUrl.includes('civitai.com') ||
    combinedUrl.includes('civitai.red') ||
    Boolean(civitaiVersionId) ||
    Boolean(row.civitaiId)
  ) {
    return 'civitai';
  }
  if (combinedUrl.includes('huggingface.co') || Boolean(hfRepoId)) {
    return 'huggingface';
  }
  return null;
}

/**
 * Deletes a LoRA's `.safetensors` (or weight) file strictly inside `DOWNLOADS_DIR` and marks
 * the LoRA hidden in Couchy. Preserves all metadata and Civitai/HF redownload provenance.
 */
export function deleteLoraDownloadedFileAndHide(loraName: string): DeleteLoraDownloadResult {
  const cleanName = loraName.trim();
  if (!cleanName) {
    throw new Error('loraName is required');
  }

  const row = db
    .prepare(
      `SELECT id, filename, file_path, download_file_path, is_installed
       FROM models
       WHERE LOWER(filename) = LOWER(?)`
    )
    .get(cleanName) as
    | {
        id: number;
        filename: string;
        file_path: string | null;
        download_file_path: string | null;
        is_installed: number;
      }
    | undefined;

  const targetPath = resolveDeletableLoraDownloadPath({
    filename: row?.filename || cleanName,
    filePath: row?.file_path ?? null,
    downloadFilePath: row?.download_file_path ?? null,
  });

  if (!targetPath) {
    throw new Error('This LoRA file is not present in Couchy’s model downloads folder.');
  }

  // Guard against deleting a file while an active download job is streaming into it
  const activeJob = db
    .prepare(
      `SELECT id FROM download_jobs
       WHERE LOWER(destination_path) = LOWER(?)
         AND status IN ('downloading', 'queued')
       LIMIT 1`
    )
    .get(targetPath) as { id: number } | undefined;
  if (activeJob) {
    throw new Error('Cannot delete this LoRA while a download for it is currently active.');
  }

  const st = fs.statSync(targetPath);
  fs.unlinkSync(targetPath);
  const freedBytes = st.size;

  db.prepare('DELETE FROM downloaded_model_copies WHERE LOWER(download_path) = LOWER(?)').run(
    targetPath
  );

  const comfyCopyPath = resolveReadOnlyComfyLoraPath({
    filename: row?.filename || cleanName,
    filePath: row?.file_path ?? null,
  });
  const stillInstalledInComfy = Boolean(comfyCopyPath);

  if (row) {
    if (stillInstalledInComfy && comfyCopyPath) {
      db.prepare(
        `UPDATE models
         SET is_hidden = 1,
             download_file_path = NULL,
             file_path = ?,
             is_installed = 1,
             last_seen_at = datetime('now')
         WHERE id = ?`
      ).run(comfyCopyPath, row.id);
    } else {
      db.prepare(
        `UPDATE models
         SET is_hidden = 1,
             is_installed = 0,
             file_path = NULL,
             comfyui_path = NULL,
             download_file_path = NULL,
             last_seen_at = datetime('now')
         WHERE id = ?`
      ).run(row.id);
    }
  } else {
    db.prepare(
      `INSERT INTO models (name, filename, model_type, lora_category, is_hidden, is_installed)
       VALUES (?, ?, 'lora', 'unclassified', 1, 0)
       ON CONFLICT(filename) DO UPDATE SET
         is_hidden = 1,
         is_installed = 0,
         file_path = NULL,
         comfyui_path = NULL,
         download_file_path = NULL`
    ).run(cleanName.replace(/\.(safetensors|pt|ckpt)$/i, ''), cleanName);
  }

  // Recompute dependency status on images using this LoRA if it is no longer installed
  if (!stillInstalledInComfy) {
    const affectedImages = db
      .prepare(
        `SELECT DISTINCT il.image_id AS imageId
         FROM image_loras il
         JOIN images i ON i.id = il.image_id AND i.is_missing = 0
         WHERE LOWER(il.lora_name) = LOWER(?)`
      )
      .all(row?.filename || cleanName) as { imageId: number }[];
    for (const img of affectedImages) {
      recomputeImageDependencyStatus(img.imageId);
    }
  }

  invalidateInstalledModelsCache();
  invalidateStorageUsageStatsCache();
  notifyWorkspaceDataChanged();

  logger.info(
    'LoRA',
    `Deleted downloaded LoRA ${targetPath} (${(freedBytes / (1024 * 1024)).toFixed(1)} MB freed) and marked hidden`
  );

  return {
    deleted: true,
    freedBytes,
    deletedPath: targetPath,
    stillInstalledInComfy,
  };
}
