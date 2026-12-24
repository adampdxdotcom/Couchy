import { Router } from 'express';
import { db } from '../db.ts';
import {
  ensureCharacterPortraitIfUnset,
  getCharacterProfileById,
  runAssistedCharacterIdentificationForAll,
} from '../services/characterService.ts';
import { matchFaceToCharacter } from '../services/faceRecognitionService.ts';
import { getErrorMessage } from '../utils/httpError.ts';

export const charactersAssociationsRouter = Router();

/**
 * POST /api/characters/associations/status
 * Accepts (confirmed), rejects (rejected), or removes an image-character link or suggestion.
 */
charactersAssociationsRouter.post('/associations/status', (req, res) => {
  try {
    const { imageId, characterId, status, appearanceLabel } = req.body || {};
    const img = db
      .prepare('SELECT id, content_hash FROM images WHERE id = ?')
      .get(Number(imageId)) as { id: number; content_hash: string } | undefined;

    if (!img) {
      res.status(404).json({ error: 'Image not found' });
      return;
    }

    if (status === 'remove') {
      db.prepare(
        'DELETE FROM image_characters WHERE image_content_hash = ? AND character_id = ?'
      ).run(img.content_hash, Number(characterId));
    } else {
      db.prepare(
        `INSERT INTO image_characters
          (image_id, image_content_hash, character_id, status, source, confidence, appearance_label, updated_at)
         VALUES (?, ?, ?, ?, 'manual', 1.0, ?, datetime('now'))
         ON CONFLICT(image_content_hash, character_id) DO UPDATE SET
           status = excluded.status,
           appearance_label = COALESCE(excluded.appearance_label, image_characters.appearance_label),
           updated_at = datetime('now')`
      ).run(
        img.id,
        img.content_hash,
        Number(characterId),
        status,
        appearanceLabel || null
      );
      if (status === 'confirmed') {
        ensureCharacterPortraitIfUnset(Number(characterId), img.id, img.content_hash);
      }
    }

    res.json({ ok: true });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to update character association') });
  }
});

/**
 * POST /api/characters/associations/bulk-status
 * Batch confirms, rejects, or removes multiple suggested/associated images for a character in one transaction.
 */
charactersAssociationsRouter.post('/associations/bulk-status', (req, res) => {
  try {
    const { imageIds, characterId, status, appearanceLabel } = req.body || {};
    if (!Array.isArray(imageIds) || imageIds.length === 0 || !characterId) {
      res.status(400).json({ error: 'imageIds array and characterId are required' });
      return;
    }

    const charIdNum = Number(characterId);
    const getImg = db.prepare('SELECT id, content_hash FROM images WHERE id = ?');
    const delStmt = db.prepare(
      'DELETE FROM image_characters WHERE image_content_hash = ? AND character_id = ?'
    );
    const upsertStmt = db.prepare(
      `INSERT INTO image_characters
        (image_id, image_content_hash, character_id, status, source, confidence, appearance_label, updated_at)
       VALUES (?, ?, ?, ?, 'bulk', 1.0, ?, datetime('now'))
       ON CONFLICT(image_content_hash, character_id) DO UPDATE SET
         status = excluded.status,
         appearance_label = COALESCE(excluded.appearance_label, image_characters.appearance_label),
         updated_at = datetime('now')`
    );

    let updatedCount = 0;
    const tx = db.transaction(() => {
      for (const rawId of imageIds) {
        const img = getImg.get(Number(rawId)) as { id: number; content_hash: string } | undefined;
        if (!img) continue;

        if (status === 'remove') {
          delStmt.run(img.content_hash, charIdNum);
        } else {
          upsertStmt.run(img.id, img.content_hash, charIdNum, status, appearanceLabel || null);
          if (status === 'confirmed') {
            ensureCharacterPortraitIfUnset(charIdNum, img.id, img.content_hash);
          }
        }
        updatedCount++;
      }
    });

    tx();
    res.json({ ok: true, count: updatedCount });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to bulk update character associations') });
  }
});

/**
 * POST /api/characters/match-face
 * Detects faces in an uploaded image and matches against cached character face embeddings.
 */
charactersAssociationsRouter.post('/match-face', async (req, res) => {
  try {
    const { imageBase64DataUrl, minSimilarity } = req.body || {};
    if (!imageBase64DataUrl || typeof imageBase64DataUrl !== 'string') {
      res.status(400).json({ error: 'imageBase64DataUrl is required' });
      return;
    }

    const raw = imageBase64DataUrl.trim();
    const match = raw.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/);
    const b64 = match ? match[1] : raw;
    if (!b64) {
      res.status(400).json({ error: 'Invalid or empty image payload' });
      return;
    }

    const imageBuffer = Buffer.from(b64, 'base64');
    const threshold =
      typeof minSimilarity === 'number' && Number.isFinite(minSimilarity)
        ? Math.max(0.1, Math.min(0.95, minSimilarity))
        : undefined;

    const result = await matchFaceToCharacter(imageBuffer, threshold);
    const character = result.characterId ? getCharacterProfileById(result.characterId) : null;

    res.json({
      matched: Boolean(result.matched && character),
      character,
      similarity: result.similarity,
      facesDetected: result.facesDetected,
      indexedCharactersCount: result.indexedCharactersCount,
      bestCandidate: result.bestCandidate,
    });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Face matching failed') });
  }
});

/**
 * POST /api/characters/run-suggestions
 * Runs the Assisted Character Identification suggestion pass across all indexed images.
 */
charactersAssociationsRouter.post('/run-suggestions', (_req, res) => {
  try {
    const newSuggestions = runAssistedCharacterIdentificationForAll();
    res.json({ ok: true, newSuggestions });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Suggestion pass failed') });
  }
});
