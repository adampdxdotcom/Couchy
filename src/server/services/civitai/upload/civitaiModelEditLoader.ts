import { appConfig } from '../../../config.ts';
import {
  fetchCivitaiModelByIdWithDomainFallback,
  fetchCivitaiPostEditUnfiltered,
} from '../core/civitaiDualDomainPostFetch.ts';
import {
  normalizeCivitaiAvailability,
  normalizeCivitaiBaseModelType,
  normalizeCivitaiCheckpointType,
  normalizeCivitaiModelType,
  normalizeCivitaiUsageControl,
  parseEarlyAccessFromVersion,
  parseOptionalEpochs,
  splitCivitaiTagsAndCategory,
} from '../models/civitaiModelOptions.ts';
import { prepareArticleHtmlForEditor } from '../articles/civitaiArticleHtmlPreservation.ts';
import {
  buildCivitaiImagePreviewUrl,
  CivitaiModelEditValidationError,
  lookupLinkedCharacterForModel,
  normalizeCommercialUse,
  type CivitaiModelEditDeps,
} from './civitaiModelEditHelpers.ts';
import type {
  CivitaiEditablePostImage,
  CivitaiEditableVersionDetails,
  CivitaiModelEditDetailsResponse,
} from '../../../../shared/civitaiUploadTypes.ts';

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
      steps:
        v.steps !== undefined && v.steps !== null && Number.isFinite(Number(v.steps))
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
