import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import type * as archiverPkg from 'archiver';
import { db } from '../db.ts';
import { appConfig } from '../config.ts';
import {
  hydrateImageRecords,
  queryGalleryImages,
  queryGalleryImagesPage,
  type GalleryQueryPageParams,
} from '../services/galleryQueryService.ts';
import type { HydratableImageRow } from '../services/gallery/galleryImageHydrator.ts';
import {
  getExportMetadataSettings,
  prepareExportImageBuffer,
} from '../services/exportMetadataService.ts';
import { enrichSingleImageWithSeries } from '../services/seriesService.ts';
import {
  ensureWebpThumbnail,
  isValidWebpThumbnailSync,
  resolveImageDiskPath,
} from '../services/scannerService.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

export const imagesMediaRouter = Router();

function getImageMimeType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

/**
 * POST /api/images/query
 * Returns filtered, sorted, and optionally server-paginated ImageRecords.
 */
imagesMediaRouter.post('/query', (req, res) => {
  try {
    const filters = (req.body || {}) as GalleryQueryPageParams;
    const result = queryGalleryImagesPage(filters);
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to query images') });
  }
});

/**
 * POST /api/images/export-zip
 * Streams a ZIP archive of image files by imageIds or filter criteria, injecting
 * Couchy/Civitai export metadata in memory when enabled in System settings.
 */
imagesMediaRouter.post('/export-zip', async (req, res) => {
  try {
    const { imageIds, filters, archiveName } = req.body || {};
    let targetIds: number[] = [];

    if (Array.isArray(imageIds) && imageIds.length > 0) {
      targetIds = imageIds.map((n: unknown) => Number(n));
    } else if (filters) {
      targetIds = queryGalleryImages(filters).map((i) => i.id);
    }

    if (targetIds.length === 0) {
      res.status(400).json({ error: 'No matching images to export' });
      return;
    }

    const exportSettings = getExportMetadataSettings();
    const shouldInjectMetadata = exportSettings.insertCouchy || exportSettings.insertCivitai;

    const zipFilename = `${(archiveName || 'couchy-export').replace(/[^a-zA-Z0-9_-]/g, '_')}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipFilename}"`);

    const archiverMod = await import('archiver');
    const createZipArchive = ((archiverMod as { default?: unknown }).default || archiverMod) as (
      format: 'zip',
      options?: archiverPkg.ArchiverOptions
    ) => archiverPkg.Archiver;
    const archive = createZipArchive('zip', { zlib: { level: 5 } });
    archive.on('error', (err: Error) => {
      if (!res.headersSent) {
        res.status(500).json({ error: err.message });
      }
    });
    archive.pipe(res);

    const usedNames = new Set<string>();
    for (const id of targetIds) {
      const row = db
        .prepare(
          'SELECT relative_path, filename, COALESCE(is_uploaded_reference, 0) AS is_uploaded_reference FROM images WHERE id = ? AND is_missing = 0'
        )
        .get(id) as
        | { relative_path: string; filename: string; is_uploaded_reference: number }
        | undefined;
      if (!row) continue;

      const absPath = resolveImageDiskPath(row);
      if (!fs.existsSync(absPath)) continue;

      let entryName = row.filename;
      if (usedNames.has(entryName)) {
        entryName = `${id}_${row.filename}`;
      }
      usedNames.add(entryName);

      if (shouldInjectMetadata) {
        try {
          const enriched = await prepareExportImageBuffer(id, absPath, exportSettings);
          if (enriched) {
            archive.append(enriched, { name: entryName });
            continue;
          }
        } catch {
          // Fall back to unaltered disk file if enrichment fails for this entry
        }
      }
      archive.file(absPath, { name: entryName });
    }

    await archive.finalize();
  } catch (err: unknown) {
    if (!res.headersSent) {
      res.status(500).json({ error: getErrorMessage(err, 'Failed to export ZIP') });
    }
  }
});

/**
 * GET /api/images/:id
 * Returns full details, embedded raw metadata, and workflow JSONs for a single image.
 */
imagesMediaRouter.get('/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    const row = db
      .prepare(
        `
        SELECT
          i.*,
          r.rating, r.is_favorite, r.is_rejected, r.is_archived, r.notes, r.favorited_at,
          m.positive_prompt, m.negative_prompt, m.seed, m.steps, m.cfg, m.sampler,
          m.scheduler, m.denoise, m.batch_size, m.batch_index, m.generation_date,
          m.checkpoint_name, m.checkpoint_hash, m.vae_name, m.missing_fields_json,
          m.provenance_json, m.raw_metadata_json
        FROM images i
        LEFT JOIN ratings r ON r.content_hash = i.content_hash
        LEFT JOIN image_metadata m ON m.image_id = i.id
        WHERE i.id = ?
      `
      )
      .get(id) as (HydratableImageRow & { raw_metadata_json?: string | null }) | undefined;

    if (!row) {
      res.status(404).json({ error: 'Image not found' });
      return;
    }

    const requestedSeriesId = req.query.seriesId ? Number(req.query.seriesId) : null;
    const rawHydrated = hydrateImageRecords([row])[0];
    const hydrated = enrichSingleImageWithSeries(rawHydrated, requestedSeriesId);
    const wf = db
      .prepare(
        `SELECT w.* FROM image_workflows iw
         JOIN workflows w ON w.id = iw.workflow_id
         WHERE iw.image_id = ? LIMIT 1`
      )
      .get(id) as
      | { visual_workflow_json?: string | null; api_workflow_json?: string | null }
      | undefined;

    let rawMetadata = {};
    try {
      rawMetadata = JSON.parse(row.raw_metadata_json || '{}');
    } catch {
      rawMetadata = {};
    }

    res.json({
      image: hydrated,
      rawMetadata,
      visualWorkflowJson: wf?.visual_workflow_json || null,
      apiWorkflowJson: wf?.api_workflow_json || null,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to load image details') });
  }
});

/**
 * GET /api/images/:id/thumbnail
 * Serves the 384px long-side WebP thumbnail from data/thumbnails (generating it on-demand if missing)
 * with immutable browser cache headers.
 */
imagesMediaRouter.get('/:id/thumbnail', async (req, res) => {
  const id = Number(req.params.id);
  const row = db
    .prepare(
      'SELECT id, content_hash, relative_path, thumbnail_path, COALESCE(is_uploaded_reference, 0) AS is_uploaded_reference FROM images WHERE id = ?'
    )
    .get(id) as
    | {
        id: number;
        content_hash: string;
        relative_path: string;
        thumbnail_path: string | null;
        is_uploaded_reference: number;
      }
    | undefined;

  if (!row) {
    res.status(404).end();
    return;
  }

  const expectedThumbPath = path.join(appConfig.thumbnailPath, `${row.content_hash}.webp`);
  const forceRebuild = req.query.retry === '1' || req.query.rebuild === '1';

  if (!forceRebuild && isValidWebpThumbnailSync(expectedThumbPath)) {
    if (row.thumbnail_path !== expectedThumbPath) {
      db.prepare('UPDATE images SET thumbnail_path = ? WHERE id = ?').run(expectedThumbPath, row.id);
    }
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(path.resolve(expectedThumbPath));
    return;
  }

  const origPath = resolveImageDiskPath(row);
  if (fs.existsSync(origPath)) {
    const { thumbPath } = await ensureWebpThumbnail(origPath, row.content_hash, true);
    if (thumbPath && isValidWebpThumbnailSync(thumbPath)) {
      db.prepare('UPDATE images SET thumbnail_path = ? WHERE id = ?').run(thumbPath, row.id);
      res.setHeader('Content-Type', 'image/webp');
      res.setHeader(
        'Cache-Control',
        forceRebuild ? 'public, max-age=86400' : 'public, max-age=31536000, immutable'
      );
      res.sendFile(path.resolve(thumbPath));
      return;
    }
    // Never pin a fallback response with immutable browser caching
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(origPath);
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.status(404).end();
});

/**
 * GET /api/images/:id/file
 * Serves the unaltered original image file (supports ?download=1 for attachment,
 * with optional in-memory Couchy/Civitai export metadata injection when enabled).
 */
imagesMediaRouter.get('/:id/file', async (req, res) => {
  const id = Number(req.params.id);
  const row = db
    .prepare(
      'SELECT relative_path, filename, COALESCE(is_uploaded_reference, 0) AS is_uploaded_reference FROM images WHERE id = ?'
    )
    .get(id) as
    | { relative_path: string; filename: string; is_uploaded_reference: number }
    | undefined;

  if (!row) {
    res.status(404).json({ error: 'Image not found' });
    return;
  }

  const origPath = resolveImageDiskPath(row);
  if (!fs.existsSync(origPath)) {
    res.status(404).json({ error: 'Original file missing on disk' });
    return;
  }

  if (req.query.download === '1') {
    try {
      const enrichedBuffer = await prepareExportImageBuffer(id, origPath);
      if (enrichedBuffer) {
        res.setHeader('Content-Type', getImageMimeType(row.filename));
        res.attachment(row.filename);
        res.setHeader('Content-Length', String(enrichedBuffer.length));
        res.send(enrichedBuffer);
        return;
      }
    } catch {
      // Fall back cleanly to original file stream on unexpected metadata error
    }
    res.download(origPath, row.filename);
    return;
  }
  res.sendFile(origPath);
});
