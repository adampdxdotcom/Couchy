import { Router } from 'express';
import {
  getCivitaiModelUploadContext,
  listCivitaiDraftAndScheduledModels,
  publishOrRescheduleCivitaiModel,
} from '../services/civitai/civitaiModelDraftsService.ts';
import {
  CivitaiModelUploadValidationError,
  getCivitaiModelUploadJob,
  listCivitaiModelUploadJobs,
  retryCivitaiModelUploadJob,
  startCivitaiModelUploadJob,
} from '../services/civitai/civitaiModelUploadService.ts';
import { CivitaiTrpcError } from '../services/civitai/civitaiTrpcClient.ts';
import { getErrorMessage } from '../utils/httpError.ts';

export const civitaiModelsRouter = Router();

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
 * Lists the user's Civitai Draft models, Scheduled models, and Published models with Scheduled versions.
 */
civitaiModelsRouter.get('/drafts', async (_req, res) => {
  try {
    const data = await listCivitaiDraftAndScheduledModels();
    res.json(data);
  } catch (err) {
    const status = err instanceof CivitaiTrpcError ? Math.min(502, Math.max(400, err.status)) : 500;
    res.status(status).json({ error: getErrorMessage(err, 'Failed to load Civitai drafts') });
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
