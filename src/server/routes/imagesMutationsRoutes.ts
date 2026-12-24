import { Router } from 'express';
import { db } from '../db.ts';
import { setExclusiveSeriesFavorite } from '../services/seriesService.ts';
import { ensureCharacterPortraitIfUnset } from '../services/characterService.ts';
import { submitImageUpscale } from '../services/comfyuiService.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

export const imagesMutationsRouter = Router();

/**
 * PATCH /api/images/:id/annotations
 * Updates rating, favorite, rejected, archived, or notes for an image (keyed by content_hash).
 */
imagesMutationsRouter.patch('/:id/annotations', (req, res) => {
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
imagesMutationsRouter.post('/bulk', (req, res) => {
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
          db.prepare("UPDATE ratings SET rating = ?, updated_at = datetime('now') WHERE content_hash = ?").run(
            Number(rating),
            img.content_hash
          );
        }
        if (isFavorite !== undefined) {
          db.prepare(
            "UPDATE ratings SET is_favorite = ?, favorited_at = CASE WHEN ? = 1 THEN datetime('now') ELSE NULL END WHERE content_hash = ?"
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
 * POST /api/images/:id/visual-tags/rescan
 * Runs the WD14 ONNX visual keyword tagger on a single image immediately.
 */
imagesMutationsRouter.post('/:id/visual-tags/rescan', async (req, res) => {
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
imagesMutationsRouter.delete('/:id/visual-tags/:tag', async (req, res) => {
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
imagesMutationsRouter.post('/:id/upscale', async (req, res) => {
  try {
    const imageId = Number(req.params.id);
    const targetMegapixels = Number(req.body?.targetMegapixels) || 6.0;
    const result = await submitImageUpscale({ imageId, targetMegapixels });
    res.json({ ok: true, ...result });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to queue image upscale') });
  }
});
