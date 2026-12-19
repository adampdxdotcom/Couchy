import { Router } from 'express';
import {
  addItemToCivitaiShowcase,
  CivitaiShowcaseValidationError,
  getCivitaiShowcaseState,
  saveCivitaiShowcaseSections,
} from '../services/civitai/civitaiShowcaseService.ts';
import { CivitaiTrpcError } from '../services/civitai/civitaiTrpcClient.ts';
import { getErrorMessage } from '../utils/httpError.ts';

export const civitaiShowcaseRouter = Router();

function sendShowcaseError(res: any, err: unknown, fallback: string): void {
  if (err instanceof CivitaiShowcaseValidationError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof CivitaiTrpcError) {
    const status = err.status >= 400 && err.status < 600 ? err.status : 502;
    res.status(status).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: getErrorMessage(err, fallback) });
}

/** GET /api/civitai/showcase — Loads live Showcase Sections, placement settings, and owned item catalog. */
civitaiShowcaseRouter.get('/', async (_req, res) => {
  try {
    const state = await getCivitaiShowcaseState();
    res.json(state);
  } catch (err: unknown) {
    sendShowcaseError(res, err, 'Failed to load Civitai showcase sections.');
  }
});

/** PUT /api/civitai/showcase/sections — Saves custom Showcase Sections and profile placement settings. */
civitaiShowcaseRouter.put('/sections', async (req, res) => {
  try {
    const state = await saveCivitaiShowcaseSections({
      sections: req.body?.sections,
      profileSectionsSettings: req.body?.profileSectionsSettings,
    });
    res.json(state);
  } catch (err: unknown) {
    sendShowcaseError(res, err, 'Failed to save Civitai showcase sections.');
  }
});

/** POST /api/civitai/showcase/add-item — Quick-adds an owned Model, Article, or Image to a showcase section. */
civitaiShowcaseRouter.post('/add-item', async (req, res) => {
  try {
    const result = await addItemToCivitaiShowcase({
      sectionId: req.body?.sectionId,
      entityType: req.body?.entityType,
      entityId: Number(req.body?.entityId),
      newSectionTitle: req.body?.newSectionTitle,
    });
    res.json(result);
  } catch (err: unknown) {
    sendShowcaseError(res, err, 'Failed to add item to Civitai showcase.');
  }
});
