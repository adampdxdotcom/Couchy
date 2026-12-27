import crypto from 'crypto';
import { appConfig } from '../../../config.ts';
import { CivitaiTrpcClient, type MultipartUploadResult } from '../core/civitaiTrpcClient.ts';
import {
  CivitaiModelUploadValidationError,
  validateAndNormalizeUploadRequest,
  type CivitaiModelUploadDeps,
  type NormalizedUploadRequest,
  type ValidatedUploadLocalFile,
} from './civitaiModelUploadValidation.ts';
import { uploadAndScanSampleImagesStep } from './civitaiModelUploadSamples.ts';
import {
  ensureRemoteModelStep,
  ensureRemoteVersionStep,
  finalizeAndLinkUploadedModelStep,
  uploadAndAttachModelFileStep,
} from './civitaiModelUploadSteps.ts';
import type {
  CivitaiModelUploadJob,
  CivitaiModelUploadRequest,
  CivitaiUploadStepKey,
  CivitaiUploadStepState,
} from '../../../../shared/civitaiUploadTypes.ts';
import { getErrorMessage } from '../../../../shared/errorUtils.ts';

export { CivitaiModelUploadValidationError, type CivitaiModelUploadDeps };

interface InternalJobState {
  job: CivitaiModelUploadJob;
  request: NormalizedUploadRequest;
  localFile: ValidatedUploadLocalFile;
  uploadedFile: MultipartUploadResult | null;
  fileCreated: boolean;
  uploadedPostImageCount: number;
  deps?: CivitaiModelUploadDeps;
  runningPromise: Promise<CivitaiModelUploadJob> | null;
}

const MAX_RETAINED_JOBS = 40;
const jobStore = new Map<string, InternalJobState>();

function buildInitialSteps(request: NormalizedUploadRequest): CivitaiUploadStepState[] {
  const finalizeLabel =
    request.publishMode === 'schedule'
      ? 'Schedule release & link locally'
      : request.publishMode === 'publish'
      ? 'Publish release & link locally'
      : 'Save draft & link locally';

  return [
    {
      key: 'model',
      label: request.mode === 'new_version' ? 'Select Civitai model' : 'Create Civitai model',
      status: 'pending',
      detail: null,
    },
    {
      key: 'version',
      label: 'Create model version',
      status: 'pending',
      detail: null,
    },
    {
      key: 'file',
      label: 'Upload model weights (.safetensors)',
      status: 'pending',
      detail: null,
    },
    {
      key: 'images',
      label:
        request.sampleImageIds.length > 0
          ? `Upload sample images (${request.sampleImageIds.length})`
          : 'Sample images (none selected)',
      status: 'pending',
      detail: null,
    },
    {
      key: 'finalize',
      label: finalizeLabel,
      status: 'pending',
      detail: null,
    },
  ];
}

function cloneJobSnapshot(job: CivitaiModelUploadJob): CivitaiModelUploadJob {
  return {
    ...job,
    steps: job.steps.map((s) => ({ ...s })),
    result: job.result ? { ...job.result } : null,
  };
}

function recalculateStepProgress(job: CivitaiModelUploadJob): void {
  let completed = 0;
  let activeIndex = job.steps.length;
  for (let i = 0; i < job.steps.length; i++) {
    const st = job.steps[i].status;
    if (st === 'completed' || st === 'skipped') {
      completed += 1;
    } else if (activeIndex === job.steps.length) {
      activeIndex = i + 1;
    }
  }
  job.completedSteps = completed;
  job.currentStepIndex = Math.min(job.totalSteps, activeIndex);
  job.updatedAt = new Date().toISOString();
}

function setStepStatus(
  job: CivitaiModelUploadJob,
  key: CivitaiUploadStepKey,
  status: CivitaiUploadStepState['status'],
  detail: string | null
): void {
  const step = job.steps.find((s) => s.key === key);
  if (step) {
    step.status = status;
    step.detail = detail;
  }
  recalculateStepProgress(job);
}

async function executeUploadPipeline(state: InternalJobState): Promise<CivitaiModelUploadJob> {
  const { job, request, localFile, deps } = state;
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  const trpc = new CivitaiTrpcClient(apiKey, deps);
  const updateStep = (
    key: CivitaiUploadStepKey,
    status: CivitaiUploadStepState['status'],
    detail: string | null
  ) => setStepStatus(job, key, status, detail);

  job.status = 'running';
  job.error = null;
  job.canRetry = false;
  job.updatedAt = new Date().toISOString();

  let activeStep: CivitaiUploadStepKey = 'model';

  try {
    activeStep = 'model';
    await ensureRemoteModelStep({ trpc, job, request, setStepStatus: updateStep });

    activeStep = 'version';
    await ensureRemoteVersionStep({ trpc, job, request, setStepStatus: updateStep });

    activeStep = 'file';
    const fileOutcome = await uploadAndAttachModelFileStep({
      trpc,
      job,
      localFile,
      uploadedFile: state.uploadedFile,
      fileCreated: state.fileCreated,
      setStepStatus: updateStep,
    });
    state.uploadedFile = fileOutcome.uploadedFile;
    state.fileCreated = fileOutcome.fileCreated;

    activeStep = 'images';
    state.uploadedPostImageCount = await uploadAndScanSampleImagesStep({
      apiKey,
      trpc,
      job,
      request,
      uploadedPostImageCount: state.uploadedPostImageCount,
      deps,
      setStepStatus: updateStep,
    });

    activeStep = 'finalize';
    await finalizeAndLinkUploadedModelStep({
      trpc,
      job,
      request,
      uploadedPostImageCount: state.uploadedPostImageCount,
      setStepStatus: updateStep,
    });

    return cloneJobSnapshot(job);
  } catch (err: unknown) {
    const message = getErrorMessage(err, 'Civitai upload step failed.');
    console.error(`[CivitaiModelUpload] Job ${job.id} failed at step "${activeStep}": ${message}`);
    updateStep(activeStep, 'failed', message);
    job.status = 'failed';
    job.error = message;
    job.canRetry = true;
    job.updatedAt = new Date().toISOString();
    return cloneJobSnapshot(job);
  } finally {
    state.runningPromise = null;
  }
}

function pruneOldJobs(): void {
  if (jobStore.size <= MAX_RETAINED_JOBS) return;
  const oldest = Array.from(jobStore.values())
    .filter((s) => s.job.status === 'completed' || s.job.status === 'failed')
    .sort((a, b) => a.job.createdAt.localeCompare(b.job.createdAt));
  while (jobStore.size > MAX_RETAINED_JOBS && oldest.length > 0) {
    const item = oldest.shift()!;
    jobStore.delete(item.job.id);
  }
}

/**
 * Validates the upload request, registers a 5-step tracked upload job, and starts execution.
 */
export function startCivitaiModelUploadJob(
  rawRequest: CivitaiModelUploadRequest,
  deps?: CivitaiModelUploadDeps
): CivitaiModelUploadJob {
  const { normalized, localModelName, localFile } = validateAndNormalizeUploadRequest(
    rawRequest,
    deps
  );
  const nowIso = new Date().toISOString();
  const id = `civitai-up-${crypto.randomUUID()}`;
  const steps = buildInitialSteps(normalized);

  const job: CivitaiModelUploadJob = {
    id,
    status: 'queued',
    mode: normalized.mode,
    publishMode: normalized.publishMode,
    localModelId: normalized.localModelId,
    localModelName,
    createdAt: nowIso,
    updatedAt: nowIso,
    currentStepIndex: 1,
    totalSteps: steps.length,
    completedSteps: 0,
    steps,
    bytesUploaded: 0,
    totalBytes: localFile.fileSize,
    imagesUploaded: 0,
    totalImages: normalized.sampleImageIds.length,
    scanStatus: 'idle',
    canRetry: false,
    error: null,
    createdModelId: normalized.mode === 'new_version' ? normalized.existingCivitaiModelId : null,
    createdVersionId: null,
    createdPostId: null,
    result: null,
  };

  const state: InternalJobState = {
    job,
    request: normalized,
    localFile,
    uploadedFile: null,
    fileCreated: false,
    uploadedPostImageCount: 0,
    deps,
    runningPromise: null,
  };

  jobStore.set(id, state);
  pruneOldJobs();
  state.runningPromise = executeUploadPipeline(state);
  return cloneJobSnapshot(job);
}

/** Returns the live snapshot of a tracked upload job, or null if unknown. */
export function getCivitaiModelUploadJob(jobId: string): CivitaiModelUploadJob | null {
  const state = jobStore.get(jobId);
  return state ? cloneJobSnapshot(state.job) : null;
}

/** Lists recent tracked Civitai model upload jobs (newest first). */
export function listCivitaiModelUploadJobs(): CivitaiModelUploadJob[] {
  return Array.from(jobStore.values())
    .map((s) => cloneJobSnapshot(s.job))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Resumes a failed upload job from the failed step without duplicating remote resources. */
export function retryCivitaiModelUploadJob(
  jobId: string,
  depsOverride?: CivitaiModelUploadDeps
): CivitaiModelUploadJob {
  const state = jobStore.get(jobId);
  if (!state) {
    throw new CivitaiModelUploadValidationError('Upload job not found.');
  }
  if (state.job.status === 'running' || state.job.status === 'queued') {
    return cloneJobSnapshot(state.job);
  }
  if (state.job.status !== 'failed') {
    throw new CivitaiModelUploadValidationError('Only failed upload jobs can be retried.');
  }

  if (depsOverride) {
    state.deps = { ...state.deps, ...depsOverride };
  }
  for (const step of state.job.steps) {
    if (step.status === 'failed') {
      step.status = 'pending';
      step.detail = null;
    }
  }
  state.job.status = 'queued';
  state.job.error = null;
  state.job.canRetry = false;
  recalculateStepProgress(state.job);
  state.runningPromise = executeUploadPipeline(state);
  return cloneJobSnapshot(state.job);
}

/** Awaits completion of an active upload job (primarily for tests). */
export async function waitForCivitaiModelUploadJob(
  jobId: string
): Promise<CivitaiModelUploadJob | null> {
  const state = jobStore.get(jobId);
  if (!state) return null;
  if (state.runningPromise) {
    await state.runningPromise;
  }
  return cloneJobSnapshot(state.job);
}

/** Clears in-memory upload jobs (for tests). */
export function clearCivitaiModelUploadJobs(): void {
  jobStore.clear();
}
