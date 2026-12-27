import crypto from 'crypto';
import { appConfig } from '../../../config.ts';
import { notifyWorkspaceDataChanged } from '../../comfyuiLiveMonitor.ts';
import { shareCustomSetAsCivitaiDraft } from '../sharing/civitaiDraftMultiUpload.ts';
import {
  CivitaiPostPublishValidationError,
  validatePostScheduleTimestamp,
} from '../sharing/civitaiPostPublishService.ts';
import type { CivitaiDraftShareDeps } from '../sharing/civitaiDraftShareHelpers.ts';
import type {
  CivitaiPromoteBatchJob,
  CivitaiPromoteBatchPostInput,
  CivitaiPromoteBatchPostProgress,
  CivitaiPromoteBatchStartRequest,
} from '../../../../shared/civitaiPromoteTypes.ts';
import type { CivitaiDomain, CivitaiShareUploadMode } from '../../../../shared/apiCivitaiShareTypes.ts';
import { getErrorMessage } from '../../../../shared/errorUtils.ts';

const MAX_BATCH_POSTS = 50;
const MAX_IMAGES_PER_POST = 20;
const MAX_RETAINED_JOBS = 10;
const DEFAULT_PACING_DELAY_MS = 2000;

export class CivitaiPromoteBatchError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'CivitaiPromoteBatchError';
    this.statusCode = statusCode;
  }
}

export interface PromoteBatchRunnerDeps {
  sharePostFn?: typeof shareCustomSetAsCivitaiDraft;
  shareDeps?: CivitaiDraftShareDeps;
  pacingDelayMs?: number;
  skipApiKeyCheck?: boolean;
  onJobUpdated?: (job: CivitaiPromoteBatchJob) => void;
}

interface InternalPromoteJob {
  snapshot: CivitaiPromoteBatchJob;
  cancelRequested: boolean;
  uploadMode: CivitaiShareUploadMode;
  validatedPosts: CivitaiPromoteBatchPostInput[];
}

const jobStore = new Map<string, InternalPromoteJob>();
const jobOrder: string[] = [];

function cloneJob(job: CivitaiPromoteBatchJob): CivitaiPromoteBatchJob {
  return {
    ...job,
    posts: job.posts.map((p) => ({ ...p, imageIds: [...p.imageIds] })),
  };
}

/** Constructs a safe Civitai post/draft URL strictly from allowlisted domain and integer ID. */
function buildSafeCivitaiUrl(domain: CivitaiDomain, postId: number | null, edit = false): string | null {
  if (!postId || !Number.isInteger(postId) || postId <= 0) return null;
  const host = domain === 'civitai.red' ? 'civitai.red' : 'civitai.com';
  return edit ? `https://${host}/posts/${postId}/edit` : `https://${host}/posts/${postId}`;
}

function recalculateCounts(job: CivitaiPromoteBatchJob): void {
  let scheduled = 0;
  let draftFallback = 0;
  let failed = 0;
  let cancelled = 0;
  for (const p of job.posts) {
    if (p.status === 'scheduled') scheduled += 1;
    else if (p.status === 'draft_fallback') draftFallback += 1;
    else if (p.status === 'failed') failed += 1;
    else if (p.status === 'cancelled') cancelled += 1;
  }
  job.scheduledCount = scheduled;
  job.draftFallbackCount = draftFallback;
  job.failedCount = failed;
  job.cancelledCount = cancelled;
  job.updatedAt = new Date().toISOString();
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pruneOldJobs(): void {
  while (jobOrder.length > MAX_RETAINED_JOBS) {
    const oldestId = jobOrder.shift();
    if (oldestId) {
      const entry = jobStore.get(oldestId);
      if (entry && entry.snapshot.status === 'running') {
        jobOrder.push(oldestId);
        break;
      }
      jobStore.delete(oldestId);
    }
  }
}

/** Validates and normalizes an incoming batch drip request before starting a job. */
function validateBatchRequest(req: CivitaiPromoteBatchStartRequest): {
  modelVersionId: number;
  modelName: string;
  targetDomain: CivitaiDomain;
  uploadMode: CivitaiShareUploadMode;
  posts: CivitaiPromoteBatchPostInput[];
} {
  const modelVersionId = Number(req?.modelVersionId);
  if (!Number.isSafeInteger(modelVersionId) || modelVersionId <= 0) {
    throw new CivitaiPromoteBatchError('Select a valid Civitai model version to promote.', 400);
  }

  const targetDomain: CivitaiDomain =
    req?.targetDomain === 'civitai.red' ? 'civitai.red' : 'civitai.com';
  const uploadMode: CivitaiShareUploadMode =
    req?.uploadMode === 'jpeg_exif' ? 'jpeg_exif' : 'original_png';
  const modelName = String(req?.modelName || `Model v${modelVersionId}`).trim().slice(0, 140);

  if (!Array.isArray(req?.posts) || req.posts.length === 0) {
    throw new CivitaiPromoteBatchError('Batch must include at least 1 scheduled post.', 400);
  }
  if (req.posts.length > MAX_BATCH_POSTS) {
    throw new CivitaiPromoteBatchError(
      `Batch scheduling supports at most ${MAX_BATCH_POSTS} posts per run.`,
      400
    );
  }

  const posts: CivitaiPromoteBatchPostInput[] = [];
  for (let i = 0; i < req.posts.length; i++) {
    const raw = req.posts[i];
    if (!raw || !Array.isArray(raw.imageIds) || raw.imageIds.length === 0) {
      throw new CivitaiPromoteBatchError(`Post #${i + 1} must include at least 1 image.`, 400);
    }
    if (raw.imageIds.length > MAX_IMAGES_PER_POST) {
      throw new CivitaiPromoteBatchError(
        `Post #${i + 1} exceeds Civitai's ${MAX_IMAGES_PER_POST}-image limit.`,
        400
      );
    }

    const cleanIds: number[] = [];
    const seen = new Set<number>();
    for (const rawId of raw.imageIds) {
      const id = Number(rawId);
      if (!Number.isSafeInteger(id) || id <= 0) {
        throw new CivitaiPromoteBatchError(`Post #${i + 1} contains an invalid image ID.`, 400);
      }
      if (!seen.has(id)) {
        seen.add(id);
        cleanIds.push(id);
      }
    }

    let validIso: string;
    try {
      validIso = validatePostScheduleTimestamp(raw.scheduledAt);
    } catch (err) {
      if (err instanceof CivitaiPostPublishValidationError) {
        throw new CivitaiPromoteBatchError(`Post #${i + 1}: ${err.message}`, 400);
      }
      throw new CivitaiPromoteBatchError(`Post #${i + 1} has an invalid schedule date/time.`, 400);
    }

    const cleanTags = Array.isArray(raw.tags)
      ? raw.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20)
      : [];

    posts.push({
      slotIndex: i,
      imageIds: cleanIds,
      scheduledAt: validIso,
      title: String(raw.title || `${modelName} — Set ${i + 1}`).trim().slice(0, 120),
      detail: String(raw.detail || '').trim().slice(0, 2000),
      tags: cleanTags,
    });
  }

  return { modelVersionId, modelName, targetDomain, uploadMode, posts };
}

/** Runs each planned post sequentially with Draft fallback isolation and pacing delay. */
async function executePromoteBatchJob(
  internal: InternalPromoteJob,
  deps?: PromoteBatchRunnerDeps
): Promise<void> {
  const job = internal.snapshot;
  const shareFn = deps?.sharePostFn ?? shareCustomSetAsCivitaiDraft;
  const pacingMs = deps?.pacingDelayMs ?? DEFAULT_PACING_DELAY_MS;

  for (let i = 0; i < internal.validatedPosts.length; i++) {
    const postInput = internal.validatedPosts[i];
    const progress = job.posts[i];

    if (internal.cancelRequested) {
      progress.status = 'cancelled';
      continue;
    }

    job.currentSlotIndex = i;
    progress.status = 'uploading';
    recalculateCounts(job);
    deps?.onJobUpdated?.(cloneJob(job));

    try {
      const res = await shareFn(
        postInput.imageIds[0],
        {
          shareScope: 'custom',
          selectedImageIds: postInput.imageIds,
          title: postInput.title,
          detail: postInput.detail,
          tags: postInput.tags,
          modelVersionId: job.modelVersionId,
          targetDomain: job.targetDomain,
          uploadMode: internal.uploadMode,
          publishMode: 'schedule',
          scheduledAt: postInput.scheduledAt,
        },
        {
          publishMode: 'schedule',
          scheduledAt: postInput.scheduledAt,
        },
        deps?.shareDeps
      );

      progress.postId = res.postId;
      progress.draftUrl = buildSafeCivitaiUrl(res.domain, res.postId, true);
      progress.publishedUrl = buildSafeCivitaiUrl(res.domain, res.postId, false);

      if (res.publishFailed || res.publishMode === 'draft') {
        // Keep flagged/unschedulable post safely as a private Draft and continue the batch
        progress.status = 'draft_fallback';
        progress.warning =
          res.publishWarning ||
          'Post saved as a private Draft because Civitai scanning or scheduling did not complete.';
      } else {
        progress.status = 'scheduled';
      }
    } catch (err: unknown) {
      progress.status = 'failed';
      progress.error = getErrorMessage(err, 'Failed to upload and schedule this post.');
    }

    recalculateCounts(job);
    deps?.onJobUpdated?.(cloneJob(job));

    // Pace requests between posts unless this was the final post or cancellation was requested
    if (i < internal.validatedPosts.length - 1 && !internal.cancelRequested) {
      await sleep(pacingMs);
    }
  }

  job.currentSlotIndex = null;
  job.completedAt = new Date().toISOString();
  recalculateCounts(job);

  if (internal.cancelRequested && job.cancelledCount > 0) {
    job.status = 'cancelled';
  } else if (job.scheduledCount === 0 && job.draftFallbackCount === 0 && job.failedCount > 0) {
    job.status = 'failed';
  } else if (job.draftFallbackCount > 0 || job.failedCount > 0) {
    job.status = 'completed_with_warnings';
  } else {
    job.status = 'completed';
  }

  deps?.onJobUpdated?.(cloneJob(job));
  notifyWorkspaceDataChanged();
}

/** Starts a new sequential Promote Model batch scheduling job in the background. */
export function startPromoteBatchJob(
  req: CivitaiPromoteBatchStartRequest,
  deps?: PromoteBatchRunnerDeps
): CivitaiPromoteBatchJob {
  if (!deps?.skipApiKeyCheck && !appConfig.civitaiApiKey) {
    throw new CivitaiPromoteBatchError(
      'CIVITAI_API_KEY is not configured in the server environment.',
      400
    );
  }

  const running = getActivePromoteBatchJob();
  if (running) {
    throw new CivitaiPromoteBatchError(
      'A Promote Model batch is already running. Wait for it to finish or cancel it first.',
      409
    );
  }

  const validated = validateBatchRequest(req);
  const nowIso = new Date().toISOString();
  const jobId = `promote-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

  const posts: CivitaiPromoteBatchPostProgress[] = validated.posts.map((p) => ({
    slotIndex: p.slotIndex,
    scheduledAt: p.scheduledAt,
    title: p.title,
    imageIds: [...p.imageIds],
    coverThumbnailUrl: p.imageIds[0] ? `/api/images/${p.imageIds[0]}/thumbnail` : null,
    status: 'pending',
    postId: null,
    draftUrl: null,
    publishedUrl: null,
    warning: null,
    error: null,
  }));

  const snapshot: CivitaiPromoteBatchJob = {
    jobId,
    modelVersionId: validated.modelVersionId,
    modelName: validated.modelName,
    targetDomain: validated.targetDomain,
    status: 'running',
    createdAt: nowIso,
    updatedAt: nowIso,
    completedAt: null,
    totalPosts: posts.length,
    scheduledCount: 0,
    draftFallbackCount: 0,
    failedCount: 0,
    cancelledCount: 0,
    currentSlotIndex: 0,
    posts,
  };

  const internal: InternalPromoteJob = {
    snapshot,
    cancelRequested: false,
    uploadMode: validated.uploadMode,
    validatedPosts: validated.posts,
  };

  jobStore.set(jobId, internal);
  jobOrder.push(jobId);
  pruneOldJobs();

  // Fire sequential execution asynchronously so the HTTP response returns immediately
  void executePromoteBatchJob(internal, deps);

  return cloneJob(snapshot);
}

/** Requests cancellation for any remaining unstarted posts in an active batch job. */
export function cancelPromoteBatchJob(jobId: string): CivitaiPromoteBatchJob {
  const internal = jobStore.get(jobId);
  if (!internal) {
    throw new CivitaiPromoteBatchError('Batch job not found.', 404);
  }
  if (internal.snapshot.status === 'running') {
    internal.cancelRequested = true;
    internal.snapshot.updatedAt = new Date().toISOString();
  }
  return cloneJob(internal.snapshot);
}

/** Returns a single batch job snapshot by ID, or null if not found. */
export function getPromoteBatchJob(jobId: string): CivitaiPromoteBatchJob | null {
  const internal = jobStore.get(jobId);
  return internal ? cloneJob(internal.snapshot) : null;
}

/** Returns the currently running batch job, if any. */
export function getActivePromoteBatchJob(): CivitaiPromoteBatchJob | null {
  for (const entry of jobStore.values()) {
    if (entry.snapshot.status === 'running') {
      return cloneJob(entry.snapshot);
    }
  }
  return null;
}

/** Lists recent batch jobs newest-first. */
export function listPromoteBatchJobs(): CivitaiPromoteBatchJob[] {
  return [...jobOrder]
    .reverse()
    .map((id) => jobStore.get(id))
    .filter((entry): entry is InternalPromoteJob => Boolean(entry))
    .map((entry) => cloneJob(entry.snapshot));
}

/** Test helper to clear retained batch job state between unit tests. */
export function resetPromoteBatchJobsForTests(): void {
  jobStore.clear();
  jobOrder.length = 0;
}
