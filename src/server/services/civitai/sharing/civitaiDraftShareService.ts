import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import { resolveImageDiskPath } from '../../scannerService.ts';
import { mapDraftRowToRecord } from '../sync/civitaiDraftStatsMapper.ts';
import { evaluateCivitaiShareEligibility } from './civitaiShareEligibility.ts';
import { prepareCivitaiImagePayload } from './civitaiImagePayload.ts';
import { CivitaiMcpClient } from '../core/civitaiMcpClient.ts';
import {
  CivitaiShareValidationError,
  finalizeDraftPublishState,
  normalizeTagList,
  resolveDraftDomain,
  resolvePublishIntent,
  type CivitaiDraftShareDeps,
} from './civitaiDraftShareHelpers.ts';
import {
  shareCustomSetAsCivitaiDraft,
  shareStackAsCivitaiDraft,
} from './civitaiDraftMultiUpload.ts';
import type {
  CivitaiDraftRecord,
  CivitaiShareDraftRequest,
  CivitaiShareDraftResponse,
  CivitaiShareUploadMode,
} from '../../../../shared/apiTypes.ts';

export { CivitaiShareValidationError, type CivitaiDraftShareDeps };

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
    .get(imageId) as
    | { id: number; content_hash: string; relative_path: string; width: number | null; height: number | null }
    | undefined;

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
