import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import { type CivitaiMcpClientDeps } from '../core/civitaiMcpClient.ts';
import { type CivitaiTrpcClientDeps } from '../core/civitaiTrpcClient.ts';
import { fetchCivitaiPostEditUnfiltered } from '../core/civitaiDualDomainPostFetch.ts';
import {
  buildCivitaiImagePreviewUrl,
  inferDomainFromUrl,
} from '../core/civitaiUrlAndDomain.ts';
import {
  maxCivitaiNsfwLevel,
  normalizeCivitaiNsfwLevel,
} from '../../../../shared/civitaiNsfwRating.ts';
import type {
  CivitaiPostEditDetailsResponse,
  CivitaiPostEditImage,
  CivitaiPostEditTag,
  CivitaiPostStatus,
} from '../../../../shared/apiTypes.ts';

export const MAX_POST_IMAGES = 20;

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

export interface LocalDraftMatchRow {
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

export function resolvePostStatus(publishedAt: string | null): CivitaiPostStatus {
  if (!publishedAt) return 'draft';
  const ms = new Date(publishedAt).getTime();
  if (!Number.isFinite(ms)) return 'draft';
  return ms > Date.now() ? 'scheduled' : 'published';
}

export function queryLocalDraftRowsForPost(postId: number): LocalDraftMatchRow[] {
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

export function parseRawPostToEditDetails(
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
export function syncLocalDraftRatingsFromPost(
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

export function resolveApiKey(deps?: CivitaiPostEditDeps): string {
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    throw new CivitaiPostEditValidationError('CIVITAI_API_KEY is not configured.');
  }
  return apiKey;
}

export async function requireUnfilteredPostEdit(
  apiKey: string,
  postId: number,
  deps?: CivitaiPostEditDeps
) {
  const result = await fetchCivitaiPostEditUnfiltered(apiKey, postId, deps);
  if (!result || !result.rawPost?.id) {
    throw new CivitaiPostEditValidationError(`Civitai post #${postId} was not found.`);
  }
  return result;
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
  const { rawPost } = await requireUnfilteredPostEdit(apiKey, numericPostId, deps);

  const parsed = parseRawPostToEditDetails(numericPostId, rawPost, localRows);
  syncLocalDraftRatingsFromPost(parsed, localRows);
  return parsed;
}
