import { appConfig } from '../../../config.ts';
import { logger } from '../../../logger.ts';
import { CivitaiTrpcClient, CivitaiTrpcError } from '../core/civitaiTrpcClient.ts';
import { fetchCivitaiModelByIdWithDomainFallback } from '../core/civitaiDualDomainPostFetch.ts';
import { clearCivitaiUserProfileCache } from '../profile/civitaiUserProfileService.ts';
import { recordCivitaiModelStatusChange } from '../sharing/civitaiAutoShareService.ts';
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
} from '../models/civitaiModelOptions.ts';
import { restorePreservedBlocks } from '../articles/civitaiArticleHtmlPreservation.ts';
import {
  ALLOWED_MODEL_STATUSES,
  CivitaiModelEditValidationError,
  MAX_SAMPLE_IMAGES,
  normalizeCommercialUse,
  normalizeStringList,
  sanitizePostHtml,
  type CivitaiModelEditDeps,
} from './civitaiModelEditHelpers.ts';
import { uploadAndAttachSampleImages } from './civitaiModelEditSampleUpload.ts';
import type {
  CivitaiModelUpdateRequest,
  CivitaiModelUpdateResponse,
} from '../../../../shared/civitaiUploadTypes.ts';

/**
 * Saves updates to an existing Civitai model, version, and attached showcase post,
 * optionally uploading and appending additional local gallery sample images.
 * Never deletes models, posts, images, or swaps model weight files.
 */
export async function updateCivitaiExistingModel(
  raw: CivitaiModelUpdateRequest,
  deps?: CivitaiModelEditDeps
): Promise<CivitaiModelUpdateResponse> {
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    throw new CivitaiModelEditValidationError('CIVITAI_API_KEY is not configured.');
  }

  const modelId = Number(raw.civitaiModelId);
  const versionId = Number(raw.civitaiVersionId);
  if (!Number.isInteger(modelId) || modelId <= 0) {
    throw new CivitaiModelEditValidationError('Valid Civitai model ID is required.');
  }
  if (!Number.isInteger(versionId) || versionId <= 0) {
    throw new CivitaiModelEditValidationError('Valid Civitai version ID is required.');
  }

  const modelName = String(raw.modelName || '').trim();
  const versionName = String(raw.versionName || '').trim();
  const baseModel = String(raw.baseModel || '').trim();
  if (!modelName) throw new CivitaiModelEditValidationError('Model name is required.');
  if (!versionName) throw new CivitaiModelEditValidationError('Version name is required.');
  if (!baseModel) throw new CivitaiModelEditValidationError('Base model is required.');

  const addSampleImageIds = Array.isArray(raw.addSampleImageIds)
    ? Array.from(
        new Set(raw.addSampleImageIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))
      )
    : [];
  if (addSampleImageIds.length > MAX_SAMPLE_IMAGES) {
    throw new CivitaiModelEditValidationError(
      `You can append at most ${MAX_SAMPLE_IMAGES} sample images at once.`
    );
  }

  const epochs = parseOptionalEpochs(raw.epochs);
  const steps =
    raw.steps !== undefined &&
    raw.steps !== null &&
    Number.isFinite(Number(raw.steps)) &&
    Number(raw.steps) > 0
      ? Math.round(Number(raw.steps))
      : null;
  const clipSkip =
    raw.clipSkip !== undefined && raw.clipSkip !== null && Number.isFinite(Number(raw.clipSkip))
      ? Math.max(1, Math.min(12, Math.round(Number(raw.clipSkip))))
      : null;

  const modelType = normalizeCivitaiModelType(raw.modelType);
  const checkpointType =
    modelType === 'Checkpoint' ? normalizeCivitaiCheckpointType(raw.checkpointType) : null;
  const availability = normalizeCivitaiAvailability(raw.availability);
  const baseModelType = normalizeCivitaiBaseModelType(raw.baseModelType);
  const usageControl = normalizeCivitaiUsageControl(raw.usageControl);
  const requireAuth = raw.requireAuth !== undefined ? Boolean(raw.requireAuth) : true;
  const sfwOnly = availability === 'Private' ? true : Boolean(raw.sfwOnly);
  const nsfw = sfwOnly ? false : Boolean(raw.nsfw);

  const throwValidation = (msg: string): never => {
    throw new CivitaiModelEditValidationError(msg);
  };
  const strengthSettings = normalizeStrengthSettings(raw.strengthSettings, throwValidation);
  const paidAccessPayload = buildCivitaiPaidAccessPayload(
    raw.earlyAccess,
    usageControl,
    throwValidation
  );

  const trpc = new CivitaiTrpcClient(apiKey, deps);
  const warnings: string[] = [];

  const runMutationStep = async (procedure: string, payload: Record<string, unknown>) => {
    try {
      await trpc.mutate(procedure, payload);
    } catch (err) {
      const baseMsg = err instanceof Error ? err.message : String(err);
      const taggedMsg = baseMsg.includes(procedure) ? baseMsg : `${procedure}: ${baseMsg}`;
      logger.error(
        'CivitaiModelEdit',
        `Failed ${procedure} for model #${modelId} (version #${versionId})`,
        taggedMsg
      );
      if (err instanceof CivitaiTrpcError) {
        throw new CivitaiTrpcError(taggedMsg, err.status);
      }
      throw new Error(taggedMsg);
    }
  };

  // 1. Update model metadata (upsert with existing ID preserves current publish status)
  const finalModelDescription = restorePreservedBlocks(
    raw.modelDescription ?? '',
    raw.descriptionPreservedBlocks
  );
  const uploadType =
    typeof raw.uploadType === 'string' && raw.uploadType.trim() ? raw.uploadType.trim() : 'Created';
  let resolvedModelStatus =
    typeof raw.modelStatus === 'string' && ALLOWED_MODEL_STATUSES.has(raw.modelStatus.trim())
      ? raw.modelStatus.trim()
      : '';
  if (!resolvedModelStatus) {
    // Look up current status from Civitai (with .red fallback) if caller omitted it so we never downgrade a Published model
    const currentModelRes = await fetchCivitaiModelByIdWithDomainFallback(
      apiKey,
      modelId,
      deps
    ).catch(() => null);
    const liveStatus =
      typeof currentModelRes?.rawModel?.status === 'string'
        ? currentModelRes.rawModel.status.trim()
        : '';
    resolvedModelStatus = ALLOWED_MODEL_STATUSES.has(liveStatus) ? liveStatus : 'Draft';
  }
  const resolvedVersionStatus =
    typeof raw.versionStatus === 'string' && ALLOWED_MODEL_STATUSES.has(raw.versionStatus.trim())
      ? raw.versionStatus.trim()
      : null;

  logger.info(
    'CivitaiModelEdit',
    `Saving model #${modelId} (version #${versionId}, status=${resolvedModelStatus}) — description=${finalModelDescription.length} chars, newImages=${addSampleImageIds.length}`
  );

  const modelPayload: Record<string, unknown> = {
    id: modelId,
    name: modelName,
    description: finalModelDescription,
    type: modelType,
    uploadType,
    status: resolvedModelStatus,
    availability,
    tagsOnModels: buildCivitaiTagsOnModels(raw.primaryCategory, normalizeStringList(raw.tags, 20)),
    nsfw,
    sfwOnly,
    poi: Boolean(raw.poi),
    minor: Boolean(raw.minor),
    allowNoCredit: raw.allowNoCredit !== undefined ? Boolean(raw.allowNoCredit) : true,
    allowCommercialUse: normalizeCommercialUse(raw.allowCommercialUse),
    allowDerivatives: raw.allowDerivatives !== undefined ? Boolean(raw.allowDerivatives) : true,
    allowDifferentLicense:
      raw.allowDifferentLicense !== undefined ? Boolean(raw.allowDifferentLicense) : true,
  };
  if (checkpointType) {
    modelPayload.checkpointType = checkpointType;
  }
  await runMutationStep('model.upsert', modelPayload);

  // 2. Update version metadata (preserve untouched settings keys like turbo/generation)
  const versionPayload: Record<string, unknown> = {
    id: versionId,
    modelId,
    name: versionName,
    baseModel,
    description: raw.versionDescription ?? '',
    trainedWords: normalizeStringList(raw.trainedWords, 30),
    usageControl,
    requireAuth,
  };
  if (resolvedVersionStatus) versionPayload.status = resolvedVersionStatus;
  if (baseModelType) versionPayload.baseModelType = baseModelType;
  if (epochs !== null) versionPayload.epochs = epochs;
  if (steps !== null) versionPayload.steps = steps;
  if (clipSkip !== null) versionPayload.clipSkip = clipSkip;

  const mergedSettings: Record<string, unknown> = {
    ...(raw.rawSettings && typeof raw.rawSettings === 'object' ? raw.rawSettings : {}),
  };
  delete mergedSettings.strength;
  delete mergedSettings.minStrength;
  delete mergedSettings.maxStrength;
  if (strengthSettings) {
    Object.assign(mergedSettings, strengthSettings);
  }
  if (Object.keys(mergedSettings).length > 0) {
    versionPayload.settings = mergedSettings;
  }

  if (paidAccessPayload) {
    versionPayload.paidAccess = paidAccessPayload.paidAccess;
    versionPayload.rightsAffirmed = paidAccessPayload.rightsAffirmed;
  }
  if (raw.confirmBaseModelAttestation) versionPayload.baseModelAttested = true;
  await runMutationStep('modelVersion.upsert', versionPayload);

  // 3. Update existing post title/content (only fields explicitly provided) and/or append images
  let postId =
    raw.civitaiPostId && Number.isInteger(Number(raw.civitaiPostId)) && Number(raw.civitaiPostId) > 0
      ? Number(raw.civitaiPostId)
      : null;
  const cleanTitle = typeof raw.samplePostTitle === 'string' ? raw.samplePostTitle.trim() : '';
  const cleanDetail = sanitizePostHtml(raw.samplePostDetail);
  const uploadMode = raw.sampleImageUploadMode === 'original_png' ? 'original_png' : 'jpeg_exif';
  let addedImageCount = 0;

  if (postId && (raw.samplePostTitle !== undefined || raw.samplePostDetail !== undefined)) {
    const postUpdatePayload: Record<string, unknown> = { id: postId };
    if (raw.samplePostTitle !== undefined) {
      postUpdatePayload.title = cleanTitle || null;
    }
    if (raw.samplePostDetail !== undefined) {
      postUpdatePayload.detail = cleanDetail || null;
    }
    await runMutationStep('post.update', postUpdatePayload);
  }

  if (addSampleImageIds.length > 0) {
    const attached = await uploadAndAttachSampleImages({
      apiKey,
      trpc,
      deps,
      addSampleImageIds,
      uploadMode,
      postId,
      versionId,
      modelName,
      cleanTitle,
      cleanDetail,
    });
    postId = attached.postId;
    addedImageCount = attached.addedImageCount;
  } else if (!postId && (cleanTitle || cleanDetail)) {
    warnings.push(
      'Model and version changes were saved, but this version has no sample post yet. Select at least one sample image to create a post.'
    );
  }

  const effectiveLifecycleStatus =
    resolvedVersionStatus === 'Draft' || resolvedVersionStatus === 'Scheduled'
      ? resolvedVersionStatus
      : resolvedModelStatus === 'Published' ||
          resolvedModelStatus === 'Scheduled' ||
          resolvedModelStatus === 'Draft'
        ? resolvedModelStatus
        : null;
  if (effectiveLifecycleStatus) {
    recordCivitaiModelStatusChange({
      civitaiModelId: modelId,
      civitaiVersionId: versionId,
      nextStatus: effectiveLifecycleStatus,
      onlyOnTransitionFromNonPublished: true,
      reason: 'edit-published',
    });
  }

  clearCivitaiUserProfileCache();

  logger.info(
    'CivitaiModelEdit',
    `Saved model #${modelId} (version #${versionId}, addedImages=${addedImageCount})`
  );

  return {
    ok: true,
    civitaiModelId: modelId,
    civitaiVersionId: versionId,
    civitaiPostId: postId,
    addedImageCount,
    modelUrl: `https://civitai.com/models/${modelId}?modelVersionId=${versionId}`,
    postUrl: postId ? `https://civitai.com/posts/${postId}` : null,
    warnings,
  };
}
