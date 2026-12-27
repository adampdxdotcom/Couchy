import { Router } from 'express';
import { listLoraExplorerItems } from '../services/galleryQueryService.ts';
import { updateLoraCategory } from '../services/characterService.ts';
import { triggerBackgroundCivitaiLinkHealOnce } from '../services/civitai/models/civitaiModelEnrichmentService.ts';
import { updateLoraMentionConfig, updateLoraVisibility } from '../services/modelInventoryService.ts';
import { deleteLoraDownloadedFileAndHide } from '../services/loraDownloadFileService.ts';
import { startRedownloadMissingModels } from '../services/modelRedownloadService.ts';
import { suggestTriggerWordForLora } from '../services/loraTriggerExtractor.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

export const lorasRouter = Router();

/**
 * GET /api/loras
 * Returns LoRA Explorer items (supports `?mode=compact` for slim startup/gallery payloads).
 */
lorasRouter.get('/loras', (req, res) => {
  try {
    const compact = req.query.mode === 'compact';
    if (!compact) {
      triggerBackgroundCivitaiLinkHealOnce();
    }
    res.json({ items: listLoraExplorerItems({ compact }) });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to list LoRAs') });
  }
});

/**
 * GET /api/loras/suggest-trigger?filename=...
 * Resolves the best trigger word for a LoRA (stored DB value -> safetensors header -> filename stem).
 */
lorasRouter.get('/loras/suggest-trigger', (req, res) => {
  try {
    const filename = typeof req.query.filename === 'string' ? req.query.filename.trim() : '';
    if (!filename) {
      res.status(400).json({ error: 'filename query parameter is required' });
      return;
    }
    res.json(suggestTriggerWordForLora(filename));
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to inspect LoRA trigger word') });
  }
});

/**
 * PATCH /api/loras/classify
 * Updates semantic classification of a LoRA (character, style, clothing, concept, pose, object, other).
 */
lorasRouter.patch('/loras/classify', (req, res) => {
  try {
    const { loraName, loraCategory, userNotes } = req.body || {};
    if (!loraName) {
      res.status(400).json({ error: 'loraName is required' });
      return;
    }
    updateLoraCategory(String(loraName), loraCategory || 'other', userNotes);
    res.json({ ok: true, items: listLoraExplorerItems() });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to classify LoRA') });
  }
});

/**
 * PATCH /api/loras/visibility
 * Toggles whether a LoRA is hidden across Couchy's Explorer, @mention, Agent, and pickers.
 * When `isHidden` and `deleteDownloadedFile` are both true, deletes the weight file from
 * `DOWNLOADS_DIR` first while preserving redownload provenance.
 */
lorasRouter.patch('/loras/visibility', (req, res) => {
  try {
    const { loraName, isHidden, deleteDownloadedFile } = req.body || {};
    if (!loraName) {
      res.status(400).json({ error: 'loraName is required' });
      return;
    }
    const cleanName = String(loraName);
    const nextHidden = Boolean(isHidden);

    if (nextHidden && Boolean(deleteDownloadedFile)) {
      const deleted = deleteLoraDownloadedFileAndHide(cleanName);
      res.json({
        ok: true,
        deletedFile: deleted.deleted,
        freedBytes: deleted.freedBytes,
        stillInstalledInComfy: deleted.stillInstalledInComfy,
        items: listLoraExplorerItems(),
      });
      return;
    }

    updateLoraVisibility(cleanName, nextHidden);
    res.json({
      ok: true,
      deletedFile: false,
      freedBytes: 0,
      stillInstalledInComfy: false,
      items: listLoraExplorerItems(),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to update LoRA visibility') });
  }
});

/**
 * POST /api/loras/redownload
 * Queues a single missing Civitai or Hugging Face LoRA for redownload (including deleted hidden LoRAs)
 * and restores its visibility once queued.
 */
lorasRouter.post('/loras/redownload', (req, res) => {
  try {
    const loraName = typeof req.body?.loraName === 'string' ? req.body.loraName.trim() : '';
    if (!loraName) {
      res.status(400).json({ error: 'loraName is required' });
      return;
    }

    const result = startRedownloadMissingModels({
      onlyFilename: loraName,
      includeHidden: true,
    });

    if (result.queuedCount === 0) {
      res.status(400).json({
        error:
          'Unable to queue redownload — file may already exist on disk, be actively downloading, or lack a Civitai/Hugging Face source.',
      });
      return;
    }

    // Restore visibility once redownload is successfully queued so the LoRA returns to active use
    updateLoraVisibility(loraName, false);
    res.json({
      ok: true,
      queuedCount: result.queuedCount,
      jobs: result.jobs,
      items: listLoraExplorerItems(),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to queue LoRA redownload') });
  }
});

/**
 * PATCH /api/loras/mention-config
 * Updates Quick Gen @mention settings (mention_enabled, nickname, default strengths) for a LoRA.
 */
lorasRouter.patch('/loras/mention-config', (req, res) => {
  try {
    const {
      loraName,
      name,
      mentionEnabled,
      nickname,
      defaultModelStrength,
      defaultClipStrength,
      triggerWord,
      llmDescription,
    } = req.body || {};
    if (!loraName) {
      res.status(400).json({ error: 'loraName is required' });
      return;
    }

    updateLoraMentionConfig({
      loraName: String(loraName),
      name,
      mentionEnabled,
      nickname,
      defaultModelStrength,
      defaultClipStrength,
      triggerWord,
      llmDescription,
    });

    res.json({ ok: true, items: listLoraExplorerItems() });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to update LoRA mention settings') });
  }
});
