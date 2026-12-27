import { Router } from 'express';
import {
  addItemToCivitaiShowcase,
  CivitaiShowcaseValidationError,
  getCivitaiShowcaseState,
  saveCivitaiShowcaseSections,
} from '../services/civitai/showcase/civitaiShowcaseService.ts';
import {
  createCivitaiShowcaseSchedule,
  deleteCivitaiShowcaseSchedule,
  executeCivitaiShowcaseScheduleById,
  listCivitaiShowcaseSchedules,
  updateCivitaiShowcaseSchedule,
} from '../services/civitai/showcase/civitaiShowcaseSchedulerService.ts';
import { CivitaiTrpcError } from '../services/civitai/core/civitaiTrpcClient.ts';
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

/** GET /api/civitai/showcase/schedules — Lists Couchy-scheduled showcase jobs. */
civitaiShowcaseRouter.get('/schedules', (_req, res) => {
  try {
    res.json({ items: listCivitaiShowcaseSchedules() });
  } catch (err: unknown) {
    sendShowcaseError(res, err, 'Failed to load scheduled showcase actions.');
  }
});

/** POST /api/civitai/showcase/schedules — Creates a scheduled showcase job (+ optional auto-hide). */
civitaiShowcaseRouter.post('/schedules', (req, res) => {
  try {
    const result = createCivitaiShowcaseSchedule({
      actionType: req.body?.actionType,
      title: req.body?.title,
      scheduledAt: req.body?.scheduledAt,
      payload: req.body?.payload,
      autoHideAt: req.body?.autoHideAt ?? null,
      autoFinishAction: req.body?.autoFinishAction === 'delete' ? 'delete' : 'hide',
    });
    res.status(201).json(result);
  } catch (err: unknown) {
    sendShowcaseError(res, err, 'Failed to schedule showcase update.');
  }
});

/** PATCH /api/civitai/showcase/schedules/:id — Reschedules a pending/failed showcase job. */
civitaiShowcaseRouter.patch('/schedules/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Valid schedule ID is required.' });
      return;
    }
    const item = updateCivitaiShowcaseSchedule(id, {
      scheduledAt: req.body?.scheduledAt,
      title: req.body?.title,
      payload: req.body?.payload,
    });
    res.json({ item });
  } catch (err: unknown) {
    sendShowcaseError(res, err, 'Failed to reschedule showcase update.');
  }
});

/** POST /api/civitai/showcase/schedules/:id/run — Runs a scheduled showcase job immediately. */
civitaiShowcaseRouter.post('/schedules/:id/run', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Valid schedule ID is required.' });
      return;
    }
    const item = await executeCivitaiShowcaseScheduleById(id);
    if (item.status === 'failed') {
      res.status(502).json({ error: item.lastError || 'Showcase schedule failed.', item });
      return;
    }
    res.json({ item });
  } catch (err: unknown) {
    sendShowcaseError(res, err, 'Failed to run scheduled showcase update.');
  }
});

/** DELETE /api/civitai/showcase/schedules/:id — Cancels/removes a showcase schedule job. */
civitaiShowcaseRouter.delete('/schedules/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Valid schedule ID is required.' });
      return;
    }
    res.json(deleteCivitaiShowcaseSchedule(id));
  } catch (err: unknown) {
    sendShowcaseError(res, err, 'Failed to cancel scheduled showcase update.');
  }
});
