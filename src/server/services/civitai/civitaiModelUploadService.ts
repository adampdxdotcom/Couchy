import crypto from 'crypto';
import path from 'path';
import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { resolveImageDiskPath } from '../scannerService.ts';
import { prepareCivitaiImagePayload } from './civitaiImagePayload.ts';
import {
  CivitaiMcpClient,
  CivitaiPayloadTooLargeError,
  type CivitaiMcpClientDeps,
} from './civitaiMcpClient.ts';
import {
  CivitaiTrpcClient,
  type CivitaiTrpcClientDeps,
  type MultipartUploadResult,
} from './civitaiTrpcClient.ts';
import {
  CIVITAI_ATTESTATION_BASE_MODELS,
  CIVITAI_COMMERCIAL_USE_OPTIONS,
  resolveConfinedLocalModelPath,
} from './civitaiModelDraftsService.ts';
import {
  buildCivitaiPaidAccessPayload,
  buildCivitaiTagsOnModels,
  normalizeCivitaiAvailability,
  normalizeCivitaiBaseModelType,
  normalizeCivitaiCheckpointType,
  normalizeCivitaiModelType,
  normalizeCivitaiUsageControl,
  normalizeStrengthSettings,
  parseOptionalEpochs,
} from './civitaiModelOptions.ts';
import { clearCivitaiUserProfileCache } from './civitaiUserProfileService.ts';
import { autoEnableCivitaiShareForModel } from './civitaiAutoShareService.ts';
import { sanitizeArticleHtml } from './civitaiArticleHtmlPreservation.ts';
import { CIVITAI_MAX_POST_IMAGES } from './civitaiShareStackEligibility.ts';
import type { CivitaiShareUploadMode } from '../../../shared/apiTypes.ts';
import type {
  CivitaiBaseModelType,
  CivitaiCheckpointType,
  CivitaiCommercialUseOption,
  CivitaiModelAvailability,
  CivitaiModelType,
  CivitaiModelUploadJob,
  CivitaiModelUploadRequest,
  CivitaiUploadStepKey,
  CivitaiUploadStepState,
  CivitaiUsageControl,
  CivitaiVersionStrengthSettings,
} from '../../../shared/civitaiUploadTypes.ts';

export class CivitaiModelUploadValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CivitaiModelUploadValidationError';
  }
}

export interface CivitaiModelUploadDeps extends CivitaiTrpcClientDeps {
  apiKey?: string;
  allowedModelRoots?: string[];
  mcpDeps?: CivitaiMcpClientDeps;
  /** Override image scan polling cadence (useful for fast deterministic unit tests) */
  scanPollIntervalMs?: number;
  scanMaxAttempts?: number;
}

interface InternalJobState {
  job: CivitaiModelUploadJob;
  request: NormalizedUploadRequest;
  localFile: {
    resolvedPath: string;
    filename: string;
    fileSize: number;
  };
  uploadedFile: MultipartUploadResult | null;
  fileCreated: boolean;
  uploadedPostImageCount: number;
  deps?: CivitaiModelUploadDeps;
  runningPromise: Promise<CivitaiModelUploadJob> | null;
}

interface NormalizedUploadRequest {
  mode: 'new_model' | 'new_version';
  localModelId: number;
  existingCivitaiModelId: number | null;
  modelName: string;
  modelType: CivitaiModelType;
  checkpointType: CivitaiCheckpointType | null;
  primaryCategory: string | null;
  availability: CivitaiModelAvailability;
  modelDescription: string | null;
  tags: string[];
  nsfw: boolean;
  poi: boolean;
  minor: boolean;
  sfwOnly: boolean;
  allowNoCredit: boolean;
  allowCommercialUse: CivitaiCommercialUseOption[];
  allowDerivatives: boolean;
  allowDifferentLicense: boolean;
  versionName: string;
  baseModel: string;
  baseModelType: CivitaiBaseModelType | null;
  versionDescription: string | null;
  trainedWords: string[];
  epochs: number | null;
  steps: number | null;
  clipSkip: number | null;
  strengthSettings: CivitaiVersionStrengthSettings | null;
  usageControl: CivitaiUsageControl;
  requireAuth: boolean;
  paidAccessPayload: ReturnType<typeof buildCivitaiPaidAccessPayload>;
  confirmBaseModelAttestation: boolean;
  sampleImageIds: number[];
  samplePostTitle: string | null;
  samplePostDetail: string | null;
  sampleImageUploadMode: CivitaiShareUploadMode;
  publishMode: 'draft' | 'schedule' | 'publish';
  scheduledAt: string | null;
}

const MAX_RETAINED_JOBS = 40;
const jobStore = new Map<string, InternalJobState>();

const ALLOWED_COMMERCIAL_SET = new Set<string>(CIVITAI_COMMERCIAL_USE_OPTIONS);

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

function normalizeStringList(items?: string[], maxCount = 30): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of items) {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      clean.push(trimmed);
      if (clean.length >= maxCount) break;
    }
  }
  return clean;
}

function validateAndNormalizeRequest(
  raw: CivitaiModelUploadRequest,
  deps?: CivitaiModelUploadDeps
): {
  normalized: NormalizedUploadRequest;
  localModelName: string;
  localFile: { resolvedPath: string; filename: string; fileSize: number };
} {
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    throw new CivitaiModelUploadValidationError('CIVITAI_API_KEY is not configured.');
  }

  const mode = raw.mode === 'new_version' ? 'new_version' : 'new_model';
  const localModelId = Number(raw.localModelId);
  if (!Number.isInteger(localModelId) || localModelId <= 0) {
    throw new CivitaiModelUploadValidationError('Select a valid local LoRA to upload.');
  }

  const modelRow = db
    .prepare(
      `SELECT id, name, filename, file_path, download_file_path
       FROM models WHERE id = ?`
    )
    .get(localModelId) as
    | {
        id: number;
        name: string;
        filename: string;
        file_path: string | null;
        download_file_path: string | null;
      }
    | undefined;

  if (!modelRow) {
    throw new CivitaiModelUploadValidationError(`Local model #${localModelId} was not found.`);
  }

  const confined = resolveConfinedLocalModelPath(
    modelRow.file_path,
    modelRow.download_file_path,
    deps?.allowedModelRoots
  );
  if (!confined) {
    throw new CivitaiModelUploadValidationError(
      `Local file for "${modelRow.filename}" could not be found inside configured model folders.`
    );
  }

  const existingCivitaiModelId =
    raw.existingCivitaiModelId !== undefined && raw.existingCivitaiModelId !== null
      ? Number(raw.existingCivitaiModelId)
      : null;
  if (mode === 'new_version' && (!existingCivitaiModelId || !Number.isInteger(existingCivitaiModelId) || existingCivitaiModelId <= 0)) {
    throw new CivitaiModelUploadValidationError(
      'Select an existing Civitai model when uploading a new version.'
    );
  }

  const modelName = String(raw.modelName ?? '').trim();
  if (mode === 'new_model' && !modelName) {
    throw new CivitaiModelUploadValidationError('Model name is required.');
  }

  const versionName = String(raw.versionName ?? '').trim();
  if (!versionName) {
    throw new CivitaiModelUploadValidationError('Version name is required (e.g. v1.0).');
  }

  const baseModel = String(raw.baseModel ?? '').trim();
  if (!baseModel) {
    throw new CivitaiModelUploadValidationError('Base model is required.');
  }

  const confirmBaseModelAttestation = Boolean(raw.confirmBaseModelAttestation);
  if (CIVITAI_ATTESTATION_BASE_MODELS.includes(baseModel) && !confirmBaseModelAttestation) {
    throw new CivitaiModelUploadValidationError(
      `Models built on ${baseModel} require confirming training and sharing rights.`
    );
  }

  const publishMode: 'draft' | 'schedule' | 'publish' =
    raw.publishMode === 'schedule' || raw.publishMode === 'publish' ? raw.publishMode : 'draft';

  let scheduledAt: string | null = null;
  if (publishMode === 'schedule') {
    const parsedDate = raw.scheduledAt ? new Date(raw.scheduledAt) : null;
    if (!parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.getTime() <= Date.now()) {
      throw new CivitaiModelUploadValidationError(
        'Scheduled release date/time must be in the future.'
      );
    }
    scheduledAt = parsedDate.toISOString();
  }

  const rawImageIds = Array.isArray(raw.sampleImageIds) ? raw.sampleImageIds : [];
  const sampleImageIds: number[] = [];
  const seenImg = new Set<number>();
  for (const idVal of rawImageIds) {
    const id = Number(idVal);
    if (Number.isInteger(id) && id > 0 && !seenImg.has(id)) {
      seenImg.add(id);
      sampleImageIds.push(id);
    }
  }
  if (sampleImageIds.length > CIVITAI_MAX_POST_IMAGES) {
    throw new CivitaiModelUploadValidationError(
      `Civitai posts support at most ${CIVITAI_MAX_POST_IMAGES} sample images (${sampleImageIds.length} selected).`
    );
  }

  const modelType = normalizeCivitaiModelType(raw.modelType);
  const checkpointType =
    modelType === 'Checkpoint' ? normalizeCivitaiCheckpointType(raw.checkpointType) : null;
  const primaryCategory = String(raw.primaryCategory ?? '').trim().toLowerCase() || null;
  const availability = normalizeCivitaiAvailability(raw.availability);
  const baseModelType = normalizeCivitaiBaseModelType(raw.baseModelType);
  const usageControl = normalizeCivitaiUsageControl(raw.usageControl);
  const requireAuth = raw.requireAuth !== undefined ? Boolean(raw.requireAuth) : true;

  // Civitai enforces that Private models must be SFW-only
  const sfwOnly = availability === 'Private' ? true : Boolean(raw.sfwOnly);
  const nsfw = sfwOnly ? false : Boolean(raw.nsfw);

  const commercialUseRaw: CivitaiCommercialUseOption[] = Array.isArray(raw.allowCommercialUse)
    ? raw.allowCommercialUse.filter((v): v is CivitaiCommercialUseOption =>
        ALLOWED_COMMERCIAL_SET.has(String(v))
      )
    : ['Image', 'RentCivit'];
  const allowCommercialUse: CivitaiCommercialUseOption[] =
    commercialUseRaw.length > 0 ? commercialUseRaw : ['None'];

  const parsedEpochs = parseOptionalEpochs(raw.epochs);
  const parsedSteps =
    raw.steps !== undefined && raw.steps !== null && Number.isFinite(Number(raw.steps)) && Number(raw.steps) > 0
      ? Math.round(Number(raw.steps))
      : null;
  const parsedClipSkip =
    raw.clipSkip !== undefined && raw.clipSkip !== null && Number.isFinite(Number(raw.clipSkip))
      ? Math.max(1, Math.min(12, Math.round(Number(raw.clipSkip))))
      : null;

  const throwValidation = (msg: string): never => {
    throw new CivitaiModelUploadValidationError(msg);
  };
  const strengthSettings = normalizeStrengthSettings(raw.strengthSettings, throwValidation);
  const paidAccessPayload = buildCivitaiPaidAccessPayload(raw.earlyAccess, usageControl, throwValidation);

  return {
    normalized: {
      mode,
      localModelId,
      existingCivitaiModelId,
      modelName: modelName || modelRow.name,
      modelType,
      checkpointType,
      primaryCategory,
      availability,
      modelDescription: sanitizeArticleHtml(raw.modelDescription, { allowTrustedEmbedIframes: false }) || null,
      tags: normalizeStringList(raw.tags, 20),
      nsfw,
      poi: Boolean(raw.poi),
      minor: Boolean(raw.minor),
      sfwOnly,
      allowNoCredit: raw.allowNoCredit !== undefined ? Boolean(raw.allowNoCredit) : true,
      allowCommercialUse,
      allowDerivatives: raw.allowDerivatives !== undefined ? Boolean(raw.allowDerivatives) : true,
      allowDifferentLicense:
        raw.allowDifferentLicense !== undefined ? Boolean(raw.allowDifferentLicense) : true,
      versionName,
      baseModel,
      baseModelType,
      versionDescription: raw.versionDescription?.trim() || null,
      trainedWords: normalizeStringList(raw.trainedWords, 30),
      epochs: parsedEpochs,
      steps: parsedSteps,
      clipSkip: parsedClipSkip,
      strengthSettings,
      usageControl,
      requireAuth,
      paidAccessPayload,
      confirmBaseModelAttestation,
      sampleImageIds,
      samplePostTitle: raw.samplePostTitle?.trim() || null,
      samplePostDetail: raw.samplePostDetail?.trim() || null,
      sampleImageUploadMode: raw.sampleImageUploadMode === 'jpeg_exif' ? 'jpeg_exif' : 'original_png',
      publishMode,
      scheduledAt,
    },
    localModelName: modelRow.name,
    localFile: {
      resolvedPath: confined.resolvedPath,
      filename: path.basename(modelRow.filename || confined.resolvedPath),
      fileSize: confined.fileSize,
    },
  };
}

/**
 * Polls `post.getEdit` briefly until Civitai finishes scanning uploaded sample images.
 * Halts with an explicit error if Civitai blocks an image before scheduled/immediate publish.
 */
async function waitForPostImagesScan(params: {
  trpc: CivitaiTrpcClient;
  postId: number;
  job: CivitaiModelUploadJob;
  pollIntervalMs: number;
  maxAttempts: number;
}): Promise<'scanned' | 'timeout'> {
  const { trpc, postId, job, pollIntervalMs, maxAttempts } = params;
  job.scanStatus = 'pending';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const postEdit = await trpc
      .query<any>('post.getEdit', { id: postId })
      .catch(() => null);
    const images: any[] = Array.isArray(postEdit?.images) ? postEdit.images : [];

    if (images.length > 0) {
      const blocked = images.filter(
        (img) => String(img?.ingestion || '').toLowerCase() === 'blocked'
      );
      if (blocked.length > 0) {
        job.scanStatus = 'blocked';
        const reason = blocked[0]?.blockedFor ? ` (${blocked[0].blockedFor})` : '';
        throw new Error(
          `Civitai blocked ${blocked.length} sample image(s) during scanning${reason}. Review or replace them in the Civitai draft before publishing.`
        );
      }

      const pending = images.filter((img) => {
        const state = String(img?.ingestion || '').toLowerCase();
        return state === 'pending' || state === 'rescan' || !state;
      });
      const scannedCount = images.length - pending.length;
      setStepStatus(
        job,
        'images',
        'running',
        `Scanning sample images on Civitai (${scannedCount}/${images.length} scanned)`
      );

      if (pending.length === 0) {
        job.scanStatus = 'scanned';
        return 'scanned';
      }
    }

    if (attempt < maxAttempts && pollIntervalMs > 0) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
  }

  job.scanStatus = 'timeout';
  return 'timeout';
}

async function executeUploadPipeline(state: InternalJobState): Promise<CivitaiModelUploadJob> {
  const { job, request, localFile, deps } = state;
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  const trpc = new CivitaiTrpcClient(apiKey, deps);

  job.status = 'running';
  job.error = null;
  job.canRetry = false;
  job.updatedAt = new Date().toISOString();

  let activeStep: CivitaiUploadStepKey = 'model';

  try {
    // STEP 1: Create new model or attach to existing model
    activeStep = 'model';
    if (request.mode === 'new_version') {
      job.createdModelId = request.existingCivitaiModelId!;
      setStepStatus(job, 'model', 'completed', `Using existing model #${job.createdModelId}`);
    } else if (job.createdModelId) {
      setStepStatus(job, 'model', 'completed', `Reusing draft model #${job.createdModelId}`);
    } else {
      setStepStatus(job, 'model', 'running', `Creating draft model "${request.modelName}"`);
      const modelPayload: Record<string, unknown> = {
        name: request.modelName,
        description: request.modelDescription ?? '',
        type: request.modelType,
        uploadType: 'Created',
        status: 'Draft',
        availability: request.availability,
        tagsOnModels: buildCivitaiTagsOnModels(request.primaryCategory, request.tags),
        nsfw: request.nsfw,
        poi: request.poi,
        minor: request.minor,
        sfwOnly: request.sfwOnly,
        allowNoCredit: request.allowNoCredit,
        allowCommercialUse: request.allowCommercialUse,
        allowDerivatives: request.allowDerivatives,
        allowDifferentLicense: request.allowDifferentLicense,
      };
      if (request.checkpointType) {
        modelPayload.checkpointType = request.checkpointType;
      }

      const modelRes = await trpc.mutate<{ id?: number }>('model.upsert', modelPayload);
      const createdId = Number(modelRes?.id);
      if (!Number.isInteger(createdId) || createdId <= 0) {
        throw new Error('Civitai model.upsert did not return a valid model ID.');
      }
      job.createdModelId = createdId;
      setStepStatus(job, 'model', 'completed', `Created draft model #${createdId}`);
    }

    // STEP 2: Create model version
    activeStep = 'version';
    if (job.createdVersionId) {
      setStepStatus(job, 'version', 'completed', `Reusing version #${job.createdVersionId}`);
    } else {
      setStepStatus(
        job,
        'version',
        'running',
        `Creating version "${request.versionName}" (${request.baseModel})`
      );
      const versionPayload: Record<string, unknown> = {
        modelId: job.createdModelId,
        name: request.versionName,
        baseModel: request.baseModel,
        description: request.versionDescription ?? '',
        trainedWords: request.trainedWords,
        status: 'Draft',
        usageControl: request.usageControl,
        requireAuth: request.requireAuth,
      };
      if (request.baseModelType) versionPayload.baseModelType = request.baseModelType;
      if (request.epochs !== null) versionPayload.epochs = request.epochs;
      if (request.steps !== null) versionPayload.steps = request.steps;
      if (request.clipSkip !== null) versionPayload.clipSkip = request.clipSkip;
      if (request.strengthSettings) versionPayload.settings = request.strengthSettings;
      if (request.paidAccessPayload) {
        versionPayload.paidAccess = request.paidAccessPayload.paidAccess;
        versionPayload.rightsAffirmed = request.paidAccessPayload.rightsAffirmed;
      }
      if (request.confirmBaseModelAttestation) {
        versionPayload.baseModelAttested = true;
      }

      const versionRes = await trpc.mutate<{ id?: number }>('modelVersion.upsert', versionPayload);
      const versionId = Number(versionRes?.id);
      if (!Number.isInteger(versionId) || versionId <= 0) {
        throw new Error('Civitai modelVersion.upsert did not return a valid version ID.');
      }
      job.createdVersionId = versionId;
      setStepStatus(job, 'version', 'completed', `Created version #${versionId}`);
    }

    // STEP 3: Stream local .safetensors file & register modelFile
    activeStep = 'file';
    if (state.fileCreated) {
      setStepStatus(job, 'file', 'completed', `${localFile.filename} already attached`);
    } else {
      let uploadedFile = state.uploadedFile;
      if (!uploadedFile) {
        setStepStatus(job, 'file', 'running', `Requesting upload session for ${localFile.filename}`);
        let currentPartLabel = `Uploading ${localFile.filename}`;
        uploadedFile = await trpc.uploadModelFileMultipart({
          filePath: localFile.resolvedPath,
          filename: localFile.filename,
          fileSize: localFile.fileSize,
          onStatus: (detail) => {
            currentPartLabel = detail;
            setStepStatus(job, 'file', 'running', detail);
          },
          onProgress: (bytesUploaded, totalBytes) => {
            job.bytesUploaded = bytesUploaded;
            job.totalBytes = totalBytes;
            const pct =
              totalBytes > 0 ? Math.min(100, Math.round((bytesUploaded / totalBytes) * 100)) : 0;
            const labelBase = currentPartLabel.replace(/\s*\(\d+%\)$/, '');
            setStepStatus(job, 'file', 'running', `${labelBase} (${pct}%)`);
          },
        });
        state.uploadedFile = uploadedFile;
      }

      setStepStatus(job, 'file', 'running', `Attaching ${localFile.filename} to version`);
      await trpc.mutate('modelFile.create', {
        modelVersionId: job.createdVersionId,
        name: localFile.filename,
        url: uploadedFile.url,
        sizeKB: uploadedFile.sizeKB,
        type: 'Model',
        ...(uploadedFile.backend ? { backend: uploadedFile.backend } : {}),
        ...(uploadedFile.key ? { s3Path: uploadedFile.key } : {}),
      });
      state.fileCreated = true;
      job.bytesUploaded = localFile.fileSize;
      setStepStatus(job, 'file', 'completed', `Uploaded ${localFile.filename}`);
    }

    // STEP 4: Upload selected sample gallery images & optionally wait for Civitai scan
    activeStep = 'images';
    if (request.sampleImageIds.length === 0) {
      setStepStatus(job, 'images', 'skipped', 'No sample images selected');
    } else {
      if (!job.createdPostId) {
        const mcpClient = new CivitaiMcpClient(apiKey, {
          fetchFn: deps?.fetchFn,
          ...deps?.mcpDeps,
        });
        await mcpClient.initialize();
        await mcpClient.verifyAccountReady();

        const uploadedImages: Array<{ uuid: string; width: number; height: number }> = [];
        const imgLookup = db.prepare(
          `SELECT id, relative_path, width, height FROM images WHERE id = ?`
        );

        for (let idx = 0; idx < request.sampleImageIds.length; idx++) {
          const imgId = request.sampleImageIds[idx];
          const imgRow = imgLookup.get(imgId) as
            | { id: number; relative_path: string; width: number | null; height: number | null }
            | undefined;
          if (!imgRow) {
            throw new Error(`Selected gallery image #${imgId} was not found.`);
          }

          setStepStatus(
            job,
            'images',
            'running',
            `Uploading sample image ${idx + 1} of ${request.sampleImageIds.length}`
          );

          const diskPath = resolveImageDiskPath(imgRow);
          let prepared = await prepareCivitaiImagePayload(
            imgRow.id,
            diskPath,
            Number(imgRow.width || 0),
            Number(imgRow.height || 0),
            request.sampleImageUploadMode
          );

          let uploaded: { uuid: string; width?: number; height?: number };
          try {
            uploaded = await mcpClient.uploadImage({
              base64Data: prepared.base64Data,
              contentType: prepared.contentType,
            });
          } catch (err) {
            if (err instanceof CivitaiPayloadTooLargeError && request.sampleImageUploadMode !== 'jpeg_exif') {
              prepared = await prepareCivitaiImagePayload(
                imgRow.id,
                diskPath,
                Number(imgRow.width || 0),
                Number(imgRow.height || 0),
                'jpeg_exif'
              );
              uploaded = await mcpClient.uploadImage({
                base64Data: prepared.base64Data,
                contentType: prepared.contentType,
              });
            } else {
              throw err;
            }
          }

          uploadedImages.push({
            uuid: uploaded.uuid,
            width: uploaded.width || prepared.width || 1024,
            height: uploaded.height || prepared.height || 1024,
          });
          job.imagesUploaded = uploadedImages.length;
          job.updatedAt = new Date().toISOString();
        }

        const postRes = await mcpClient.createDraftPost({
          title: request.samplePostTitle || request.modelName,
          detail: request.samplePostDetail || undefined,
          modelVersionId: job.createdVersionId,
          images: uploadedImages,
        });
        job.createdPostId = postRes.postId;
        state.uploadedPostImageCount = uploadedImages.length;
      }

      if (request.publishMode !== 'draft' && job.createdPostId) {
        const scanOutcome = await waitForPostImagesScan({
          trpc,
          postId: job.createdPostId,
          job,
          pollIntervalMs: deps?.scanPollIntervalMs ?? 2000,
          maxAttempts: deps?.scanMaxAttempts ?? 15,
        });
        setStepStatus(
          job,
          'images',
          'completed',
          scanOutcome === 'scanned'
            ? `Uploaded & scanned ${state.uploadedPostImageCount} sample image(s)`
            : `Uploaded ${state.uploadedPostImageCount} image(s) (scan still finishing on Civitai)`
        );
      } else {
        setStepStatus(
          job,
          'images',
          'completed',
          `Attached ${state.uploadedPostImageCount} sample image(s) to draft post`
        );
      }
    }

    // STEP 5: Finalize (Draft / Schedule / Publish) & link local model row
    activeStep = 'finalize';
    let finalStatus: 'Draft' | 'Scheduled' | 'Published' = 'Draft';
    if (request.publishMode === 'schedule' && request.scheduledAt) {
      setStepStatus(job, 'finalize', 'running', 'Scheduling release on Civitai');
      const meta = { values: { publishedAt: ['Date'] } };
      if (request.mode === 'new_version') {
        await trpc.mutate(
          'modelVersion.publish',
          { id: job.createdVersionId, publishedAt: request.scheduledAt },
          meta
        );
      } else {
        await trpc.mutate(
          'model.publish',
          {
            id: job.createdModelId,
            versionIds: [job.createdVersionId],
            publishedAt: request.scheduledAt,
          },
          meta
        );
      }
      finalStatus = 'Scheduled';
    } else if (request.publishMode === 'publish') {
      setStepStatus(job, 'finalize', 'running', 'Publishing release on Civitai');
      if (request.mode === 'new_version') {
        await trpc.mutate('modelVersion.publish', { id: job.createdVersionId });
      } else {
        await trpc.mutate('model.publish', {
          id: job.createdModelId,
          versionIds: [job.createdVersionId],
        });
      }
      finalStatus = 'Published';
    }

    const modelUrl = `https://civitai.com/models/${job.createdModelId}?modelVersionId=${job.createdVersionId}`;
    const wizardUrl = `https://civitai.com/models/${job.createdModelId}/wizard`;
    const postUrl = job.createdPostId
      ? `https://civitai.com/posts/${job.createdPostId}/edit`
      : null;

    // Auto-link newly uploaded model/version back onto the local Couchy model row
    db.prepare(
      `UPDATE models
       SET civitai_id = ?,
           civitai_version_id = ?,
           civitai_url = ?,
           civitai_model_status = ?,
           base_model = COALESCE(?, base_model),
           is_own_civitai_upload = 1
       WHERE id = ?`
    ).run(
      String(job.createdModelId),
      String(job.createdVersionId),
      modelUrl,
      finalStatus,
      request.baseModel,
      request.localModelId
    );
    if (finalStatus === 'Published') {
      autoEnableCivitaiShareForModel({
        modelId: request.localModelId,
        civitaiModelId: job.createdModelId,
        civitaiVersionId: job.createdVersionId,
        reason: 'upload-published',
      });
    }
    clearCivitaiUserProfileCache();

    setStepStatus(
      job,
      'finalize',
      'completed',
      finalStatus === 'Scheduled'
        ? `Scheduled for ${new Date(request.scheduledAt!).toLocaleString()}`
        : finalStatus === 'Published'
        ? 'Published & linked to local LoRA'
        : 'Saved as draft & linked to local LoRA'
    );

    job.status = 'completed';
    job.canRetry = false;
    job.result = {
      civitaiModelId: job.createdModelId!,
      civitaiVersionId: job.createdVersionId!,
      civitaiPostId: job.createdPostId,
      modelUrl,
      wizardUrl,
      postUrl,
      publishMode: request.publishMode,
      scheduledAt: request.scheduledAt,
      finalStatus,
      uploadedImageCount: state.uploadedPostImageCount,
      linkedLocalModelId: request.localModelId,
    };
    job.updatedAt = new Date().toISOString();
    return cloneJobSnapshot(job);
  } catch (err: any) {
    const message = err?.message || 'Civitai upload step failed.';
    console.error(`[CivitaiModelUpload] Job ${job.id} failed at step "${activeStep}": ${message}`);
    setStepStatus(job, activeStep, 'failed', message);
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
  const { normalized, localModelName, localFile } = validateAndNormalizeRequest(rawRequest, deps);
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
export async function waitForCivitaiModelUploadJob(jobId: string): Promise<CivitaiModelUploadJob | null> {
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
