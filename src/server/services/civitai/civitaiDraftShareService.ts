import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { resolveImageDiskPath } from '../scannerService.ts';
import { probeCivitaiWebDomain } from './civitaiHttpAndParse.ts';
import { mapDraftRowToRecord } from './civitaiDraftStatsMapper.ts';
import {
  evaluateCivitaiShareBatch,
  evaluateCivitaiShareEligibility,
} from './civitaiShareEligibility.ts';
import { CIVITAI_MAX_POST_IMAGES } from './civitaiShareStackEligibility.ts';
import { prepareCivitaiImagePayload } from './civitaiImagePayload.ts';
import {
  CivitaiMcpClient,
  CivitaiPayloadTooLargeError,
  type CivitaiMcpClientDeps,
} from './civitaiMcpClient.ts';
import {
  CivitaiPostPublishValidationError,
  publishOrScheduleCivitaiPost,
  validatePostScheduleTimestamp,
  type CivitaiPostPublishDeps,
} from './civitaiPostPublishService.ts';
import type {
  CivitaiDomain,
  CivitaiDraftRecord,
  CivitaiModelVersionCandidate,
  CivitaiPostPublishMode,
  CivitaiShareDraftRequest,
  CivitaiShareDraftResponse,
  CivitaiShareStackItem,
  CivitaiShareUploadMode,
} from '../../../shared/apiTypes.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

export type CivitaiDraftShareDeps = CivitaiMcpClientDeps & CivitaiPostPublishDeps;

export class CivitaiShareValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CivitaiShareValidationError';
  }
}

async function resolveDraftDomain(params: {
  explicitDomain?: CivitaiDomain;
  recommendedDomain: CivitaiDomain;
  candidateModelVersions: CivitaiModelVersionCandidate[];
  modelVersionId: number | null;
  skipNetworkProbe: boolean;
}): Promise<CivitaiDomain> {
  let resolvedDomain: CivitaiDomain =
    params.explicitDomain === 'civitai.red' || params.explicitDomain === 'civitai.com'
      ? params.explicitDomain
      : params.recommendedDomain;

  if (!params.explicitDomain && resolvedDomain === 'civitai.com' && !params.skipNetworkProbe) {
    const candidatesToProbe = params.modelVersionId
      ? params.candidateModelVersions.filter((c) => c.modelVersionId === params.modelVersionId)
      : params.candidateModelVersions;
    for (const cand of candidatesToProbe) {
      if (cand.domain === 'civitai.red') {
        return 'civitai.red';
      }
      if (cand.civitaiId) {
        const probed = await probeCivitaiWebDomain(cand.civitaiId, 'civitai.com');
        if (probed === 'civitai.red') {
          return 'civitai.red';
        }
      }
    }
  }
  return resolvedDomain;
}

function normalizeTagList(rawTags?: string[]): string[] {
  if (!Array.isArray(rawTags)) return [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of rawTags) {
    const trimmed = String(raw).trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      clean.push(trimmed);
    }
  }
  return clean;
}

function resolveSelectedStackItems(
  eligibleItems: CivitaiShareStackItem[],
  requestedIds?: number[]
): CivitaiShareStackItem[] {
  if (!Array.isArray(requestedIds)) {
    return eligibleItems;
  }

  const eligibleIdSet = new Set(eligibleItems.map((i) => i.imageId));
  const wantedIds = new Set<number>();
  for (const rawId of requestedIds) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0) continue;
    if (!eligibleIdSet.has(id)) {
      throw new CivitaiShareValidationError(
        `Stack image #${id} is not eligible to share on Civitai.`
      );
    }
    wantedIds.add(id);
  }

  // Always preserve Poster-first, step-order sequence from server eligibility
  const selected = eligibleItems.filter((item) => wantedIds.has(item.imageId));
  if (selected.length === 0) {
    throw new CivitaiShareValidationError('Select at least 1 eligible stack image to upload.');
  }
  if (selected.length > CIVITAI_MAX_POST_IMAGES) {
    throw new CivitaiShareValidationError(
      `Civitai posts allow up to ${CIVITAI_MAX_POST_IMAGES} images (${selected.length} selected).`
    );
  }
  return selected;
}

function resolvePublishIntent(request: CivitaiShareDraftRequest): {
  publishMode: CivitaiPostPublishMode;
  scheduledAt: string | null;
} {
  const publishMode: CivitaiPostPublishMode =
    request.publishMode === 'publish'
      ? 'publish'
      : request.publishMode === 'schedule'
      ? 'schedule'
      : 'draft';

  if (publishMode === 'schedule') {
    try {
      return {
        publishMode,
        scheduledAt: validatePostScheduleTimestamp(request.scheduledAt),
      };
    } catch (err: unknown) {
      if (err instanceof CivitaiPostPublishValidationError) {
        throw new CivitaiShareValidationError(getErrorMessage(err));
      }
      throw err;
    }
  }

  return { publishMode, scheduledAt: null };
}

/**
 * Transitions a freshly saved draft post to Published or Scheduled when requested.
 * Never throws after upload — if scanning or `post.update` fails, keeps the saved draft intact.
 */
async function finalizeDraftPublishState(params: {
  postId: number;
  domain: CivitaiDomain;
  publishMode: CivitaiPostPublishMode;
  scheduledAt: string | null;
  fallbackDraft: CivitaiDraftRecord;
  deps?: CivitaiDraftShareDeps;
}): Promise<{
  publishMode: CivitaiPostPublishMode;
  draft: CivitaiDraftRecord;
  publishedUrl: string | null;
  scheduledAt: string | null;
  publishFailed?: boolean;
  publishWarning?: string;
}> {
  if (params.publishMode === 'draft') {
    return {
      publishMode: 'draft',
      draft: params.fallbackDraft,
      publishedUrl: null,
      scheduledAt: null,
    };
  }

  try {
    const published = await publishOrScheduleCivitaiPost({
      postId: params.postId,
      action: params.publishMode,
      scheduledAt: params.scheduledAt,
      domain: params.domain,
      deps: params.deps,
    });
    return {
      publishMode: params.publishMode,
      draft: published.draft ?? params.fallbackDraft,
      publishedUrl: published.publishedUrl,
      scheduledAt: published.scheduledAt,
    };
  } catch (err: unknown) {
    return {
      publishMode: 'draft',
      draft: params.fallbackDraft,
      publishedUrl: null,
      scheduledAt: null,
      publishFailed: true,
      publishWarning:
        getErrorMessage(err, 'Your image was saved as a private Civitai draft, but publishing could not be completed automatically.'),
    };
  }
}

/**
 * Validates server-side eligibility, prepares per-image bytes (`original_png` or `jpeg_exif`),
 * creates a private draft (`publish: false`) on Civitai via MCP, logs SQLite rows, and optionally
 * publishes or schedules the post via `post.update`.
 */
export async function shareImageAsCivitaiDraft(
  imageId: number,
  request: CivitaiShareDraftRequest = {},
  deps?: CivitaiDraftShareDeps
): Promise<CivitaiShareDraftResponse> {
  // Validate schedule timestamp before touching Civitai APIs or uploading image bytes
  const publishIntent = resolvePublishIntent(request);
  const shareScope: 'single' | 'stack' | 'custom' =
    request.shareScope === 'custom'
      ? 'custom'
      : request.shareScope === 'stack'
      ? 'stack'
      : 'single';

  if (shareScope === 'custom') {
    return shareCustomSetAsCivitaiDraft(imageId, request, publishIntent, deps);
  }

  const eligibility = await evaluateCivitaiShareEligibility(imageId);

  if (shareScope === 'stack') {
    return shareStackAsCivitaiDraft(eligibility, request, publishIntent, deps);
  }

  if (!eligibility.eligible) {
    throw new CivitaiShareValidationError(
      eligibility.reasons[0] || 'This image is not eligible to share on Civitai.'
    );
  }

  const imageRow = db
    .prepare(
      `SELECT id, content_hash, relative_path, width, height
       FROM images WHERE id = ?`
    )
    .get(imageId) as { id: number; content_hash: string; relative_path: string; width: number | null; height: number | null } | undefined;

  if (!imageRow) {
    throw new CivitaiShareValidationError('Image not found.');
  }

  const diskPath = resolveImageDiskPath(imageRow);
  const uploadMode: CivitaiShareUploadMode =
    request.uploadMode === 'jpeg_exif' ? 'jpeg_exif' : 'original_png';

  const prepared = await prepareCivitaiImagePayload(
    imageId,
    diskPath,
    Number(imageRow.width || eligibility.width || 0),
    Number(imageRow.height || eligibility.height || 0),
    uploadMode
  );

  const client = new CivitaiMcpClient(appConfig.civitaiApiKey, deps);
  await client.initialize();
  await client.verifyAccountReady();

  const uploaded = await client.uploadImage({
    base64Data: prepared.base64Data,
    contentType: prepared.contentType,
  });

  const cleanTags = Array.isArray(request.tags)
    ? normalizeTagList(request.tags)
    : eligibility.prefilledTags;

  const modelVersionId =
    request.modelVersionId === null
      ? null
      : request.modelVersionId !== undefined && Number(request.modelVersionId) > 0
      ? Number(request.modelVersionId)
      : eligibility.recommendedModelVersionId;

  const resolvedDomain = await resolveDraftDomain({
    explicitDomain: request.targetDomain,
    recommendedDomain: eligibility.recommendedDomain,
    candidateModelVersions: eligibility.candidateModelVersions,
    modelVersionId,
    skipNetworkProbe: Boolean(deps?.fetchFn),
  });

  const title = (request.title ?? eligibility.prefilledTitle).trim();
  const detail = (request.detail ?? eligibility.prefilledDescription).trim();

  const created = await client.createDraftPost({
    title,
    detail,
    tags: cleanTags,
    modelVersionId,
    images: [
      {
        uuid: uploaded.uuid,
        width: uploaded.width || prepared.width || 1024,
        height: uploaded.height || prepared.height || 1024,
      },
    ],
  });

  // Link directly to /posts/:id/edit so Civitai opens the Draft Editor (mature rating & Publish controls)
  const draftUrl = `https://${resolvedDomain}/posts/${created.postId}/edit`;
  const insertInfo = db
    .prepare(
      `INSERT INTO image_civitai_drafts
        (image_id, image_content_hash, civitai_post_id, draft_url, title, upload_mode, model_version_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      imageId,
      imageRow.content_hash,
      created.postId,
      draftUrl,
      title,
      uploadMode,
      modelVersionId
    );

  const row = db
    .prepare('SELECT * FROM image_civitai_drafts WHERE id = ?')
    .get(Number(insertInfo.lastInsertRowid)) as any;

  const savedDraft: CivitaiDraftRecord = mapDraftRowToRecord(row);
  const finalized = await finalizeDraftPublishState({
    postId: created.postId,
    domain: resolvedDomain,
    publishMode: publishIntent.publishMode,
    scheduledAt: publishIntent.scheduledAt,
    fallbackDraft: savedDraft,
    deps,
  });

  return {
    ok: true,
    shareScope: 'single',
    postId: created.postId,
    domain: resolvedDomain,
    draftUrl,
    publishedUrl: finalized.publishedUrl,
    scheduledAt: finalized.scheduledAt,
    publishMode: finalized.publishMode,
    publishFailed: finalized.publishFailed,
    publishWarning: finalized.publishWarning,
    uploadMode,
    uploadedCount: 1,
    jpegFallbackCount: uploadMode === 'jpeg_exif' ? 1 : 0,
    processingImageIds: created.processingImageIds,
    draft: finalized.draft,
  };
}

interface MultiUploadCandidateItem {
  imageId: number;
  width: number;
  height: number;
  prefilledTitle: string;
  prefilledDescription: string;
  tags: string[];
  recommendedModelVersionId: number | null;
  recommendedDomain: CivitaiDomain;
  candidateModelVersions: CivitaiModelVersionCandidate[];
}

async function shareCustomSetAsCivitaiDraft(
  anchorImageId: number,
  request: CivitaiShareDraftRequest,
  publishIntent: { publishMode: CivitaiPostPublishMode; scheduledAt: string | null },
  deps?: CivitaiDraftShareDeps
): Promise<CivitaiShareDraftResponse> {
  const rawIds = Array.isArray(request.selectedImageIds)
    ? request.selectedImageIds
    : [anchorImageId];

  const orderedIds: number[] = [];
  const seen = new Set<number>();
  for (const raw of rawIds) {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    orderedIds.push(id);
  }

  if (orderedIds.length === 0) {
    throw new CivitaiShareValidationError('Select at least 1 eligible image to share.');
  }
  if (orderedIds.length > 20) {
    throw new CivitaiShareValidationError('Civitai posts support at most 20 images per upload.');
  }

  const evaluated = await evaluateCivitaiShareBatch(orderedIds);
  const evalById = new Map(evaluated.map((item) => [item.imageId, item]));
  const selectedItems: MultiUploadCandidateItem[] = [];

  for (const id of orderedIds) {
    const item = evalById.get(id);
    if (!item) {
      throw new CivitaiShareValidationError(`Selected image #${id} was not found.`);
    }
    if (!item.eligible) {
      throw new CivitaiShareValidationError(
        `${item.filename} is not eligible to share on Civitai: ${item.reason || 'ineligible'}`
      );
    }
    selectedItems.push(item);
  }

  // First image in the custom set is explicitly the cover & representative metadata source
  return uploadMultiImageCivitaiDraft({
    scope: 'custom',
    selectedItems,
    representative: selectedItems[0],
    request,
    publishIntent,
    deps,
  });
}

async function shareStackAsCivitaiDraft(
  eligibility: Awaited<ReturnType<typeof evaluateCivitaiShareEligibility>>,
  request: CivitaiShareDraftRequest,
  publishIntent: { publishMode: CivitaiPostPublishMode; scheduledAt: string | null },
  deps?: CivitaiDraftShareDeps
): Promise<CivitaiShareDraftResponse> {
  const stack = eligibility.stack;
  if (!stack) {
    throw new CivitaiShareValidationError('This image does not belong to a multi-image stack.');
  }
  if (!stack.eligible) {
    throw new CivitaiShareValidationError(
      stack.disabledReason || 'This stack is not eligible to share on Civitai.'
    );
  }

  const selectedItems = resolveSelectedStackItems(stack.eligibleItems, request.selectedImageIds);
  const representative =
    selectedItems.find((item) => item.isPoster) ||
    [...selectedItems].sort((a, b) => b.stepOrder - a.stepOrder)[0];

  return uploadMultiImageCivitaiDraft({
    scope: 'stack',
    selectedItems,
    representative,
    request,
    publishIntent,
    deps,
  });
}

/**
 * Shared multi-image Civitai upload pipeline used by both Stack and Custom Set shares.
 * Preserves exact upload order, auto-falls back per oversized PNG to JPEG+EXIF, and logs
 * one `image_civitai_drafts` record per uploaded image inside a single SQLite transaction.
 */
async function uploadMultiImageCivitaiDraft(params: {
  scope: 'stack' | 'custom';
  selectedItems: MultiUploadCandidateItem[];
  representative: MultiUploadCandidateItem;
  request: CivitaiShareDraftRequest;
  publishIntent: { publishMode: CivitaiPostPublishMode; scheduledAt: string | null };
  deps?: CivitaiDraftShareDeps;
}): Promise<CivitaiShareDraftResponse> {
  const { scope, selectedItems, representative, request, publishIntent, deps } = params;

  const mergedTags = normalizeTagList(selectedItems.flatMap((i) => i.tags));
  const cleanTags = Array.isArray(request.tags) ? normalizeTagList(request.tags) : mergedTags;

  const selectedCandidates: CivitaiModelVersionCandidate[] = [];
  const seenCandidateIds = new Set<number>();
  const orderedForCandidates = [
    representative,
    ...selectedItems.filter((i) => i.imageId !== representative.imageId),
  ];
  let recommendedDomain: CivitaiDomain = 'civitai.com';
  for (const item of orderedForCandidates) {
    if (item.recommendedDomain === 'civitai.red') {
      recommendedDomain = 'civitai.red';
    }
    for (const cand of item.candidateModelVersions) {
      if (!seenCandidateIds.has(cand.modelVersionId)) {
        seenCandidateIds.add(cand.modelVersionId);
        selectedCandidates.push(cand);
      }
    }
  }

  const modelVersionId =
    request.modelVersionId === null
      ? null
      : request.modelVersionId !== undefined && Number(request.modelVersionId) > 0
      ? Number(request.modelVersionId)
      : representative.recommendedModelVersionId ?? selectedCandidates[0]?.modelVersionId ?? null;

  const resolvedDomain = await resolveDraftDomain({
    explicitDomain: request.targetDomain,
    recommendedDomain,
    candidateModelVersions: selectedCandidates,
    modelVersionId,
    skipNetworkProbe: Boolean(deps?.fetchFn),
  });

  const title = (request.title ?? representative.prefilledTitle).trim();
  const detail = (request.detail ?? representative.prefilledDescription).trim();
  const initialMode: CivitaiShareUploadMode =
    request.uploadMode === 'jpeg_exif' ? 'jpeg_exif' : 'original_png';

  const client = new CivitaiMcpClient(appConfig.civitaiApiKey, deps);
  await client.initialize();
  await client.verifyAccountReady();

  const uploadedEntries: Array<{
    imageId: number;
    contentHash: string;
    uploadMode: CivitaiShareUploadMode;
    uploaded: { uuid: string; width: number; height: number };
  }> = [];
  let jpegFallbackCount = 0;

  for (const item of selectedItems) {
    const imageRow = db
      .prepare('SELECT id, content_hash, relative_path, width, height FROM images WHERE id = ?')
      .get(item.imageId) as
      | { id: number; content_hash: string; relative_path: string; width: number | null; height: number | null }
      | undefined;

    if (!imageRow) {
      throw new CivitaiShareValidationError(`Selected image #${item.imageId} was not found.`);
    }

    const diskPath = resolveImageDiskPath(imageRow);
    const width = Number(imageRow.width || item.width || 0);
    const height = Number(imageRow.height || item.height || 0);

    let usedMode: CivitaiShareUploadMode = initialMode;
    let prepared = await prepareCivitaiImagePayload(item.imageId, diskPath, width, height, initialMode);
    let uploaded: { uuid: string; width?: number; height?: number };

    try {
      uploaded = await client.uploadImage({
        base64Data: prepared.base64Data,
        contentType: prepared.contentType,
      });
    } catch (err) {
      if (err instanceof CivitaiPayloadTooLargeError && initialMode === 'original_png') {
        // Auto-fallback to JPEG+EXIF for only this oversized image without aborting the post
        usedMode = 'jpeg_exif';
        jpegFallbackCount += 1;
        prepared = await prepareCivitaiImagePayload(item.imageId, diskPath, width, height, 'jpeg_exif');
        uploaded = await client.uploadImage({
          base64Data: prepared.base64Data,
          contentType: prepared.contentType,
        });
      } else {
        throw err;
      }
    }

    uploadedEntries.push({
      imageId: item.imageId,
      contentHash: imageRow.content_hash,
      uploadMode: usedMode,
      uploaded: {
        uuid: uploaded.uuid,
        width: uploaded.width || prepared.width || 1024,
        height: uploaded.height || prepared.height || 1024,
      },
    });
  }

  const created = await client.createDraftPost({
    title,
    detail,
    tags: cleanTags,
    modelVersionId,
    images: uploadedEntries.map((e) => e.uploaded),
  });

  const draftUrl = `https://${resolvedDomain}/posts/${created.postId}/edit`;
  const insertStmt = db.prepare(
    `INSERT INTO image_civitai_drafts
      (image_id, image_content_hash, civitai_post_id, draft_url, title, upload_mode, model_version_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );

  let firstRowId = 0;
  const tx = db.transaction(() => {
    for (const entry of uploadedEntries) {
      const info = insertStmt.run(
        entry.imageId,
        entry.contentHash,
        created.postId,
        draftUrl,
        title,
        entry.uploadMode,
        modelVersionId
      );
      if (firstRowId === 0) {
        firstRowId = Number(info.lastInsertRowid);
      }
    }
  });
  tx();

  const row = db
    .prepare('SELECT * FROM image_civitai_drafts WHERE id = ?')
    .get(firstRowId) as any;

  const summaryMode: CivitaiShareUploadMode =
    jpegFallbackCount === uploadedEntries.length ? 'jpeg_exif' : initialMode;

  const savedDraft = mapDraftRowToRecord(row);
  const finalized = await finalizeDraftPublishState({
    postId: created.postId,
    domain: resolvedDomain,
    publishMode: publishIntent.publishMode,
    scheduledAt: publishIntent.scheduledAt,
    fallbackDraft: savedDraft,
    deps,
  });

  return {
    ok: true,
    shareScope: scope,
    postId: created.postId,
    domain: resolvedDomain,
    draftUrl,
    publishedUrl: finalized.publishedUrl,
    scheduledAt: finalized.scheduledAt,
    publishMode: finalized.publishMode,
    publishFailed: finalized.publishFailed,
    publishWarning: finalized.publishWarning,
    uploadMode: summaryMode,
    uploadedCount: uploadedEntries.length,
    jpegFallbackCount,
    processingImageIds: created.processingImageIds,
    draft: finalized.draft,
  };
}
