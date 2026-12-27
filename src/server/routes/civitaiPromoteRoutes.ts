import { Router } from 'express';
import { getErrorMessage } from '../utils/httpError.ts';
import { getPromoteCandidatePool } from '../services/civitai/schedule/civitaiPromoteCandidatesService.ts';
import {
  CivitaiPromoteBatchError,
  cancelPromoteBatchJob,
  getActivePromoteBatchJob,
  getPromoteBatchJob,
  listPromoteBatchJobs,
  startPromoteBatchJob,
} from '../services/civitai/schedule/civitaiPromoteBatchService.ts';

export const civitaiPromoteRouter = Router();

function parseOptionalPositiveInt(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function handlePromoteError(res: any, err: unknown, fallback: string) {
  if (err instanceof CivitaiPromoteBatchError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: getErrorMessage(err, fallback) });
}

/** GET /api/civitai/promote/pool */
civitaiPromoteRouter.get('/pool', async (req, res) => {
  try {
    const modelVersionId = parseOptionalPositiveInt(req.query.modelVersionId);
    const civitaiModelId =
      typeof req.query.civitaiModelId === 'string' && req.query.civitaiModelId.trim()
        ? req.query.civitaiModelId.trim().slice(0, 64)
        : null;
    const minRatingRaw = req.query.minRating !== undefined ? Number(req.query.minRating) : 4;
    const minRating = Number.isFinite(minRatingRaw) ? minRatingRaw : 4;
    const unsharedOnly = req.query.unsharedOnly !== '0' && req.query.unsharedOnly !== 'false';

    const pool = await getPromoteCandidatePool({
      modelVersionId,
      civitaiModelId,
      minRating,
      unsharedOnly,
    });
    res.json(pool);
  } catch (err: unknown) {
    handlePromoteError(res, err, 'Failed to load promotable models and image pool.');
  }
});

/** GET /api/civitai/promote/jobs */
civitaiPromoteRouter.get('/jobs', (_req, res) => {
  try {
    res.json({
      activeJob: getActivePromoteBatchJob(),
      jobs: listPromoteBatchJobs(),
    });
  } catch (err: unknown) {
    handlePromoteError(res, err, 'Failed to list Promote Model batch jobs.');
  }
});

/** GET /api/civitai/promote/jobs/:jobId */
civitaiPromoteRouter.get('/jobs/:jobId', (req, res) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    if (!jobId) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const job = getPromoteBatchJob(jobId);
    if (!job) {
      res.status(404).json({ error: 'Batch job not found.' });
      return;
    }
    res.json({ job });
  } catch (err: unknown) {
    handlePromoteError(res, err, 'Failed to fetch batch job status.');
  }
});

/** POST /api/civitai/promote/jobs */
civitaiPromoteRouter.post('/jobs', (req, res) => {
  try {
    const job = startPromoteBatchJob(req.body || {});
    res.status(201).json({ job });
  } catch (err: unknown) {
    handlePromoteError(res, err, 'Failed to start Promote Model batch job.');
  }
});

/** POST /api/civitai/promote/jobs/:jobId/cancel */
civitaiPromoteRouter.post('/jobs/:jobId/cancel', (req, res) => {
  try {
    const jobId = String(req.params.jobId || '').trim();
    if (!jobId) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const job = cancelPromoteBatchJob(jobId);
    res.json({ job });
  } catch (err: unknown) {
    handlePromoteError(res, err, 'Failed to cancel batch job.');
  }
});
