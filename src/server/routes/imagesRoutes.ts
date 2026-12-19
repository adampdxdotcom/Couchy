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
import {
  enrichSingleImageWithSeries,
  setExclusiveSeriesFavorite,
} from '../services/seriesService.ts';
import { ensureCharacterPortraitIfUnset } from '../services/characterService.ts';
import {
  ensureWebpThumbnail,
  isValidWebpThumbnailSync,
  resolveImageDiskPath,
} from '../services/scannerService.ts';
import { submitImageUpscale } from '../services/comfyuiService.ts';
import {
  listUnseenCivitaiActivity,
  markAllCivitaiActivitySeen,
  markCivitaiAccountPostSeen,
  markCivitaiActivitySeenForImage,
  syncCivitaiActivityForImage,
} from '../services/civitai/civitaiActivitySyncService.ts';
import {
  evaluateCivitaiShareBatch,
  evaluateCivitaiShareEligibility,
} from '../services/civitai/civitaiShareEligibility.ts';
import {
  CivitaiShareValidationError,
  shareImageAsCivitaiDraft,
} from '../services/civitai/civitaiDraftShareService.ts';
import { CivitaiPayloadTooLargeError } from '../services/civitai/civitaiMcpClient.ts';
import {
  CivitaiPostPublishValidationError,
  publishOrScheduleCivitaiPost,
} from '../services/civitai/civitaiPostPublishService.ts';
import {
  CivitaiPostEditValidationError,
  getCivitaiPostEditDetails,
  updateCivitaiPostEdit,
} from '../services/civitai/civitaiPostEditService.ts';
import {
  CivitaiPostDeleteValidationError,
  deleteCivitaiPost,
} from '../services/civitai/civitaiPostDeleteService.ts';
import type {
  CivitaiPostEditSaveRequest,
  CivitaiPostPublishRequest,
  CivitaiShareDraftRequest,
} from '../../shared/apiTypes.ts';
import type { GalleryFilterState } from '../../shared/types.ts';
import { getErrorCode, getErrorMessage } from '../../shared/errorUtils.ts';

export const imagesRouter = Router();

/**
 * POST /api/images/query
 * Returns filtered, sorted, and optionally server-paginated ImageRecords.
 */
imagesRouter.post('/query', (req, res) => {
  try {
    const filters = (req.body || {}) as GalleryQueryPageParams;
    const result = queryGalleryImagesPage(filters);
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to query images') });
  }
});

/**
 * GET /api/images/civitai-share/unseen
 * Returns compact unseen Civitai activity entries for the top notification alert.
 */
imagesRouter.get('/civitai-share/unseen', (_req, res) => {
  try {
    const items = listUnseenCivitaiActivity();
    res.json({ items });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to load unseen Civitai activity') });
  }
});

/**
 * POST /api/images/civitai-share/seen-all
 * Marks all current unseen Civitai activity across local shared images and account posts as seen.
 */
imagesRouter.post('/civitai-share/seen-all', (_req, res) => {
  const updatedCount = markAllCivitaiActivitySeen();
  res.json({ ok: true, updatedCount });
});

/**
 * POST /api/images/civitai-share/account-posts/:postId/seen
 * Marks a single account-wide Civitai post as seen.
 */
imagesRouter.post('/civitai-share/account-posts/:postId/seen', (req, res) => {
  const postId = Number(req.params.postId);
  if (!Number.isInteger(postId) || postId <= 0) {
    res.status(400).json({ error: 'Invalid Civitai post ID' });
    return;
  }
  const updated = markCivitaiAccountPostSeen(postId);
  res.json({ ok: true, updated });
});

/**
 * POST /api/images/civitai-share/check-batch
 * Evaluates Civitai share eligibility + prefill metadata for up to 30 gallery image IDs.
 */
imagesRouter.post('/civitai-share/check-batch', async (req, res) => {
  try {
    const rawIds = Array.isArray(req.body?.imageIds) ? req.body.imageIds : [];
    const items = await evaluateCivitaiShareBatch(rawIds);
    res.json({ items });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to check Civitai share eligibility batch') });
  }
});

/**
 * GET /api/images/:id
 * Returns full details, embedded raw metadata, and workflow JSONs for a single image.
 */
imagesRouter.get('/:id', (req, res) => {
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
imagesRouter.get('/:id/thumbnail', async (req, res) => {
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

function getImageMimeType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

/**
 * GET /api/images/:id/file
 * Serves the unaltered original image file (supports ?download=1 for attachment,
 * with optional in-memory Couchy/Civitai export metadata injection when enabled).
 */
imagesRouter.get('/:id/file', async (req, res) => {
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

/**
 * PATCH /api/images/:id/annotations
 * Updates rating, favorite, rejected, archived, or notes for an image (keyed by content_hash).
 */
imagesRouter.patch('/:id/annotations', (req, res) => {
  try {
    const id = Number(req.params.id);
    const img = db.prepare('SELECT id, content_hash FROM images WHERE id = ?').get(id) as
      | { id: number; content_hash: string }
      | undefined;
    if (!img) {
      res.status(404).json({ error: 'Image not found' });
      return;
    }

    const { rating, isFavorite, isRejected, isArchived, notes, seriesId } = req.body || {};
    db.prepare('INSERT OR IGNORE INTO ratings (content_hash, image_id) VALUES (?, ?)').run(
      img.content_hash,
      img.id
    );

    const current = db
      .prepare('SELECT * FROM ratings WHERE content_hash = ?')
      .get(img.content_hash) as {
      rating: number;
      is_favorite: number;
      is_rejected: number;
      is_archived: number;
      notes: string;
      favorited_at: string | null;
    };

    const nextRating = rating !== undefined ? Number(rating) : current.rating;
    const nextFav = isFavorite !== undefined ? (isFavorite ? 1 : 0) : current.is_favorite;
    const nextRej = isRejected !== undefined ? (isRejected ? 1 : 0) : current.is_rejected;
    const nextArch = isArchived !== undefined ? (isArchived ? 1 : 0) : current.is_archived;
    const nextNotes = notes !== undefined ? String(notes) : current.notes;
    const favAt =
      isFavorite === true
        ? new Date().toISOString()
        : isFavorite === false
        ? null
        : current.favorited_at;

    db.prepare(
      `UPDATE ratings
       SET rating = ?, is_favorite = ?, is_rejected = ?, is_archived = ?,
           notes = ?, favorited_at = ?, updated_at = datetime('now')
       WHERE content_hash = ?`
    ).run(nextRating, nextFav, nextRej, nextArch, nextNotes, favAt, img.content_hash);

    if (isFavorite !== undefined) {
      const parsedSeriesId =
        seriesId !== undefined && seriesId !== null && Number(seriesId) > 0
          ? Number(seriesId)
          : null;
      setExclusiveSeriesFavorite(img.id, Boolean(isFavorite), parsedSeriesId);
    }

    res.json({ ok: true });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to update annotations') });
  }
});

/**
 * POST /api/images/bulk
 * Bulk operations: rating, favorite, reject, archive, tag, collection, character assignment.
 */
imagesRouter.post('/bulk', (req, res) => {
  try {
    const {
      imageIds,
      rating,
      isFavorite,
      isRejected,
      isArchived,
      addTagName,
      removeTagId,
      addCollectionId,
      removeCollectionId,
      addCharacterId,
      appearanceLabel,
    } = req.body || {};

    if (!Array.isArray(imageIds) || imageIds.length === 0) {
      res.status(400).json({ error: 'No imageIds provided' });
      return;
    }

    const tx = db.transaction(() => {
      let tagIdToUse: number | null = null;
      if (addTagName && String(addTagName).trim()) {
        const cleanTag = String(addTagName).trim();
        db.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)').run(cleanTag);
        const tRow = db
          .prepare('SELECT id FROM tags WHERE LOWER(name) = LOWER(?)')
          .get(cleanTag) as { id: number };
        tagIdToUse = tRow.id;
      }

      for (const rawId of imageIds) {
        const id = Number(rawId);
        const img = db.prepare('SELECT id, content_hash FROM images WHERE id = ?').get(id) as
          | { id: number; content_hash: string }
          | undefined;
        if (!img) continue;

        db.prepare('INSERT OR IGNORE INTO ratings (content_hash, image_id) VALUES (?, ?)').run(
          img.content_hash,
          img.id
        );

        if (rating !== undefined) {
          db.prepare('UPDATE ratings SET rating = ?, updated_at = datetime(\'now\') WHERE content_hash = ?').run(
            Number(rating),
            img.content_hash
          );
        }
        if (isFavorite !== undefined) {
          db.prepare(
            'UPDATE ratings SET is_favorite = ?, favorited_at = CASE WHEN ? = 1 THEN datetime(\'now\') ELSE NULL END WHERE content_hash = ?'
          ).run(isFavorite ? 1 : 0, isFavorite ? 1 : 0, img.content_hash);
          setExclusiveSeriesFavorite(img.id, Boolean(isFavorite));
        }
        if (isRejected !== undefined) {
          db.prepare('UPDATE ratings SET is_rejected = ? WHERE content_hash = ?').run(
            isRejected ? 1 : 0,
            img.content_hash
          );
        }
        if (isArchived !== undefined) {
          db.prepare('UPDATE ratings SET is_archived = ? WHERE content_hash = ?').run(
            isArchived ? 1 : 0,
            img.content_hash
          );
        }
        if (tagIdToUse !== null) {
          db.prepare(
            'INSERT OR IGNORE INTO image_tags (image_content_hash, image_id, tag_id) VALUES (?, ?, ?)'
          ).run(img.content_hash, img.id, tagIdToUse);
        }
        if (removeTagId !== undefined) {
          db.prepare('DELETE FROM image_tags WHERE image_content_hash = ? AND tag_id = ?').run(
            img.content_hash,
            Number(removeTagId)
          );
        }
        if (addCollectionId !== undefined) {
          db.prepare(
            'INSERT OR IGNORE INTO collection_images (collection_id, image_content_hash, image_id) VALUES (?, ?, ?)'
          ).run(Number(addCollectionId), img.content_hash, img.id);
        }
        if (removeCollectionId !== undefined) {
          db.prepare(
            'DELETE FROM collection_images WHERE collection_id = ? AND image_content_hash = ?'
          ).run(Number(removeCollectionId), img.content_hash);
        }
        if (addCharacterId !== undefined) {
          db.prepare(
            `INSERT INTO image_characters
              (image_id, image_content_hash, character_id, status, source, confidence, match_reason, appearance_label)
             VALUES (?, ?, ?, 'confirmed', 'bulk', 1.0, 'Manually assigned', ?)
             ON CONFLICT(image_content_hash, character_id) DO UPDATE SET
               status = 'confirmed',
               source = 'bulk',
               confidence = 1.0,
               appearance_label = COALESCE(excluded.appearance_label, image_characters.appearance_label),
               updated_at = datetime('now')`
          ).run(img.id, img.content_hash, Number(addCharacterId), appearanceLabel || null);
          ensureCharacterPortraitIfUnset(Number(addCharacterId), img.id, img.content_hash);
        }
      }
    });

    tx();
    res.json({ ok: true, count: imageIds.length });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Bulk operation failed') });
  }
});

/**
 * POST /api/images/export-zip
 * Streams a ZIP archive of image files by imageIds or filter criteria, injecting
 * Couchy/Civitai export metadata in memory when enabled in System settings.
 */
imagesRouter.post('/export-zip', async (req, res) => {
  try {
    const { imageIds, filters, archiveName } = req.body || {};
    let targetIds: number[] = [];

    if (Array.isArray(imageIds) && imageIds.length > 0) {
      targetIds = imageIds.map((n: any) => Number(n));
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
    const createZipArchive = ((archiverMod as any).default || archiverMod) as (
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
 * POST /api/images/:id/visual-tags/rescan
 * Runs the WD14 ONNX visual keyword tagger on a single image immediately.
 */
imagesRouter.post('/:id/visual-tags/rescan', async (req, res) => {
  try {
    const { tagSingleImageById } = await import('../services/visualTaggerService.ts');
    const visualTags = await tagSingleImageById(Number(req.params.id), true);
    res.json({ ok: true, visualTags });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to run visual tagger on image') });
  }
});

/**
 * DELETE /api/images/:id/visual-tags/:tag
 * Removes a specific system-generated visual keyword from an image.
 */
imagesRouter.delete('/:id/visual-tags/:tag', async (req, res) => {
  try {
    const { removeVisualTagFromImage } = await import('../services/visualTaggerService.ts');
    const visualTags = removeVisualTagFromImage(
      Number(req.params.id),
      decodeURIComponent(req.params.tag)
    );
    res.json({ ok: true, visualTags });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to remove visual keyword') });
  }
});

/**
 * POST /api/images/:id/upscale
 * Sends an existing gallery image through the internal upscale_workflow.json pipeline.
 */
imagesRouter.post('/:id/upscale', async (req, res) => {
  try {
    const imageId = Number(req.params.id);
    const targetMegapixels = Number(req.body?.targetMegapixels) || 6.0;
    const result = await submitImageUpscale({ imageId, targetMegapixels });
    res.json({ ok: true, ...result });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to queue image upscale') });
  }
});

/**
 * GET /api/images/:id/civitai-share
 * Evaluates Civitai draft-sharing eligibility, lazily syncs publish/activity stats, and returns drafts.
 */
imagesRouter.get('/:id/civitai-share', async (req, res) => {
  try {
    const imageId = Number(req.params.id);
    const seriesIdRaw = req.query.seriesId !== undefined ? Number(req.query.seriesId) : null;
    const seriesId = seriesIdRaw && Number.isFinite(seriesIdRaw) ? seriesIdRaw : null;
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    await syncCivitaiActivityForImage(
      imageId,
      forceRefresh ? { minIntervalMs: 0, syncComments: true } : { syncComments: true }
    ).catch(() => {});
    const status = await evaluateCivitaiShareEligibility(imageId, { seriesId });
    res.json(status);
  } catch (err: unknown) {
    const message = getErrorMessage(err, 'Failed to evaluate Civitai sharing eligibility');
    res.status(message === 'Image not found' ? 404 : 500).json({ error: message });
  }
});

/**
 * POST /api/images/:id/civitai-share/seen
 * Clears unseen Civitai activity indicators after the user inspects the image.
 */
imagesRouter.post('/:id/civitai-share/seen', (req, res) => {
  const updated = markCivitaiActivitySeenForImage(Number(req.params.id));
  res.json({ ok: true, updated });
});

/**
 * POST /api/images/:id/civitai-share
 * Creates a private draft post (`publish: false`) on Civitai via MCP, optionally publishing or scheduling it.
 */
imagesRouter.post('/:id/civitai-share', async (req, res) => {
  try {
    const result = await shareImageAsCivitaiDraft(
      Number(req.params.id),
      (req.body || {}) as CivitaiShareDraftRequest
    );
    res.json(result);
  } catch (err: unknown) {
    if (err instanceof CivitaiPayloadTooLargeError) {
      res.status(413).json({ error: getErrorMessage(err), code: getErrorCode(err) });
      return;
    }
    if (err instanceof CivitaiShareValidationError) {
      res.status(400).json({ error: getErrorMessage(err) });
      return;
    }
    res.status(502).json({ error: getErrorMessage(err, 'Failed to create Civitai draft post') });
  }
});

/**
 * POST /api/images/civitai-posts/:postId/publish
 * Publishes immediately or schedules/reschedules an existing Civitai draft or scheduled post.
 */
imagesRouter.post('/civitai-posts/:postId/publish', async (req, res) => {
  try {
    const postId = Number(req.params.postId);
    if (!Number.isInteger(postId) || postId <= 0) {
      res.status(400).json({ error: 'Invalid Civitai post ID' });
      return;
    }
    const body = (req.body || {}) as Partial<CivitaiPostPublishRequest>;
    const action = body.action === 'schedule' ? 'schedule' : body.action === 'publish' ? 'publish' : null;
    if (!action) {
      res.status(400).json({ error: 'action must be "publish" or "schedule"' });
      return;
    }
    const result = await publishOrScheduleCivitaiPost({
      postId,
      action,
      scheduledAt: body.scheduledAt ?? null,
    });
    res.json(result);
  } catch (err: unknown) {
    if (err instanceof CivitaiPostPublishValidationError) {
      res.status(400).json({ error: getErrorMessage(err) });
      return;
    }
    res.status(502).json({ error: getErrorMessage(err, 'Failed to update Civitai post publish schedule') });
  }
});

/**
 * GET /api/images/civitai-posts/:postId/edit
 * Loads live editable title, description, tags, and ordered images for an existing Civitai post.
 */
imagesRouter.get('/civitai-posts/:postId/edit', async (req, res) => {
  try {
    const postId = Number(req.params.postId);
    if (!Number.isInteger(postId) || postId <= 0) {
      res.status(400).json({ error: 'Invalid Civitai post ID' });
      return;
    }
    const details = await getCivitaiPostEditDetails(postId);
    res.json(details);
  } catch (err: unknown) {
    if (err instanceof CivitaiPostEditValidationError) {
      res.status(400).json({ error: getErrorMessage(err) });
      return;
    }
    res.status(502).json({ error: getErrorMessage(err, 'Failed to load Civitai post details') });
  }
});

/**
 * POST /api/images/civitai-posts/:postId/edit
 * Updates an existing Civitai post's title, description, tags, and photos (append, remove, reorder).
 */
imagesRouter.post('/civitai-posts/:postId/edit', async (req, res) => {
  try {
    const postId = Number(req.params.postId);
    if (!Number.isInteger(postId) || postId <= 0) {
      res.status(400).json({ error: 'Invalid Civitai post ID' });
      return;
    }
    const body = (req.body || {}) as CivitaiPostEditSaveRequest;
    const result = await updateCivitaiPostEdit(postId, body);
    res.json(result);
  } catch (err: unknown) {
    if (err instanceof CivitaiPostEditValidationError) {
      res.status(400).json({ error: getErrorMessage(err) });
      return;
    }
    res.status(502).json({ error: getErrorMessage(err, 'Failed to save Civitai post edits') });
  }
});

/**
 * DELETE /api/images/civitai-posts/:postId
 * Permanently deletes an image post on Civitai and clears local draft/schedule rows for it.
 */
imagesRouter.delete('/civitai-posts/:postId', async (req, res) => {
  try {
    const postId = Number(req.params.postId);
    if (!Number.isInteger(postId) || postId <= 0) {
      res.status(400).json({ error: 'Invalid Civitai post ID' });
      return;
    }
    const result = await deleteCivitaiPost(postId);
    res.json(result);
  } catch (err: unknown) {
    if (err instanceof CivitaiPostDeleteValidationError) {
      res.status(400).json({ error: getErrorMessage(err) });
      return;
    }
    res.status(502).json({ error: getErrorMessage(err, 'Failed to delete Civitai post') });
  }
});



