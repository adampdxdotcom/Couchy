import { db } from '../../../db.ts';
import { logger } from '../../../logger.ts';
import { evaluateCivitaiShareBatch } from './civitaiShareEligibility.ts';
import { fetchCivitaiPostEditUnfiltered } from '../core/civitaiDualDomainPostFetch.ts';
import {
  CivitaiPostEditValidationError,
  MAX_POST_IMAGES,
  getCivitaiPostEditDetails,
  parseRawPostToEditDetails,
  queryLocalDraftRowsForPost,
  requireUnfilteredPostEdit,
  resolveApiKey,
  syncLocalDraftRatingsFromPost,
  type CivitaiPostEditDeps,
} from './civitaiPostEditParser.ts';
import { uploadAndAttachPostEditImages } from './civitaiPostEditImages.ts';
import type {
  CivitaiPostEditOrderEntry,
  CivitaiPostEditSaveRequest,
  CivitaiPostEditSaveResponse,
} from '../../../../shared/apiTypes.ts';
import { getErrorMessage } from '../../../../shared/errorUtils.ts';

export {
  CivitaiPostEditValidationError,
  getCivitaiPostEditDetails,
  type CivitaiPostEditDeps,
};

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
  const { rawPost, trpc } = await requireUnfilteredPostEdit(apiKey, numericPostId, deps);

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
  let removedCount = 0;
  let reordered = false;
  let tagsAdded = 0;
  let tagsRemoved = 0;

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
  const { localToRemoteId, addedCount, jpegFallbackCount } = await uploadAndAttachPostEditImages({
    postId: numericPostId,
    apiKey,
    trpc,
    current,
    addLocalIds,
    requestedTitle: request.title,
    deps,
  });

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
  const refreshed = await fetchCivitaiPostEditUnfiltered(apiKey, numericPostId, {
    ...deps,
    domain: trpc.getDomain(),
  }).catch(() => null);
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
