import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { logger } from '../../logger.ts';
import { resolveImageDiskPath } from '../scannerService.ts';
import { prepareCivitaiImagePayload } from './civitaiImagePayload.ts';
import { evaluateCivitaiShareBatch } from './civitaiShareEligibility.ts';
import {
  CivitaiMcpClient,
  CivitaiPayloadTooLargeError,
  type CivitaiMcpClientDeps,
} from './civitaiMcpClient.ts';
import { CivitaiTrpcClient, type CivitaiTrpcClientDeps } from './civitaiTrpcClient.ts';
import {
  maxCivitaiNsfwLevel,
  normalizeCivitaiNsfwLevel,
} from '../../../shared/civitaiNsfwRating.ts';
import type {
  CivitaiDomain,
  CivitaiPostEditDetailsResponse,
  CivitaiPostEditImage,
  CivitaiPostEditOrderEntry,
  CivitaiPostEditSaveRequest,
  CivitaiPostEditSaveResponse,
  CivitaiPostEditTag,
  CivitaiPostStatus,
  CivitaiShareUploadMode,
} from '../../../shared/apiTypes.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

const MAX_POST_IMAGES = 20;

export class CivitaiPostEditValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CivitaiPostEditValidationError';
  }
}

export interface CivitaiPostEditDeps extends CivitaiTrpcClientDeps {
  apiKey?: string;
  mcpDeps?: CivitaiMcpClientDeps;
}

interface LocalDraftMatchRow {
  id: number;
  image_id: number;
  image_content_hash: string;
  civitai_image_id: number | null;
  draft_url: string | null;
  published_url: string | null;
  status: string | null;
  scheduled_at: string | null;
  model_version_id: number | null;
  filename: string | null;
}

function buildCivitaiImagePreviewUrl(rawUrl: string): string {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return `https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/${encodeURIComponent(s)}/width=450`;
}

function inferDomainFromUrl(rawUrl?: string | null): CivitaiDomain {
  return rawUrl && rawUrl.toLowerCase().includes('civitai.red') ? 'civitai.red' : 'civitai.com';
}

function resolvePostStatus(publishedAt: string | null): CivitaiPostStatus {
  if (!publishedAt) return 'draft';
  const ms = new Date(publishedAt).getTime();
  if (!Number.isFinite(ms)) return 'draft';
  return ms > Date.now() ? 'scheduled' : 'published';
}

function queryLocalDraftRowsForPost(postId: number): LocalDraftMatchRow[] {
  return db
    .prepare(
      `SELECT d.id, d.image_id, d.image_content_hash, d.civitai_image_id,
              d.draft_url, d.published_url, d.status, d.scheduled_at, d.model_version_id,
              i.filename
       FROM image_civitai_drafts d
       LEFT JOIN images i ON i.id = d.image_id
       WHERE d.civitai_post_id = ?
       ORDER BY d.id ASC`
    )
    .all(postId) as LocalDraftMatchRow[];
}

function parseRawPostToEditDetails(
  postId: number,
  rawPost: any,
  localRows: LocalDraftMatchRow[]
): CivitaiPostEditDetailsResponse {
  const domain = inferDomainFromUrl(localRows[0]?.published_url || localRows[0]?.draft_url);
  const publishedAt = rawPost?.publishedAt ? String(rawPost.publishedAt) : null;
  const status = resolvePostStatus(publishedAt);

  const localByRemoteId = new Map<number, number>();
  const localByFilename = new Map<string, number>();
  for (const row of localRows) {
    if (row.civitai_image_id) localByRemoteId.set(row.civitai_image_id, row.image_id);
    if (row.filename) localByFilename.set(row.filename.toLowerCase(), row.image_id);
  }

  const rawImages: any[] = Array.isArray(rawPost?.images) ? rawPost.images : [];
  const images: CivitaiPostEditImage[] = rawImages
    .map((img, fallbackIdx) => {
      const id = Number(img?.id || 0);
      const name = typeof img?.name === 'string' && img.name.trim() ? img.name.trim() : null;
      const matchedLocalId =
        localByRemoteId.get(id) ??
        (name ? localByFilename.get(name.toLowerCase()) ?? null : null);
      return {
        id,
        url: buildCivitaiImagePreviewUrl(String(img?.url || '')),
        name,
        width: Number.isFinite(Number(img?.width)) ? Number(img.width) : null,
        height: Number.isFinite(Number(img?.height)) ? Number(img.height) : null,
        index: Number.isFinite(Number(img?.index)) ? Number(img.index) : fallbackIdx,
        ingestion: typeof img?.ingestion === 'string' ? img.ingestion : null,
        blockedFor: typeof img?.blockedFor === 'string' ? img.blockedFor : null,
        nsfwLevel: normalizeCivitaiNsfwLevel(img?.nsfwLevel),
        localImageId: matchedLocalId,
      };
    })
    .filter((img) => img.id > 0)
    .sort((a, b) => a.index - b.index);

  const postNsfwLevel =
    normalizeCivitaiNsfwLevel(rawPost?.nsfwLevel) ??
    maxCivitaiNsfwLevel(images.map((img) => img.nsfwLevel));

  const rawTags: any[] = Array.isArray(rawPost?.tags) ? rawPost.tags : [];
  const tags: CivitaiPostEditTag[] = rawTags
    .map((t) => ({
      id: Number(t?.id || 0),
      name: String(t?.name || '').trim(),
    }))
    .filter((t) => t.id > 0 && Boolean(t.name));

  return {
    postId,
    domain,
    status,
    title: typeof rawPost?.title === 'string' ? rawPost.title : '',
    detail: typeof rawPost?.detail === 'string' ? rawPost.detail : '',
    publishedAt,
    modelVersionId: Number.isFinite(Number(rawPost?.modelVersionId))
      ? Number(rawPost.modelVersionId)
      : localRows[0]?.model_version_id ?? null,
    nsfwLevel: postNsfwLevel,
    editUrl: `https://${domain}/posts/${postId}/edit`,
    viewUrl: `https://${domain}/posts/${postId}`,
    tags,
    images,
    maxImages: MAX_POST_IMAGES,
  };
}

/**
 * Persists live Civitai per-image ratings (and remote image IDs when missing) back into
 * `image_civitai_drafts` so the Metadata Inspector CIVITAI POST card displays up-to-date ratings.
 */
function syncLocalDraftRatingsFromPost(
  parsed: CivitaiPostEditDetailsResponse,
  localRows: LocalDraftMatchRow[]
): void {
  if (localRows.length === 0 || parsed.images.length === 0) return;

  const updateStmt = db.prepare(
    `UPDATE image_civitai_drafts
     SET civitai_image_id = COALESCE(?, civitai_image_id),
         civitai_nsfw_level = COALESCE(?, civitai_nsfw_level)
     WHERE id = ?`
  );

  const tx = db.transaction(() => {
    localRows.forEach((row, idx) => {
      const matched =
        (row.civitai_image_id
          ? parsed.images.find((img) => img.id === Number(row.civitai_image_id))
          : undefined) ||
        parsed.images.find((img) => img.localImageId === row.image_id) ||
        (parsed.images.length === localRows.length ? parsed.images[idx] : undefined) ||
        (localRows.length === 1 ? parsed.images[0] : undefined);

      const remoteId = matched?.id ?? null;
      const rating = matched?.nsfwLevel ?? parsed.nsfwLevel ?? null;
      if (remoteId !== null || rating !== null) {
        updateStmt.run(remoteId, rating, row.id);
      }
    });
  });
  tx();
}

function resolveApiKey(deps?: CivitaiPostEditDeps): string {
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    throw new CivitaiPostEditValidationError('CIVITAI_API_KEY is not configured.');
  }
  return apiKey;
}

function mergeRawPostImages(primaryPost: any, secondaryPost: any): any {
  const primaryImgs: any[] = Array.isArray(primaryPost?.images) ? primaryPost.images : [];
  const secondaryImgs: any[] = Array.isArray(secondaryPost?.images) ? secondaryPost.images : [];
  if (secondaryImgs.length === 0) return primaryPost;

  const byId = new Map<number, any>();
  for (const img of primaryImgs) {
    const id = Number(img?.id || 0);
    if (id > 0) byId.set(id, img);
  }
  for (const img of secondaryImgs) {
    const id = Number(img?.id || 0);
    if (id > 0 && !byId.has(id)) {
      byId.set(id, img);
    }
  }
  return { ...primaryPost, images: Array.from(byId.values()) };
}

/**
 * Queries `post.getEdit` via `civitai.red` first so mature (R/X/XXX) frames in mixed carousels
 * are not stripped by `civitai.com`'s SFW domain filter. Falls back to or merges with the
 * alternate domain if the first request fails or returns fewer images than expected locally.
 */
async function fetchPostEditWithDomainFallback(
  apiKey: string,
  postId: number,
  expectedImageCount: number,
  deps?: CivitaiPostEditDeps
): Promise<{ rawPost: any; trpc: CivitaiTrpcClient }> {
  const primaryDomain: CivitaiDomain = deps?.domain ?? 'civitai.red';
  const fallbackDomain: CivitaiDomain =
    primaryDomain === 'civitai.red' ? 'civitai.com' : 'civitai.red';

  const primaryTrpc = new CivitaiTrpcClient(apiKey, { ...deps, domain: primaryDomain });
  const fallbackTrpc = new CivitaiTrpcClient(apiKey, { ...deps, domain: fallbackDomain });

  let primaryPost: any = null;
  let primaryErr: unknown = null;
  try {
    primaryPost = await primaryTrpc.query<any>('post.getEdit', { id: postId });
  } catch (err) {
    primaryErr = err;
  }

  if (!primaryPost || !primaryPost.id) {
    const fallbackPost = await fallbackTrpc
      .query<any>('post.getEdit', { id: postId })
      .catch((err) => {
        if (primaryErr) throw primaryErr;
        throw err;
      });
    if (!fallbackPost || !fallbackPost.id) {
      throw new CivitaiPostEditValidationError(`Civitai post #${postId} was not found.`);
    }
    return { rawPost: fallbackPost, trpc: fallbackTrpc };
  }

  const primaryCount = Array.isArray(primaryPost.images) ? primaryPost.images.length : 0;
  if (expectedImageCount > primaryCount) {
    const secondaryPost = await fallbackTrpc
      .query<any>('post.getEdit', { id: postId })
      .catch(() => null);
    if (secondaryPost && secondaryPost.id) {
      return {
        rawPost: mergeRawPostImages(primaryPost, secondaryPost),
        trpc: primaryTrpc,
      };
    }
  }

  return { rawPost: primaryPost, trpc: primaryTrpc };
}

/**
 * Fetches live editable details (title, description, tags, and ordered images) for an existing Civitai post.
 */
export async function getCivitaiPostEditDetails(
  postId: number,
  deps?: CivitaiPostEditDeps
): Promise<CivitaiPostEditDetailsResponse> {
  const numericPostId = Number(postId);
  if (!Number.isInteger(numericPostId) || numericPostId <= 0) {
    throw new CivitaiPostEditValidationError('A valid Civitai post ID is required.');
  }

  const apiKey = resolveApiKey(deps);
  const localRows = queryLocalDraftRowsForPost(numericPostId);
  const { rawPost } = await fetchPostEditWithDomainFallback(
    apiKey,
    numericPostId,
    localRows.length,
    deps
  );

  const parsed = parseRawPostToEditDetails(numericPostId, rawPost, localRows);
  syncLocalDraftRatingsFromPost(parsed, localRows);
  return parsed;
}

/**
 * Saves edits to an existing Civitai Draft, Scheduled, or Published post:
 * updates title/description, appends new eligible local photos, removes deleted remote photos,
 * reorders all remaining photos, and adds/removes post tags while preserving the scheduled time.
 */
export async function updateCivitaiPostEdit(
  postId: number,
  request: CivitaiPostEditSaveRequest,
  deps?: CivitaiPostEditDeps
): Promise<CivitaiPostEditSaveResponse> {
  const numericPostId = Number(postId);
  if (!Number.isInteger(numericPostId) || numericPostId <= 0) {
    throw new CivitaiPostEditValidationError('A valid Civitai post ID is required.');
  }

  const apiKey = resolveApiKey(deps);
  const localRows = queryLocalDraftRowsForPost(numericPostId);
  const { rawPost, trpc } = await fetchPostEditWithDomainFallback(
    apiKey,
    numericPostId,
    localRows.length,
    deps
  );

  const current = parseRawPostToEditDetails(numericPostId, rawPost, localRows);
  const currentRemoteIdSet = new Set(current.images.map((img) => img.id));
  const currentRemoteById = new Map(current.images.map((img) => [img.id, img]));

  // Normalize & dedupe requested mutations
  const removeRemoteIds = Array.from(
    new Set(
      (request.removeRemoteImageIds || [])
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && currentRemoteIdSet.has(id))
    )
  );
  const removeRemoteSet = new Set(removeRemoteIds);

  const addLocalIds = Array.from(
    new Set(
      (request.addLocalImageIds || [])
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0)
    )
  );

  const keptRemoteCount = current.images.length - removeRemoteIds.length;
  const finalTotalCount = keptRemoteCount + addLocalIds.length;
  if (finalTotalCount < 1) {
    throw new CivitaiPostEditValidationError(
      'A Civitai post must keep at least 1 photo. Add another photo before removing the last one.'
    );
  }
  if (finalTotalCount > MAX_POST_IMAGES) {
    throw new CivitaiPostEditValidationError(
      `Civitai posts support at most ${MAX_POST_IMAGES} images (requested ${finalTotalCount}).`
    );
  }

  // Validate all newly added local images against Couchy's character/metadata eligibility rules
  if (addLocalIds.length > 0) {
    const batch = await evaluateCivitaiShareBatch(addLocalIds);
    const byId = new Map(batch.map((item) => [item.imageId, item]));
    for (const localId of addLocalIds) {
      const checked = byId.get(localId);
      if (!checked) {
        throw new CivitaiPostEditValidationError(`Selected image #${localId} was not found.`);
      }
      if (!checked.eligible) {
        throw new CivitaiPostEditValidationError(
          `${checked.filename} is not eligible to share on Civitai: ${checked.reason || 'ineligible'}`
        );
      }
    }
  }

  const warnings: string[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let reordered = false;
  let tagsAdded = 0;
  let tagsRemoved = 0;
  let jpegFallbackCount = 0;

  // 1. Update title & description (deliberately omit publishedAt so schedule remains untouched)
  const titleChanged = request.title !== undefined && request.title.trim() !== current.title.trim();
  const detailChanged = request.detail !== undefined && request.detail.trim() !== current.detail.trim();
  if (titleChanged || detailChanged) {
    const payload: Record<string, unknown> = { id: numericPostId };
    if (request.title !== undefined) payload.title = request.title.trim() || null;
    if (request.detail !== undefined) payload.detail = request.detail.trim() || null;
    await trpc.mutate('post.update', payload);
  }

  // 2. Upload & append new local images BEFORE removing remote ones so post is never empty
  const localToRemoteId = new Map<number, number>();
  const addedDraftRecords: Array<{
    imageId: number;
    contentHash: string;
    remoteImageId: number | null;
    uploadMode: CivitaiShareUploadMode;
  }> = [];

  if (addLocalIds.length > 0) {
    const mcpClient = new CivitaiMcpClient(apiKey, {
      fetchFn: deps?.fetchFn,
      ...deps?.mcpDeps,
    });
    await mcpClient.initialize();
    await mcpClient.verifyAccountReady();

    const imgLookup = db.prepare(
      `SELECT id, filename, content_hash, relative_path, width, height, COALESCE(is_uploaded_reference, 0) AS is_uploaded_reference
       FROM images WHERE id = ?`
    );

    let nextIndex =
      current.images.length > 0
        ? Math.max(...current.images.map((i) => i.index)) + 1
        : 0;

    for (const localId of addLocalIds) {
      const imgRow = imgLookup.get(localId) as
        | {
            id: number;
            filename: string;
            content_hash: string;
            relative_path: string;
            width: number | null;
            height: number | null;
            is_uploaded_reference: number;
          }
        | undefined;
      if (!imgRow) {
        throw new CivitaiPostEditValidationError(`Selected image #${localId} was not found.`);
      }

      const diskPath = resolveImageDiskPath(imgRow);
      let usedMode: CivitaiShareUploadMode = 'original_png';
      let prepared = await prepareCivitaiImagePayload(
        imgRow.id,
        diskPath,
        Number(imgRow.width || 0),
        Number(imgRow.height || 0),
        'original_png'
      );

      let uploaded: { uuid: string; width?: number; height?: number };
      try {
        uploaded = await mcpClient.uploadImage({
          base64Data: prepared.base64Data,
          contentType: prepared.contentType,
        });
      } catch (err) {
        if (err instanceof CivitaiPayloadTooLargeError) {
          usedMode = 'jpeg_exif';
          jpegFallbackCount += 1;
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

      const addResult = await trpc.mutate<any>('post.addImage', {
        postId: numericPostId,
        url: uploaded.uuid,
        name: imgRow.filename || `image-${imgRow.id}.png`,
        width: uploaded.width || prepared.width || 1024,
        height: uploaded.height || prepared.height || 1024,
        index: nextIndex,
        type: 'image',
      });
      nextIndex += 1;
      addedCount += 1;

      const remoteImageId = Number(addResult?.id || 0) || null;
      if (remoteImageId) {
        localToRemoteId.set(localId, remoteImageId);
      }
      addedDraftRecords.push({
        imageId: imgRow.id,
        contentHash: imgRow.content_hash,
        remoteImageId,
        uploadMode: usedMode,
      });
    }

    // Record newly attached local images in SQLite so Gallery & Inspector badges stay accurate
    const effectiveTitle = (request.title ?? current.title).trim();
    const publishedUrl = current.status === 'published' ? current.viewUrl : null;
    const scheduledAt = current.status === 'scheduled' ? current.publishedAt : null;

    const insertStmt = db.prepare(
      `INSERT INTO image_civitai_drafts
        (image_id, image_content_hash, civitai_post_id, civitai_image_id, draft_url, published_url, title, upload_mode, model_version_id, status, scheduled_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const existsStmt = db.prepare(
      `SELECT id FROM image_civitai_drafts WHERE civitai_post_id = ? AND image_id = ? LIMIT 1`
    );

    const insertTx = db.transaction(() => {
      for (const rec of addedDraftRecords) {
        if (existsStmt.get(numericPostId, rec.imageId)) continue;
        insertStmt.run(
          rec.imageId,
          rec.contentHash,
          numericPostId,
          rec.remoteImageId,
          current.editUrl,
          publishedUrl,
          effectiveTitle,
          rec.uploadMode,
          current.modelVersionId,
          current.status,
          scheduledAt
        );
      }
    });
    insertTx();
  }

  // 3. Remove deleted remote images via image.delete and prune their local post-link rows
  for (const remoteImgId of removeRemoteIds) {
    await trpc.mutate('image.delete', { id: remoteImgId });
    removedCount += 1;

    const delByRemote = db
      .prepare(
        `DELETE FROM image_civitai_drafts WHERE civitai_post_id = ? AND civitai_image_id = ?`
      )
      .run(numericPostId, remoteImgId);

    if (delByRemote.changes === 0) {
      const matchedLocalId = currentRemoteById.get(remoteImgId)?.localImageId ?? null;
      if (matchedLocalId) {
        db.prepare(
          `DELETE FROM image_civitai_drafts WHERE civitai_post_id = ? AND image_id = ?`
        ).run(numericPostId, matchedLocalId);
      }
    }
  }

  // 4. Reorder images if caller supplied an explicit reading order that differs from default append order
  if (Array.isArray(request.finalImageOrder) && request.finalImageOrder.length > 0) {
    const resolvedOrder: number[] = [];
    const seen = new Set<number>();

    for (const entry of request.finalImageOrder as CivitaiPostEditOrderEntry[]) {
      const resolvedId =
        entry.kind === 'remote'
          ? !removeRemoteSet.has(entry.remoteImageId) && currentRemoteIdSet.has(entry.remoteImageId)
            ? entry.remoteImageId
            : null
          : localToRemoteId.get(entry.localImageId) ?? null;

      if (resolvedId && !seen.has(resolvedId)) {
        seen.add(resolvedId);
        resolvedOrder.push(resolvedId);
      }
    }

    // Append any remaining remote/newly-added IDs not listed so nothing is dropped
    for (const img of current.images) {
      if (!removeRemoteSet.has(img.id) && !seen.has(img.id)) {
        seen.add(img.id);
        resolvedOrder.push(img.id);
      }
    }
    for (const [, remoteId] of localToRemoteId.entries()) {
      if (!seen.has(remoteId)) {
        seen.add(remoteId);
        resolvedOrder.push(remoteId);
      }
    }

    const defaultOrder = [
      ...current.images.filter((i) => !removeRemoteSet.has(i.id)).map((i) => i.id),
      ...Array.from(localToRemoteId.values()),
    ];
    const orderChanged =
      resolvedOrder.length === defaultOrder.length &&
      resolvedOrder.some((id, idx) => id !== defaultOrder[idx]);

    if (orderChanged && resolvedOrder.length > 1) {
      await trpc.mutate('post.reorderImages', {
        id: numericPostId,
        imageIds: resolvedOrder,
      });
      reordered = true;
    }
  }

  // 5. Remove & add post tags (non-fatal warnings if a single tag is rejected by Civitai)
  const existingTagIdSet = new Set(current.tags.map((t) => t.id));
  const removeTagIds = Array.from(
    new Set(
      (request.removeTagIds || [])
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && existingTagIdSet.has(id))
    )
  );
  for (const tagId of removeTagIds) {
    try {
      await trpc.mutate('post.removeTag', { id: numericPostId, tagId });
      tagsRemoved += 1;
    } catch (err: unknown) {
      warnings.push(`Could not remove tag #${tagId}: ${getErrorMessage(err, 'Civitai error')}`);
    }
  }

  const remainingTagNames = new Set(
    current.tags
      .filter((t) => !removeTagIds.includes(t.id))
      .map((t) => t.name.toLowerCase())
  );
  const addTagNames = Array.from(
    new Set(
      (request.addTags || [])
        .map((name) => String(name || '').trim().toLowerCase())
        .filter((name) => Boolean(name) && !remainingTagNames.has(name))
    )
  );
  for (const tagName of addTagNames) {
    try {
      await trpc.mutate('post.addTag', { id: numericPostId, name: tagName });
      tagsAdded += 1;
    } catch (err: unknown) {
      warnings.push(`Could not add tag "${tagName}": ${getErrorMessage(err, 'Civitai error')}`);
    }
  }

  // 6. Keep local SQLite post title synced across all linked rows
  if (titleChanged) {
    db.prepare(`UPDATE image_civitai_drafts SET title = ? WHERE civitai_post_id = ?`).run(
      (request.title || '').trim(),
      numericPostId
    );
  }

  logger.info(
    'CivitaiPostEdit',
    `Updated post #${numericPostId} (+${addedCount}/-${removedCount} imgs, reordered=${reordered}, +${tagsAdded}/-${tagsRemoved} tags)`
  );

  // Reload live post details so the UI immediately reflects Civitai's persisted state
  const refreshedLocal = queryLocalDraftRowsForPost(numericPostId);
  const refreshed = await fetchPostEditWithDomainFallback(
    apiKey,
    numericPostId,
    refreshedLocal.length,
    { ...deps, domain: trpc.getDomain() }
  ).catch(() => null);
  const refreshedPost =
    refreshed?.rawPost && refreshed.rawPost.id
      ? parseRawPostToEditDetails(numericPostId, refreshed.rawPost, refreshedLocal)
      : current;
  if (refreshed?.rawPost && refreshed.rawPost.id) {
    syncLocalDraftRatingsFromPost(refreshedPost, refreshedLocal);
  }

  return {
    ok: true,
    post: refreshedPost,
    addedCount,
    removedCount,
    reordered,
    tagsAdded,
    tagsRemoved,
    jpegFallbackCount,
    warnings,
  };
}
