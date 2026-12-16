import { Router } from 'express';
import { listLoraExplorerItems } from '../services/galleryQueryService.ts';
import { updateLoraCategory } from '../services/characterService.ts';
import { triggerBackgroundCivitaiLinkHealOnce } from '../services/civitai/civitaiModelEnrichmentService.ts';
import { updateLoraMentionConfig, updateLoraVisibility } from '../services/modelInventoryService.ts';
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
 */
lorasRouter.patch('/loras/visibility', (req, res) => {
  try {
    const { loraName, isHidden } = req.body || {};
    if (!loraName) {
      res.status(400).json({ error: 'loraName is required' });
      return;
    }
    updateLoraVisibility(String(loraName), Boolean(isHidden));
    res.json({ ok: true, items: listLoraExplorerItems() });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to update LoRA visibility') });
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
