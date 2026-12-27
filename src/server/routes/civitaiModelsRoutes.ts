import { Router } from 'express';
import {
  getCivitaiModelUploadContext,
  listCivitaiDraftAndScheduledModels,
  publishOrRescheduleCivitaiModel,
} from '../services/civitai/upload/civitaiModelDraftsService.ts';
import { listLocalScheduledCivitaiImagePosts } from '../services/civitai/schedule/civitaiScheduledImagesService.ts';
import {
  listPastScheduledCivitaiEvents,
  syncActiveScheduledEventsToHistory,
} from '../services/civitai/schedule/civitaiScheduleHistoryService.ts';
import {
  backfillPublishedCouchyPostsToHistory,
  ensureCivitaiScheduleHistoryBackfilled,
} from '../services/civitai/schedule/civitaiScheduleBackfillService.ts';
import {
  CivitaiModelUploadValidationError,
  getCivitaiModelUploadJob,
  listCivitaiModelUploadJobs,
  retryCivitaiModelUploadJob,
  startCivitaiModelUploadJob,
} from '../services/civitai/upload/civitaiModelUploadService.ts';
import { getCivitaiModelPerformanceHistory } from '../services/civitai/models/civitaiModelPerformanceService.ts';
import {
  CivitaiModelEditValidationError,
  getCivitaiModelEditDetails,
  updateCivitaiExistingModel,
} from '../services/civitai/upload/civitaiModelEditService.ts';
import { CivitaiTrpcError } from '../services/civitai/core/civitaiTrpcClient.ts';
import { registerCivitaiAnalyticsRoutes } from './civitaiAnalyticsRoutes.ts';
import { logger } from '../logger.ts';
import { getErrorMessage } from '../utils/httpError.ts';
import type { CivitaiPerformancePeriod } from '../../shared/civitaiPerformanceTypes.ts';

export const civitaiModelsRouter = Router();

const VALID_PERIODS = new Set<CivitaiPerformancePeriod>(['day', 'week', 'month', 'year']);

// Mount performance, growth, telemetry, digest, trends, briefs, and Advisor chat endpoints
registerCivitaiAnalyticsRoutes(civitaiModelsRouter);

/**
 * GET /api/civitai/models/upload-context
 * Returns local LoRAs (with linked character portrait & trigger words), existing Civitai models,
 * and supported base model / licensing options for the unified Civitai uploader.
 */
civitaiModelsRouter.get('/upload-context', async (_req, res) => {
  try {
    const context = await getCivitaiModelUploadContext();
    res.json(context);
  } catch (err) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to load Civitai upload context') });
  }
});

/**
 * GET /api/civitai/models/drafts
 * Lists the user's Civitai Draft/Scheduled models alongside locally scheduled Civitai image posts.
 */
civitaiModelsRouter.get('/drafts', async (_req, res) => {
  try {
    const data = await listCivitaiDraftAndScheduledModels();
    let scheduledImages: ReturnType<typeof listLocalScheduledCivitaiImagePosts> = [];
    let pastScheduledEvents: ReturnType<typeof listPastScheduledCivitaiEvents> = [];
    try {
      scheduledImages = listLocalScheduledCivitaiImagePosts();
      await ensureCivitaiScheduleHistoryBackfilled();
      syncActiveScheduledEventsToHistory({ drafts: data.items, scheduledImages });
      pastScheduledEvents = listPastScheduledCivitaiEvents();
    } catch (localErr) {
      logger.warn(
        'CivitaiScheduledImages',
        'Failed to load local scheduled image posts for drafts calendar',
        getErrorMessage(localErr, 'Unknown SQLite error')
      );
    }
    res.json({ ...data, scheduledImages, pastScheduledEvents });
  } catch (err) {
    const status = err instanceof CivitaiTrpcError ? Math.min(502, Math.max(400, err.status)) : 500;
    res.status(status).json({ error: getErrorMessage(err, 'Failed to load Civitai drafts') });
  }
});

/**
 * GET /api/civitai/models/scheduled-images
 * Fast local-only endpoint listing Civitai image posts scheduled from Couchy.
 */
civitaiModelsRouter.get('/scheduled-images', (_req, res) => {
  try {
    backfillPublishedCouchyPostsToHistory();
    const items = listLocalScheduledCivitaiImagePosts();
    const pastScheduledEvents = listPastScheduledCivitaiEvents();
    res.json({ items, pastScheduledEvents });
  } catch (err) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to load scheduled image posts') });
  }
});

/**
 * GET /api/civitai/models/upload-jobs
 * Lists recent tracked multi-step Civitai model upload jobs.
 */
civitaiModelsRouter.get('/upload-jobs', (_req, res) => {
  res.json({ items: listCivitaiModelUploadJobs() });
});

/**
 * POST /api/civitai/models/upload-jobs
 * Validates payload and launches a tracked 5-step Civitai model or version upload job.
 */
civitaiModelsRouter.post('/upload-jobs', (req, res) => {
  try {
    const job = startCivitaiModelUploadJob(req.body || {});
    res.status(202).json({ job });
  } catch (err) {
    const status = err instanceof CivitaiModelUploadValidationError ? 400 : 500;
    res.status(status).json({ error: getErrorMessage(err, 'Failed to start Civitai model upload') });
  }
});

/**
 * GET /api/civitai/models/upload-jobs/:jobId
 * Returns the live step-by-step status snapshot for an active or completed upload job.
 */
civitaiModelsRouter.get('/upload-jobs/:jobId', (req, res) => {
  const jobId = String(req.params.jobId || '').trim();
  const job = jobId ? getCivitaiModelUploadJob(jobId) : null;
  if (!job) {
    res.status(404).json({ error: 'Upload job not found' });
    return;
  }
  res.json({ job });
});

/**
 * POST /api/civitai/models/upload-jobs/:jobId/retry
 * Resumes a failed upload job from its failed step without duplicating remote drafts.
 */
civitaiModelsRouter.post('/upload-jobs/:jobId/retry', (req, res) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    const job = retryCivitaiModelUploadJob(jobId);
    res.status(202).json({ job });
  } catch (err) {
    const status = err instanceof CivitaiModelUploadValidationError ? 400 : 500;
    res.status(status).json({ error: getErrorMessage(err, 'Failed to retry upload job') });
  }
});

/**
 * POST /api/civitai/models/publish-action
 * Publishes or schedules an existing Civitai Draft/Scheduled model or model version.
 */
civitaiModelsRouter.post('/publish-action', async (req, res) => {
  try {
    const result = await publishOrRescheduleCivitaiModel(req.body || {});
    res.json(result);
  } catch (err) {
    const status = err instanceof CivitaiTrpcError ? Math.min(502, Math.max(400, err.status)) : 400;
    res.status(status).json({ error: getErrorMessage(err, 'Failed to publish or schedule release') });
  }
});

/**
 * GET /api/civitai/models/:civitaiModelId/history?period=day|week|month|year
 * Returns bucketed historical Downloads, Model Thumbs Up, and Photo Reactions snapshots.
 */
civitaiModelsRouter.get('/:civitaiModelId/history', (req, res) => {
  try {
    const modelId = String(req.params.civitaiModelId || '').trim();
    if (!modelId) {
      res.status(400).json({ error: 'Missing civitaiModelId' });
      return;
    }
    const rawPeriod = String(req.query.period || 'month').toLowerCase() as CivitaiPerformancePeriod;
    const period: CivitaiPerformancePeriod = VALID_PERIODS.has(rawPeriod) ? rawPeriod : 'month';
    const history = getCivitaiModelPerformanceHistory(modelId, period);
    res.json(history);
  } catch (err) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to load Civitai model history') });
  }
});

/**
 * GET /api/civitai/models/:civitaiModelId/edit-details?versionId=...
 * Fetches live editable model, version, and showcase post details for Edit Existing mode.
 */
civitaiModelsRouter.get('/:civitaiModelId/edit-details', async (req, res) => {
  try {
    const modelId = Number(req.params.civitaiModelId);
    const rawVer = req.query.versionId ? Number(req.query.versionId) : null;
    const versionId = rawVer && Number.isInteger(rawVer) && rawVer > 0 ? rawVer : null;
    const data = await getCivitaiModelEditDetails(modelId, versionId);
    res.json(data);
  } catch (err) {
    const status =
      err instanceof CivitaiModelEditValidationError
        ? 400
        : err instanceof CivitaiTrpcError
        ? Math.min(502, Math.max(400, err.status))
        : 500;
    const message = getErrorMessage(err, 'Failed to load Civitai model details');
    logger.error('CivitaiModelEdit', `GET /edit-details failed for model #${req.params.civitaiModelId}`, message);
    res.status(status).json({ error: message });
  }
});

/**
 * POST /api/civitai/models/:civitaiModelId/update
 * Updates an existing Civitai model, version, and attached post (including optional new sample images).
 */
civitaiModelsRouter.post('/:civitaiModelId/update', async (req, res) => {
  try {
    const modelId = Number(req.params.civitaiModelId);
    const result = await updateCivitaiExistingModel({
      ...(req.body || {}),
      civitaiModelId: modelId,
    });
    res.json(result);
  } catch (err) {
    const status =
      err instanceof CivitaiModelEditValidationError
        ? 400
        : err instanceof CivitaiTrpcError
        ? Math.min(502, Math.max(400, err.status))
        : 500;
    const message = getErrorMessage(err, 'Failed to save Civitai model updates');
    logger.error('CivitaiModelEdit', `POST /update failed for model #${req.params.civitaiModelId}`, message);
    res.status(status).json({ error: message });
  }
});
