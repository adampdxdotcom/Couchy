import { db } from '../../../db.ts';
import type { CivitaiTrpcClient, MultipartUploadResult } from '../core/civitaiTrpcClient.ts';
import { buildCivitaiTagsOnModels } from '../models/civitaiModelOptions.ts';
import { clearCivitaiUserProfileCache } from '../profile/civitaiUserProfileService.ts';
import { autoEnableCivitaiShareForModel } from '../sharing/civitaiAutoShareService.ts';
import { recordCivitaiScheduledEvent } from '../schedule/civitaiScheduleHistoryService.ts';
import type { CivitaiModelUploadJob } from '../../../../shared/civitaiUploadTypes.ts';
import type {
  NormalizedUploadRequest,
  SetUploadStepStatusFn,
  ValidatedUploadLocalFile,
} from './civitaiModelUploadValidation.ts';

/**
 * Step 1: Ensures the target Civitai model exists (reusing existing model on
 * `new_version` or retry, or calling `model.upsert` for new drafts).
 */
export async function ensureRemoteModelStep(params: {
  trpc: CivitaiTrpcClient;
  job: CivitaiModelUploadJob;
  request: NormalizedUploadRequest;
  setStepStatus: SetUploadStepStatusFn;
}): Promise<void> {
  const { trpc, job, request, setStepStatus } = params;

  if (request.mode === 'new_version') {
    job.createdModelId = request.existingCivitaiModelId!;
    setStepStatus('model', 'completed', `Using existing model #${job.createdModelId}`);
    return;
  }
  if (job.createdModelId) {
    setStepStatus('model', 'completed', `Reusing draft model #${job.createdModelId}`);
    return;
  }

  setStepStatus('model', 'running', `Creating draft model "${request.modelName}"`);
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
  setStepStatus('model', 'completed', `Created draft model #${createdId}`);
}

/**
 * Step 2: Creates the draft model version on Civitai (or reuses it on retry).
 */
export async function ensureRemoteVersionStep(params: {
  trpc: CivitaiTrpcClient;
  job: CivitaiModelUploadJob;
  request: NormalizedUploadRequest;
  setStepStatus: SetUploadStepStatusFn;
}): Promise<void> {
  const { trpc, job, request, setStepStatus } = params;

  if (job.createdVersionId) {
    setStepStatus('version', 'completed', `Reusing version #${job.createdVersionId}`);
    return;
  }

  setStepStatus(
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
  setStepStatus('version', 'completed', `Created version #${versionId}`);
}

/**
 * Step 3: Streams the local `.safetensors` file via multipart upload and attaches it
 * via `modelFile.create`, skipping already-finished stages on retry.
 */
export async function uploadAndAttachModelFileStep(params: {
  trpc: CivitaiTrpcClient;
  job: CivitaiModelUploadJob;
  localFile: ValidatedUploadLocalFile;
  uploadedFile: MultipartUploadResult | null;
  fileCreated: boolean;
  setStepStatus: SetUploadStepStatusFn;
}): Promise<{ uploadedFile: MultipartUploadResult | null; fileCreated: boolean }> {
  const { trpc, job, localFile, setStepStatus } = params;

  if (params.fileCreated) {
    setStepStatus('file', 'completed', `${localFile.filename} already attached`);
    return { uploadedFile: params.uploadedFile, fileCreated: true };
  }

  let uploadedFile = params.uploadedFile;
  if (!uploadedFile) {
    setStepStatus('file', 'running', `Requesting upload session for ${localFile.filename}`);
    let currentPartLabel = `Uploading ${localFile.filename}`;
    uploadedFile = await trpc.uploadModelFileMultipart({
      filePath: localFile.resolvedPath,
      filename: localFile.filename,
      fileSize: localFile.fileSize,
      onStatus: (detail) => {
        currentPartLabel = detail;
        setStepStatus('file', 'running', detail);
      },
      onProgress: (bytesUploaded, totalBytes) => {
        job.bytesUploaded = bytesUploaded;
        job.totalBytes = totalBytes;
        const pct =
          totalBytes > 0 ? Math.min(100, Math.round((bytesUploaded / totalBytes) * 100)) : 0;
        const labelBase = currentPartLabel.replace(/\s*\(\d+%\)$/, '');
        setStepStatus('file', 'running', `${labelBase} (${pct}%)`);
      },
    });
  }

  setStepStatus('file', 'running', `Attaching ${localFile.filename} to version`);
  await trpc.mutate('modelFile.create', {
    modelVersionId: job.createdVersionId,
    name: localFile.filename,
    url: uploadedFile.url,
    sizeKB: uploadedFile.sizeKB,
    type: 'Model',
    ...(uploadedFile.backend ? { backend: uploadedFile.backend } : {}),
    ...(uploadedFile.key ? { s3Path: uploadedFile.key } : {}),
  });

  job.bytesUploaded = localFile.fileSize;
  setStepStatus('file', 'completed', `Uploaded ${localFile.filename}`);
  return { uploadedFile, fileCreated: true };
}

/**
 * Step 5: Publishes or schedules the release when requested, links the remote IDs
 * back onto the local SQLite `models` row, and populates `job.result`.
 */
export async function finalizeAndLinkUploadedModelStep(params: {
  trpc: CivitaiTrpcClient;
  job: CivitaiModelUploadJob;
  request: NormalizedUploadRequest;
  uploadedPostImageCount: number;
  setStepStatus: SetUploadStepStatusFn;
}): Promise<void> {
  const { trpc, job, request, uploadedPostImageCount, setStepStatus } = params;

  let finalStatus: 'Draft' | 'Scheduled' | 'Published' = 'Draft';
  if (request.publishMode === 'schedule' && request.scheduledAt) {
    setStepStatus('finalize', 'running', 'Scheduling release on Civitai');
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
    setStepStatus('finalize', 'running', 'Publishing release on Civitai');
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
  const postUrl = job.createdPostId ? `https://civitai.com/posts/${job.createdPostId}/edit` : null;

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

  if (finalStatus === 'Scheduled' && request.scheduledAt && job.createdModelId) {
    const isNewVersion = request.mode === 'new_version' && Boolean(job.createdVersionId);
    const label = isNewVersion
      ? request.versionName
        ? `${job.localModelName} (${request.versionName})`
        : job.localModelName
      : request.modelName?.trim() || job.localModelName;
    recordCivitaiScheduledEvent({
      key: isNewVersion ? `version-${job.createdVersionId}` : `model-${job.createdModelId}`,
      kind: 'model',
      label,
      scheduledAt: request.scheduledAt,
      status: 'scheduled',
      targetType: isNewVersion ? 'version' : 'model',
      modelId: job.createdModelId,
      versionId: job.createdVersionId,
      modelType: request.modelType ?? null,
      baseModel: request.baseModel ?? null,
      url: modelUrl,
      wizardUrl,
      publishedUrl: modelUrl,
    });
  } else if (finalStatus === 'Published') {
    autoEnableCivitaiShareForModel({
      modelId: request.localModelId,
      civitaiModelId: job.createdModelId,
      civitaiVersionId: job.createdVersionId,
      reason: 'upload-published',
    });
  }
  clearCivitaiUserProfileCache();

  setStepStatus(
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
    uploadedImageCount: uploadedPostImageCount,
    linkedLocalModelId: request.localModelId,
  };
  job.updatedAt = new Date().toISOString();
}
