import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { logger } from '../../logger.ts';
import { resolveImageDiskPath } from '../scannerService.ts';
import { prepareCivitaiImagePayload } from './civitaiImagePayload.ts';
import {
  CivitaiMcpClient,
  CivitaiPayloadTooLargeError,
  type CivitaiMcpClientDeps,
} from './civitaiMcpClient.ts';
import {
  CivitaiTrpcClient,
  CivitaiTrpcError,
  type CivitaiTrpcClientDeps,
} from './civitaiTrpcClient.ts';
import {
  fetchCivitaiModelByIdWithDomainFallback,
  fetchCivitaiPostEditUnfiltered,
} from './civitaiDualDomainPostFetch.ts';
import { clearCivitaiUserProfileCache } from './civitaiUserProfileService.ts';
import { recordCivitaiModelStatusChange } from './civitaiAutoShareService.ts';
import { CIVITAI_COMMERCIAL_USE_OPTIONS } from './civitaiModelDraftsService.ts';
import { buildCivitaiImagePreviewUrl as buildCivitaiImagePreviewUrlBase } from './civitaiUrlAndDomain.ts';
import {
  buildCivitaiPaidAccessPayload,
  buildCivitaiTagsOnModels,
  normalizeCivitaiAvailability,
  normalizeCivitaiBaseModelType,
  normalizeCivitaiCheckpointType,
  normalizeCivitaiModelType,
  normalizeCivitaiUsageControl,
  normalizeStrengthSettings,
  parseEarlyAccessFromVersion,
  parseOptionalEpochs,
  splitCivitaiTagsAndCategory,
} from './civitaiModelOptions.ts';
import {
  prepareArticleHtmlForEditor,
  restorePreservedBlocks,
} from './civitaiArticleHtmlPreservation.ts';
import type {
  CivitaiCommercialUseOption,
  CivitaiEditablePostImage,
  CivitaiEditableVersionDetails,
  CivitaiModelEditDetailsResponse,
  CivitaiModelUpdateRequest,
  CivitaiModelUpdateResponse,
} from '../../../shared/civitaiUploadTypes.ts';

const ALLOWED_COMMERCIAL_SET = new Set<string>(CIVITAI_COMMERCIAL_USE_OPTIONS);
const ALLOWED_MODEL_STATUSES = new Set<string>([
  'Draft',
  'Training',
  'Published',
  'Scheduled',
  'Unpublished',
  'UnpublishedViolation',
  'GatherInterest',
  'Deleted',
]);
const MAX_SAMPLE_IMAGES = 20;

export interface CivitaiModelEditDeps extends CivitaiTrpcClientDeps {
  apiKey?: string;
  mcpDeps?: CivitaiMcpClientDeps;
}

export class CivitaiModelEditValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CivitaiModelEditValidationError';
  }
}

/** Strips dangerous tags/event handlers from user-supplied rich-text HTML before sending to Civitai. */
export function sanitizePostHtml(raw: string | null | undefined): string {
  if (!raw || !raw.trim()) return '';
  return raw
    .replace(/<(script|iframe|object|embed|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|iframe|object|embed)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/href\s*=\s*(["'])\s*javascript:[^"']*\1/gi, 'href="#"')
    .trim();
}

function normalizeStringList(items: unknown, maxItems: number): string[] {
  if (!Array.isArray(items)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}



function normalizeCommercialUse(raw: unknown): CivitaiCommercialUseOption[] {
  if (!Array.isArray(raw)) return ['Image', 'RentCivit'];
  const filtered = raw.filter((v): v is CivitaiCommercialUseOption =>
    ALLOWED_COMMERCIAL_SET.has(String(v))
  );
  return filtered.length > 0 ? filtered : ['None'];
}

function buildCivitaiImagePreviewUrl(rawUrl: string): string {
  return buildCivitaiImagePreviewUrlBase(rawUrl, 320);
}

function lookupLinkedCharacterForModel(
  civitaiModelId: number,
  versionIds: number[]
): CivitaiModelEditDetailsResponse['linkedCharacter'] {
  const idStr = String(civitaiModelId);
  const direct = db
    .prepare(
      `SELECT c.id, c.name, c.portrait_image_id
       FROM models m
       JOIN character_loras cl ON cl.model_id = m.id
       JOIN characters c ON c.id = cl.character_id
       WHERE m.civitai_id = ?
       ORDER BY cl.id ASC
       LIMIT 1`
    )
    .get(idStr) as { id: number; name: string; portrait_image_id: number | null } | undefined;

  if (direct) {
    return {
      id: Number(direct.id),
      name: String(direct.name),
      portraitImageId: direct.portrait_image_id ? Number(direct.portrait_image_id) : null,
    };
  }

  for (const vid of versionIds) {
    const byVer = db
      .prepare(
        `SELECT c.id, c.name, c.portrait_image_id
         FROM models m
         JOIN character_loras cl ON cl.model_id = m.id
         JOIN characters c ON c.id = cl.character_id
         WHERE m.civitai_version_id = ?
         ORDER BY cl.id ASC
         LIMIT 1`
      )
      .get(String(vid)) as { id: number; name: string; portrait_image_id: number | null } | undefined;
    if (byVer) {
      return {
        id: Number(byVer.id),
        name: String(byVer.name),
        portraitImageId: byVer.portrait_image_id ? Number(byVer.portrait_image_id) : null,
      };
    }
  }
  return null;
}

/**
 * Fetches live editable model, version, and attached showcase post data from Civitai
 * for any Draft, Scheduled, or Published model owned by the user.
 */
export async function getCivitaiModelEditDetails(
  civitaiModelId: number,
  requestedVersionId?: number | null,
  deps?: CivitaiModelEditDeps
): Promise<CivitaiModelEditDetailsResponse> {
  if (!Number.isInteger(civitaiModelId) || civitaiModelId <= 0) {
    throw new CivitaiModelEditValidationError('Valid Civitai model ID is required.');
  }
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    throw new CivitaiModelEditValidationError('CIVITAI_API_KEY is not configured.');
  }

  const modelResult = await fetchCivitaiModelByIdWithDomainFallback(apiKey, civitaiModelId, deps);
  if (!modelResult || !modelResult.rawModel?.id) {
    throw new CivitaiModelEditValidationError(`Civitai model #${civitaiModelId} was not found.`);
  }
  const { rawModel, trpc } = modelResult;

  const rawVersions: any[] = Array.isArray(rawModel.modelVersions) ? rawModel.modelVersions : [];
  const versions: CivitaiEditableVersionDetails[] = rawVersions.map((v) => {
    const postFromPosts = Array.isArray(v.posts) && v.posts[0]?.id ? Number(v.posts[0].id) : null;
    const postFromImg =
      Array.isArray(v.images) && v.images[0]?.postId ? Number(v.images[0].postId) : null;
    const rawSettingsObj =
      v.settings && typeof v.settings === 'object' && !Array.isArray(v.settings)
        ? (v.settings as Record<string, unknown>)
        : null;
    const strength =
      rawSettingsObj?.strength !== undefined &&
      rawSettingsObj?.strength !== null &&
      Number.isFinite(Number(rawSettingsObj.strength))
        ? Number(rawSettingsObj.strength)
        : null;
    const minStrength =
      rawSettingsObj?.minStrength !== undefined &&
      rawSettingsObj?.minStrength !== null &&
      Number.isFinite(Number(rawSettingsObj.minStrength))
        ? Number(rawSettingsObj.minStrength)
        : null;
    const maxStrength =
      rawSettingsObj?.maxStrength !== undefined &&
      rawSettingsObj?.maxStrength !== null &&
      Number.isFinite(Number(rawSettingsObj.maxStrength))
        ? Number(rawSettingsObj.maxStrength)
        : null;

    return {
      id: Number(v.id),
      name: String(v.name || 'v1.0'),
      baseModel: String(v.baseModel || 'Krea 2'),
      baseModelType: normalizeCivitaiBaseModelType(v.baseModelType),
      description: typeof v.description === 'string' ? v.description : '',
      trainedWords: Array.isArray(v.trainedWords)
        ? v.trainedWords.map((w: any) => String(w || '').trim()).filter(Boolean)
        : [],
      epochs: parseOptionalEpochs(v.epochs),
      steps: v.steps !== undefined && v.steps !== null && Number.isFinite(Number(v.steps))
        ? Number(v.steps)
        : null,
      clipSkip:
        v.clipSkip !== undefined && v.clipSkip !== null && Number.isFinite(Number(v.clipSkip))
          ? Number(v.clipSkip)
          : null,
      strengthSettings: { strength, minStrength, maxStrength },
      rawSettings: rawSettingsObj,
      usageControl: normalizeCivitaiUsageControl(v.usageControl),
      requireAuth: v.requireAuth !== undefined ? Boolean(v.requireAuth) : true,
      earlyAccess: parseEarlyAccessFromVersion(v.paidAccess),
      status: String(v.status || rawModel.status || 'Draft'),
      publishedAt: v.publishedAt ? String(v.publishedAt) : null,
      postId: postFromPosts || postFromImg || null,
    };
  });

  const selectedVersion =
    (requestedVersionId && versions.find((v) => v.id === requestedVersionId)) ||
    versions[0] ||
    null;

  // Resolve attached post via post.getEdit when a postId is found (fallback to modelVersion.getById)
  let postId = selectedVersion?.postId ?? null;
  if (!postId && selectedVersion) {
    const verDetail = await trpc
      .query<any>('modelVersion.getById', { id: selectedVersion.id, withFiles: false })
      .catch(() => null);
    if (Array.isArray(verDetail?.posts) && verDetail.posts[0]?.id) {
      postId = Number(verDetail.posts[0].id);
      selectedVersion.postId = postId;
    }
  }

  let post: CivitaiModelEditDetailsResponse['post'] = null;
  if (postId) {
    // Query both civitai.red and civitai.com so mature & SFW sample images are all shown while editing
    const fetchedPost = await fetchCivitaiPostEditUnfiltered(apiKey, postId, deps).catch(() => null);
    const rawPost = fetchedPost?.rawPost ?? null;
    if (rawPost && rawPost.id) {
      const images: CivitaiEditablePostImage[] = Array.isArray(rawPost.images)
        ? rawPost.images
            .map((img: any) => ({
              id: Number(img?.id || 0),
              url: buildCivitaiImagePreviewUrl(String(img?.url || '')),
              width: Number.isFinite(Number(img?.width)) ? Number(img.width) : null,
              height: Number.isFinite(Number(img?.height)) ? Number(img.height) : null,
            }))
            .filter((img: CivitaiEditablePostImage) => Boolean(img.url))
        : [];
      post = {
        id: Number(rawPost.id),
        title: typeof rawPost.title === 'string' ? rawPost.title : '',
        detail: typeof rawPost.detail === 'string' ? rawPost.detail : '',
        publishedAt: rawPost.publishedAt ? String(rawPost.publishedAt) : null,
        url: `https://civitai.com/posts/${Number(rawPost.id)}`,
        images,
      };
    }
  }

  const { primaryCategory, tags } = splitCivitaiTagsAndCategory(rawModel.tagsOnModels);

  const preparedDescription = prepareArticleHtmlForEditor(
    typeof rawModel.description === 'string' ? rawModel.description : ''
  );

  const uploadType =
    typeof rawModel.uploadType === 'string' && rawModel.uploadType.trim()
      ? rawModel.uploadType.trim()
      : 'Created';
  const normalizedType = normalizeCivitaiModelType(rawModel.type);

  // Resolve a cover preview from the attached post, falling back to version.images on published models
  const rawSelectedVersion =
    rawVersions.find((v) => Number(v?.id) === selectedVersion?.id) ?? rawVersions[0] ?? null;
  const fallbackVersionImages: string[] = Array.isArray(rawSelectedVersion?.images)
    ? rawSelectedVersion.images
        .map((img: any) => buildCivitaiImagePreviewUrl(String(img?.url || '')))
        .filter(Boolean)
    : [];
  const coverImageUrl = post?.images?.[0]?.url || fallbackVersionImages[0] || null;
  const coverImageCount =
    post?.images && post.images.length > 0 ? post.images.length : fallbackVersionImages.length;

  return {
    civitaiModelId: Number(rawModel.id),
    name: String(rawModel.name || ''),
    type: normalizedType,
    checkpointType:
      normalizedType === 'Checkpoint' ? normalizeCivitaiCheckpointType(rawModel.checkpointType) : null,
    primaryCategory,
    availability: normalizeCivitaiAvailability(rawModel.availability),
    uploadType,
    status: String(rawModel.status || 'Draft'),
    description: preparedDescription.editorHtml,
    descriptionPreservedBlocks: preparedDescription.preservedBlocks,
    tags,
    nsfw: Boolean(rawModel.nsfw),
    sfwOnly: Boolean(rawModel.sfwOnly),
    poi: Boolean(rawModel.poi),
    minor: Boolean(rawModel.minor),
    allowNoCredit: rawModel.allowNoCredit !== undefined ? Boolean(rawModel.allowNoCredit) : true,
    allowCommercialUse: normalizeCommercialUse(rawModel.allowCommercialUse),
    allowDerivatives:
      rawModel.allowDerivatives !== undefined ? Boolean(rawModel.allowDerivatives) : true,
    allowDifferentLicense:
      rawModel.allowDifferentLicense !== undefined
        ? Boolean(rawModel.allowDifferentLicense)
        : true,
    modelUrl: `https://civitai.com/models/${Number(rawModel.id)}`,
    wizardUrl: `https://civitai.com/models/${Number(rawModel.id)}/wizard`,
    versions,
    selectedVersionId: selectedVersion?.id ?? null,
    post,
    coverImageUrl,
    coverImageCount,
    linkedCharacter: lookupLinkedCharacterForModel(
      Number(rawModel.id),
      versions.map((v) => v.id)
    ),
  };
}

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
    raw.steps !== undefined && raw.steps !== null && Number.isFinite(Number(raw.steps)) && Number(raw.steps) > 0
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
  const paidAccessPayload = buildCivitaiPaidAccessPayload(raw.earlyAccess, usageControl, throwValidation);

  const trpc = new CivitaiTrpcClient(apiKey, deps);
  const warnings: string[] = [];

  const runMutationStep = async (procedure: string, payload: Record<string, unknown>) => {
    try {
      await trpc.mutate(procedure, payload);
    } catch (err) {
      const baseMsg = err instanceof Error ? err.message : String(err);
      const taggedMsg = baseMsg.includes(procedure) ? baseMsg : `${procedure}: ${baseMsg}`;
      logger.error('CivitaiModelEdit', `Failed ${procedure} for model #${modelId} (version #${versionId})`, taggedMsg);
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
    const currentModelRes = await fetchCivitaiModelByIdWithDomainFallback(apiKey, modelId, deps).catch(
      () => null
    );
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
    const mcpClient = new CivitaiMcpClient(apiKey, {
      fetchFn: deps?.fetchFn,
      ...deps?.mcpDeps,
    });
    await mcpClient.initialize();
    await mcpClient.verifyAccountReady();

    const imgLookup = db.prepare(
      `SELECT id, filename, relative_path, width, height FROM images WHERE id = ?`
    );
    const uploadedImages: Array<{ uuid: string; width: number; height: number; name: string }> = [];

    for (const imgId of addSampleImageIds) {
      const imgRow = imgLookup.get(imgId) as
        | { id: number; filename: string; relative_path: string; width: number | null; height: number | null }
        | undefined;
      if (!imgRow) {
        throw new CivitaiModelEditValidationError(`Selected gallery image #${imgId} was not found.`);
      }

      const diskPath = resolveImageDiskPath(imgRow);
      let prepared = await prepareCivitaiImagePayload(
        imgRow.id,
        diskPath,
        Number(imgRow.width || 0),
        Number(imgRow.height || 0),
        uploadMode
      );

      let uploaded: { uuid: string; width?: number; height?: number };
      try {
        uploaded = await mcpClient.uploadImage({
          base64Data: prepared.base64Data,
          contentType: prepared.contentType,
        });
      } catch (err) {
        if (err instanceof CivitaiPayloadTooLargeError && uploadMode !== 'jpeg_exif') {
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
        name: imgRow.filename || `image-${imgRow.id}.jpg`,
      });
    }

    if (postId) {
      // Append uploaded images after ALL existing post images across both .red and .com
      const existing = await fetchCivitaiPostEditUnfiltered(apiKey, postId, deps).catch(() => null);
      let nextIndex = Array.isArray(existing?.rawPost?.images)
        ? existing.rawPost.images.length
        : 0;
      for (const img of uploadedImages) {
        await trpc.mutate('post.addImage', {
          postId,
          url: img.uuid,
          name: img.name,
          width: img.width,
          height: img.height,
          index: nextIndex,
          type: 'image',
        });
        nextIndex += 1;
        addedImageCount += 1;
      }
    } else {
      // No post existed for this version yet — create a draft showcase post with the new images
      const created = await mcpClient.createDraftPost({
        title: cleanTitle || modelName,
        detail: cleanDetail || undefined,
        modelVersionId: versionId,
        images: uploadedImages.map(({ uuid, width, height }) => ({ uuid, width, height })),
      });
      postId = created.postId;
      addedImageCount = uploadedImages.length;
    }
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
