import { Router } from 'express';
import fs from 'fs';
import sharp from 'sharp';
import { db } from '../db.ts';
import {
  getCharacterProfileById,
  getCharacterRetirePreview,
  mergeCharacters,
  reactivateCharacter,
  resolveCharacterPortraitId,
  retireCharacter,
  runAssistedCharacterIdentificationForAll,
} from '../services/characterService.ts';
import { analyzeCharacterPortraitPhysicalTraits } from '../services/llm/llmImageAnalysisService.ts';
import { resolveImageDiskPath } from '../services/scannerService.ts';
import { invalidateInstalledModelsCache } from '../services/civitai/models/civitaiModelEnrichmentService.ts';
import { autoEnableCivitaiShareForCharacterIfModelLive } from '../services/civitai/sharing/civitaiAutoShareService.ts';
import {
  queueCharacterAutoHeadshot,
  type QueueCharacterHeadshotResult,
} from '../services/characterDownloadAutomationService.ts';
import { getErrorMessage } from '../utils/httpError.ts';

export const charactersLifecycleRouter = Router();

/**
 * POST /api/characters/:id/analyze-portrait
 * Analyzes the character's portrait photo (Vision LLM first, falling back to WD14 + Text LLM or WD14-only)
 * to generate a baseline Physical Description reference guide and saves it to the profile.
 */
charactersLifecycleRouter.post('/:id/analyze-portrait', async (req, res) => {
  try {
    const charId = Number(req.params.id);
    const charRow = db
      .prepare('SELECT id, name, portrait_image_id, portrait_content_hash FROM characters WHERE id = ?')
      .get(charId) as
      | {
          id: number;
          name: string;
          portrait_image_id: number | null;
          portrait_content_hash: string | null;
        }
      | undefined;

    if (!charRow) {
      res.status(404).json({ error: 'Character not found' });
      return;
    }

    const portraitId = req.body?.imageId
      ? Number(req.body.imageId)
      : resolveCharacterPortraitId(charRow);

    if (!portraitId) {
      res.status(400).json({
        error: 'Set a character portrait image (or confirm an image) before running portrait analysis.',
      });
      return;
    }

    const imgRow = db
      .prepare(
        'SELECT id, relative_path, COALESCE(is_uploaded_reference, 0) AS is_uploaded_reference FROM images WHERE id = ?'
      )
      .get(portraitId) as
      | { id: number; relative_path: string; is_uploaded_reference: number }
      | undefined;

    if (!imgRow) {
      res.status(404).json({ error: 'Portrait image record not found.' });
      return;
    }

    const origPath = resolveImageDiskPath(imgRow);
    if (!fs.existsSync(origPath)) {
      res.status(404).json({ error: 'Portrait image file is missing on disk.' });
      return;
    }

    // Downscale to ~1MP JPEG so Vision LLMs process fast and cleanly
    const resizedBuffer = await sharp(origPath)
      .rotate()
      .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 90 })
      .toBuffer();

    const dataUrl = `data:image/jpeg;base64,${resizedBuffer.toString('base64')}`;

    const analysis = await analyzeCharacterPortraitPhysicalTraits({
      imageBuffer: resizedBuffer,
      imageBase64DataUrl: dataUrl,
      characterName: charRow.name,
    });

    if (req.body?.save !== false) {
      db.prepare(
        `UPDATE characters
         SET physical_description = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(analysis.physicalDescription, charId);
    }

    res.json({
      physicalDescription: analysis.physicalDescription,
      pipelineUsed: analysis.pipelineUsed,
      tags: analysis.tags,
      modelUsed: analysis.modelUsed,
      character: getCharacterProfileById(charId),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to analyze character portrait') });
  }
});

/**
 * POST /api/characters/:id/merge
 * Merges sourceCharacterId into target character :id without losing any associations or notes.
 */
charactersLifecycleRouter.post('/:id/merge', (req, res) => {
  try {
    const targetId = Number(req.params.id);
    const sourceId = Number(req.body?.sourceCharacterId);
    const merged = mergeCharacters(targetId, sourceId);
    res.json({ character: merged });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Character merge failed') });
  }
});

/**
 * GET /api/characters/:id/retire-preview
 * Dry-run summary of exclusive character LoRAs, disk savings, and redownload availability before retiring.
 */
charactersLifecycleRouter.get('/:id/retire-preview', (req, res) => {
  try {
    const charId = Number(req.params.id);
    if (!Number.isInteger(charId) || charId <= 0) {
      res.status(400).json({ error: 'Valid character ID is required' });
      return;
    }
    res.json({ preview: getCharacterRetirePreview(charId) });
  } catch (err: unknown) {
    const msg = getErrorMessage(err, 'Failed to load retire preview');
    res.status(msg === 'Character not found' ? 404 : 400).json({ error: msg });
  }
});

/**
 * POST /api/characters/:id/retire
 * Retires a character, hides their exclusive character LoRA(s), and optionally deletes verified LoRA files from disk.
 */
charactersLifecycleRouter.post('/:id/retire', (req, res) => {
  try {
    const charId = Number(req.params.id);
    if (!Number.isInteger(charId) || charId <= 0) {
      res.status(400).json({ error: 'Valid character ID is required' });
      return;
    }
    const deleteLoraFiles = Boolean(req.body?.deleteLoraFiles);
    const result = retireCharacter(charId, { deleteLoraFiles });
    res.json(result);
  } catch (err: unknown) {
    const msg = getErrorMessage(err, 'Failed to retire character');
    res.status(msg === 'Character not found' ? 404 : 400).json({ error: msg });
  }
});

/**
 * POST /api/characters/:id/reactivate
 * Restores a retired character, unhides their LoRA(s), and queues background redownloads for missing files.
 */
charactersLifecycleRouter.post('/:id/reactivate', (req, res) => {
  try {
    const charId = Number(req.params.id);
    if (!Number.isInteger(charId) || charId <= 0) {
      res.status(400).json({ error: 'Valid character ID is required' });
      return;
    }
    const redownloadMissingLoras = req.body?.redownloadMissingLoras !== false;
    const result = reactivateCharacter(charId, { redownloadMissingLoras });
    res.json(result);
  } catch (err: unknown) {
    const msg = getErrorMessage(err, 'Failed to reactivate character');
    res.status(msg === 'Character not found' ? 404 : 400).json({ error: msg });
  }
});

/**
 * POST /api/characters/:id/loras
 * Associates a LoRA with a character (with optional appearanceLabel, triggerWord, and loraCategory).
 */
charactersLifecycleRouter.post('/:id/loras', async (req, res) => {
  try {
    const charId = Number(req.params.id);
    const { loraName, appearanceLabel, triggerWord, loraCategory, notes, generateHeadshot } =
      req.body || {};
    if (!loraName || !String(loraName).trim()) {
      res.status(400).json({ error: 'loraName is required' });
      return;
    }

    // Block non-character classifications on linked character LoRAs
    if (loraCategory !== undefined && loraCategory !== null && String(loraCategory) !== 'character') {
      res.status(400).json({ error: 'Linked character LoRAs must use the "character" classification.' });
      return;
    }

    const cleanName = String(loraName).trim();
    const cleanTrigger = triggerWord !== undefined ? String(triggerWord).trim() : '';
    const modelRow = db
      .prepare('SELECT id, sha256_hash, lora_category FROM models WHERE LOWER(filename) = LOWER(?) LIMIT 1')
      .get(cleanName) as { id: number; sha256_hash: string | null; lora_category: string | null } | undefined;

    let resolvedModelId = modelRow?.id ?? null;

    // Auto-classify as 'character' if unclassified, and backfill empty trigger_word on the model
    if (modelRow) {
      const upd = db
        .prepare(
          `UPDATE models
           SET lora_category = CASE
                 WHEN COALESCE(NULLIF(TRIM(lora_category), ''), 'unclassified') = 'unclassified' THEN 'character'
                 ELSE lora_category
               END,
               trigger_word = CASE
                 WHEN (? <> '' AND COALESCE(NULLIF(TRIM(trigger_word), ''), '') = '') THEN ?
                 ELSE trigger_word
               END
           WHERE id = ?`
        )
        .run(cleanTrigger, cleanTrigger, modelRow.id);
      if (upd.changes > 0) invalidateInstalledModelsCache();
    } else {
      const insertModel = db
        .prepare(
          `INSERT INTO models (name, filename, model_type, lora_category, trigger_word, is_installed)
           VALUES (?, ?, 'lora', 'character', ?, 0)`
        )
        .run(cleanName.replace(/\.(safetensors|pt|ckpt)$/i, ''), cleanName, cleanTrigger || null);
      resolvedModelId = Number(insertModel.lastInsertRowid);
      invalidateInstalledModelsCache();
    }

    db.prepare(
      `INSERT INTO character_loras
        (character_id, model_id, lora_name, lora_hash, lora_category, appearance_label, trigger_word, notes)
       VALUES (?, ?, ?, ?, 'character', ?, ?, ?)
       ON CONFLICT(character_id, lora_name) DO UPDATE SET
         model_id = COALESCE(character_loras.model_id, excluded.model_id),
         lora_category = 'character',
         appearance_label = excluded.appearance_label,
         trigger_word = excluded.trigger_word,
         notes = excluded.notes`
    ).run(
      charId,
      resolvedModelId,
      cleanName,
      modelRow?.sha256_hash ?? null,
      appearanceLabel || 'Default',
      cleanTrigger,
      notes || ''
    );

    autoEnableCivitaiShareForCharacterIfModelLive(charId, resolvedModelId, cleanName);
    runAssistedCharacterIdentificationForAll();

    const character = getCharacterProfileById(charId);
    let headshotTask: QueueCharacterHeadshotResult | undefined;
    if (generateHeadshot === true && character) {
      try {
        headshotTask = await queueCharacterAutoHeadshot({
          characterId: charId,
          characterName: character.name,
          loraFilename: cleanName,
          triggerWord: cleanTrigger,
        });
      } catch (headshotErr: unknown) {
        headshotTask = {
          queued: false,
          taskId: 0,
          status: 'failed',
          error: getErrorMessage(headshotErr, 'Failed to queue auto-headshot'),
        };
      }
    }

    res.json({ character, ...(headshotTask ? { headshotTask } : {}) });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to associate LoRA with character') });
  }
});

/**
 * DELETE /api/characters/:id/loras/:linkId
 */
charactersLifecycleRouter.delete('/:id/loras/:linkId', (req, res) => {
  try {
    const charId = Number(req.params.id);
    db.prepare('DELETE FROM character_loras WHERE id = ? AND character_id = ?').run(
      Number(req.params.linkId),
      charId
    );
    res.json({ character: getCharacterProfileById(charId) });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to unlink LoRA') });
  }
});

/**
 * POST /api/characters/:id/workflows
 * Links a saved workflow to a character.
 */
charactersLifecycleRouter.post('/:id/workflows', (req, res) => {
  try {
    const charId = Number(req.params.id);
    const { workflowId, roleLabel } = req.body || {};
    db.prepare(
      `INSERT INTO character_workflows (character_id, workflow_id, role_label)
       VALUES (?, ?, ?)
       ON CONFLICT(character_id, workflow_id) DO UPDATE SET role_label = excluded.role_label`
    ).run(charId, Number(workflowId), roleLabel || 'Standard Workflow');
    runAssistedCharacterIdentificationForAll();
    res.json({ character: getCharacterProfileById(charId) });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to link workflow') });
  }
});
