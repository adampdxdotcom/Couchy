import { Router } from 'express';
import {
  deleteLoraPreset,
  listLoraPresets,
  saveLoraPreset,
} from '../services/presetsService.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

export const presetsRouter = Router();

/** GET /api/presets */
presetsRouter.get('/', (_req, res) => {
  try {
    res.json({ items: listLoraPresets() });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to load presets.') });
  }
});

/** POST /api/presets */
presetsRouter.post('/', (req, res) => {
  try {
    const result = saveLoraPreset(req.body || {});
    res.status(201).json(result);
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to create preset.') });
  }
});

/** PUT /api/presets/:id */
presetsRouter.put('/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    const result = saveLoraPreset({ ...(req.body || {}), id });
    res.json(result);
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to update preset.') });
  }
});

/** DELETE /api/presets/:id */
presetsRouter.delete('/:id', (req, res) => {
  try {
    const items = deleteLoraPreset(Number(req.params.id));
    res.json({ ok: true, items });
  } catch (err: unknown) {
    res.status(404).json({ error: getErrorMessage(err, 'Failed to delete preset.') });
  }
});
