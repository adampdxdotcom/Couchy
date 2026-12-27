import { Router } from 'express';
import {
  listUnseenCivitaiActivity,
  markAllCivitaiActivitySeen,
  markCivitaiAccountPostSeen,
  markCivitaiActivitySeenForImage,
  syncCivitaiActivityForImage,
} from '../services/civitai/sync/civitaiActivitySyncService.ts';
import {
  evaluateCivitaiShareBatch,
  evaluateCivitaiShareEligibility,
} from '../services/civitai/sharing/civitaiShareEligibility.ts';
import {
  CivitaiShareValidationError,
  shareImageAsCivitaiDraft,
} from '../services/civitai/sharing/civitaiDraftShareService.ts';
import { CivitaiPayloadTooLargeError } from '../services/civitai/core/civitaiMcpClient.ts';
import {
  CivitaiPostPublishValidationError,
  publishOrScheduleCivitaiPost,
} from '../services/civitai/sharing/civitaiPostPublishService.ts';
import {
  CivitaiPostEditValidationError,
  getCivitaiPostEditDetails,
  updateCivitaiPostEdit,
} from '../services/civitai/sharing/civitaiPostEditService.ts';
import {
  CivitaiPostDeleteValidationError,
  deleteCivitaiPost,
} from '../services/civitai/sharing/civitaiPostDeleteService.ts';
import type {
  CivitaiPostEditSaveRequest,
  CivitaiPostPublishRequest,
  CivitaiShareDraftRequest,
} from '../../shared/apiTypes.ts';
import { getErrorCode, getErrorMessage } from '../../shared/errorUtils.ts';

export const imagesCivitaiRouter = Router();

/**
 * GET /api/images/civitai-share/unseen
 * Returns compact unseen Civitai activity entries for the top notification alert.
 */
imagesCivitaiRouter.get('/civitai-share/unseen', (_req, res) => {
  try {
    const items = listUnseenCivitaiActivity();
    res.json({ items });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to load unseen Civitai activity') });
  }
});

/**
 * POST /api/images/civitai-share/seen-all
 * Marks all current unseen Civitai activity across local shared images and account posts as seen.
 */
imagesCivitaiRouter.post('/civitai-share/seen-all', (_req, res) => {
  const updatedCount = markAllCivitaiActivitySeen();
  res.json({ ok: true, updatedCount });
});

/**
 * POST /api/images/civitai-share/account-posts/:postId/seen
 * Marks a single account-wide Civitai post as seen.
 */
imagesCivitaiRouter.post('/civitai-share/account-posts/:postId/seen', (req, res) => {
  const postId = Number(req.params.postId);
  if (!Number.isInteger(postId) || postId <= 0) {
    res.status(400).json({ error: 'Invalid Civitai post ID' });
    return;
  }
  const updated = markCivitaiAccountPostSeen(postId);
  res.json({ ok: true, updated });
});

/**
 * POST /api/images/civitai-share/check-batch
 * Evaluates Civitai share eligibility + prefill metadata for up to 30 gallery image IDs.
 */
imagesCivitaiRouter.post('/civitai-share/check-batch', async (req, res) => {
  try {
    const rawIds = Array.isArray(req.body?.imageIds) ? req.body.imageIds : [];
    const items = await evaluateCivitaiShareBatch(rawIds);
    res.json({ items });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to check Civitai share eligibility batch') });
  }
});

/**
 * GET /api/images/:id/civitai-share
 * Evaluates Civitai draft-sharing eligibility, lazily syncs publish/activity stats, and returns drafts.
 */
imagesCivitaiRouter.get('/:id/civitai-share', async (req, res) => {
  try {
    const imageId = Number(req.params.id);
    const seriesIdRaw = req.query.seriesId !== undefined ? Number(req.query.seriesId) : null;
    const seriesId = seriesIdRaw && Number.isFinite(seriesIdRaw) ? seriesIdRaw : null;
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    await syncCivitaiActivityForImage(
      imageId,
      forceRefresh ? { minIntervalMs: 0, syncComments: true } : { syncComments: true }
    ).catch(() => {});
    const status = await evaluateCivitaiShareEligibility(imageId, { seriesId });
    res.json(status);
  } catch (err: unknown) {
    const message = getErrorMessage(err, 'Failed to evaluate Civitai sharing eligibility');
    res.status(message === 'Image not found' ? 404 : 500).json({ error: message });
  }
});

/**
 * POST /api/images/:id/civitai-share/seen
 * Clears unseen Civitai activity indicators after the user inspects the image.
 */
imagesCivitaiRouter.post('/:id/civitai-share/seen', (req, res) => {
  const updated = markCivitaiActivitySeenForImage(Number(req.params.id));
  res.json({ ok: true, updated });
});

/**
 * POST /api/images/:id/civitai-share
 * Creates a private draft post (`publish: false`) on Civitai via MCP, optionally publishing or scheduling it.
 */
imagesCivitaiRouter.post('/:id/civitai-share', async (req, res) => {
  try {
    const result = await shareImageAsCivitaiDraft(
      Number(req.params.id),
      (req.body || {}) as CivitaiShareDraftRequest
    );
    res.json(result);
  } catch (err: unknown) {
    if (err instanceof CivitaiPayloadTooLargeError) {
      res.status(413).json({ error: getErrorMessage(err), code: getErrorCode(err) });
      return;
    }
    if (err instanceof CivitaiShareValidationError) {
      res.status(400).json({ error: getErrorMessage(err) });
      return;
    }
    res.status(502).json({ error: getErrorMessage(err, 'Failed to create Civitai draft post') });
  }
});

/**
 * POST /api/images/civitai-posts/:postId/publish
 * Publishes immediately or schedules/reschedules an existing Civitai draft or scheduled post.
 */
imagesCivitaiRouter.post('/civitai-posts/:postId/publish', async (req, res) => {
  try {
    const postId = Number(req.params.postId);
    if (!Number.isInteger(postId) || postId <= 0) {
      res.status(400).json({ error: 'Invalid Civitai post ID' });
      return;
    }
    const body = (req.body || {}) as Partial<CivitaiPostPublishRequest>;
    const action = body.action === 'schedule' ? 'schedule' : body.action === 'publish' ? 'publish' : null;
    if (!action) {
      res.status(400).json({ error: 'action must be "publish" or "schedule"' });
      return;
    }
    const result = await publishOrScheduleCivitaiPost({
      postId,
      action,
      scheduledAt: body.scheduledAt ?? null,
    });
    res.json(result);
  } catch (err: unknown) {
    if (err instanceof CivitaiPostPublishValidationError) {
      res.status(400).json({ error: getErrorMessage(err) });
      return;
    }
    res.status(502).json({ error: getErrorMessage(err, 'Failed to update Civitai post publish schedule') });
  }
});

/**
 * GET /api/images/civitai-posts/:postId/edit
 * Loads live editable title, description, tags, and ordered images for an existing Civitai post.
 */
imagesCivitaiRouter.get('/civitai-posts/:postId/edit', async (req, res) => {
  try {
    const postId = Number(req.params.postId);
    if (!Number.isInteger(postId) || postId <= 0) {
      res.status(400).json({ error: 'Invalid Civitai post ID' });
      return;
    }
    const details = await getCivitaiPostEditDetails(postId);
    res.json(details);
  } catch (err: unknown) {
    if (err instanceof CivitaiPostEditValidationError) {
      res.status(400).json({ error: getErrorMessage(err) });
      return;
    }
    res.status(502).json({ error: getErrorMessage(err, 'Failed to load Civitai post details') });
  }
});

/**
 * POST /api/images/civitai-posts/:postId/edit
 * Updates an existing Civitai post's title, description, tags, and photos (append, remove, reorder).
 */
imagesCivitaiRouter.post('/civitai-posts/:postId/edit', async (req, res) => {
  try {
    const postId = Number(req.params.postId);
    if (!Number.isInteger(postId) || postId <= 0) {
      res.status(400).json({ error: 'Invalid Civitai post ID' });
      return;
    }
    const body = (req.body || {}) as CivitaiPostEditSaveRequest;
    const result = await updateCivitaiPostEdit(postId, body);
    res.json(result);
  } catch (err: unknown) {
    if (err instanceof CivitaiPostEditValidationError) {
      res.status(400).json({ error: getErrorMessage(err) });
      return;
    }
    res.status(502).json({ error: getErrorMessage(err, 'Failed to save Civitai post edits') });
  }
});

/**
 * DELETE /api/images/civitai-posts/:postId
 * Permanently deletes an image post on Civitai and clears local draft/schedule rows for it.
 */
imagesCivitaiRouter.delete('/civitai-posts/:postId', async (req, res) => {
  try {
    const postId = Number(req.params.postId);
    if (!Number.isInteger(postId) || postId <= 0) {
      res.status(400).json({ error: 'Invalid Civitai post ID' });
      return;
    }
    const result = await deleteCivitaiPost(postId);
    res.json(result);
  } catch (err: unknown) {
    if (err instanceof CivitaiPostDeleteValidationError) {
      res.status(400).json({ error: getErrorMessage(err) });
      return;
    }
    res.status(502).json({ error: getErrorMessage(err, 'Failed to delete Civitai post') });
  }
});
