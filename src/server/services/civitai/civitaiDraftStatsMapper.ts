import type { CivitaiDomain } from './civitaiHttpAndParse.ts';
import {
  maxCivitaiNsfwLevel,
  normalizeCivitaiNsfwLevel,
} from '../../../shared/civitaiNsfwRating.ts';
import type {
  CivitaiCommentRecord,
  CivitaiDraftRecord,
  CivitaiPostImageStats,
  CivitaiReactionBreakdown,
  CivitaiShareSummary,
} from '../../../shared/apiTypes.ts';

/** Raw SQLite row shape for `image_civitai_drafts`. */
export interface ImageCivitaiDraftRow {
  id: number;
  image_id?: number | null;
  image_content_hash?: string | null;
  civitai_post_id: number;
  draft_url?: string | null;
  title?: string | null;
  upload_mode?: string | null;
  model_version_id?: number | null;
  status?: string | null;
  scheduled_at?: string | null;
  civitai_image_id?: number | null;
  published_url?: string | null;
  civitai_nsfw_level?: number | null;
  reaction_count?: number | null;
  heart_count?: number | null;
  like_count?: number | null;
  laugh_count?: number | null;
  cry_count?: number | null;
  comment_count?: number | null;
  seen_reaction_count?: number | null;
  seen_comment_count?: number | null;
  stats_synced_at?: string | null;
  comments_synced_at?: string | null;
  post_images_json?: string | null;
  comments_json?: string | null;
  created_at?: string | null;
}

/** Parses a SQLite UTC timestamp (`YYYY-MM-DD HH:MM:SS` or ISO) into epoch milliseconds. */
export function parseSqliteUtcMs(raw: string | null | undefined): number {
  if (!raw || !String(raw).trim()) return 0;
  const s = String(raw).trim();
  const normalized = s.includes('T') ? (s.endsWith('Z') ? s : `${s}Z`) : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

/** Infers whether a Civitai draft/published URL belongs to `civitai.red` or `civitai.com`. */
export function inferDomainFromDraftUrl(url: string | null | undefined): CivitaiDomain {
  return String(url || '').toLowerCase().includes('civitai.red') ? 'civitai.red' : 'civitai.com';
}

/** Safely parses a JSON-encoded array column, returning `[]` on empty or malformed data. */
export function safeParseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

/** Returns true when a published draft row has total reactions but lacks per-emoji breakdown counts. */
export function needsReactionBreakdownBackfill(row: ImageCivitaiDraftRow): boolean {
  return (
    row.status === 'published' &&
    Number(row.reaction_count || 0) > 0 &&
    Number(row.heart_count || 0) +
      Number(row.like_count || 0) +
      Number(row.laugh_count || 0) +
      Number(row.cry_count || 0) ===
      0
  );
}

/**
 * Maps a raw `image_civitai_drafts` SQLite row into a typed `CivitaiDraftRecord`.
 */
export function mapDraftRowToRecord(row: ImageCivitaiDraftRow): CivitaiDraftRecord {
  const status =
    row.status === 'published'
      ? 'published'
      : row.status === 'scheduled'
      ? 'scheduled'
      : 'draft';
  const heartCount = Math.max(0, Number(row.heart_count || 0));
  const likeCount = Math.max(0, Number(row.like_count || 0));
  const laughCount = Math.max(0, Number(row.laugh_count || 0));
  const cryCount = Math.max(0, Number(row.cry_count || 0));
  const reactionBreakdown: CivitaiReactionBreakdown = {
    heartCount,
    likeCount,
    laughCount,
    cryCount,
  };
  const reactionCount = Math.max(0, Number(row.reaction_count || 0));
  const commentCount = Math.max(0, Number(row.comment_count || 0));
  const seenReactionCount = Math.max(0, Number(row.seen_reaction_count || 0));
  const seenCommentCount = Math.max(0, Number(row.seen_comment_count || 0));
  const hasUnseenActivity =
    status === 'published' &&
    (reactionCount > seenReactionCount || commentCount > seenCommentCount);

  return {
    id: Number(row.id),
    civitaiPostId: Number(row.civitai_post_id),
    draftUrl: String(row.draft_url || ''),
    title: String(row.title || ''),
    uploadMode: row.upload_mode === 'jpeg_exif' ? 'jpeg_exif' : 'original_png',
    modelVersionId: row.model_version_id ?? null,
    status,
    scheduledAt: row.scheduled_at ? String(row.scheduled_at) : null,
    civitaiImageId: row.civitai_image_id ? Number(row.civitai_image_id) : null,
    publishedUrl: row.published_url ? String(row.published_url) : null,
    nsfwLevel: normalizeCivitaiNsfwLevel(row.civitai_nsfw_level),
    reactionCount,
    reactionBreakdown,
    commentCount,
    seenReactionCount,
    seenCommentCount,
    hasUnseenActivity,
    statsSyncedAt: row.stats_synced_at ? String(row.stats_synced_at) : null,
    commentsSyncedAt: row.comments_synced_at ? String(row.comments_synced_at) : null,
    postImages: safeParseJsonArray<CivitaiPostImageStats>(row.post_images_json),
    comments: safeParseJsonArray<CivitaiCommentRecord>(row.comments_json),
    createdAt: String(row.created_at || ''),
  };
}

/**
 * Aggregates one or more `image_civitai_drafts` rows for an image into a compact gallery/inspector summary.
 */
export function summarizeCivitaiDraftRows(rows: ImageCivitaiDraftRow[]): CivitaiShareSummary | null {
  if (!rows || rows.length === 0) return null;

  const sorted = [...rows].sort((a, b) => Number(b.id) - Number(a.id));
  const publishedRows = sorted.filter((r) => r.status === 'published');
  const scheduledRows = sorted.filter((r) => r.status === 'scheduled');
  const status =
    publishedRows.length > 0
      ? 'published'
      : scheduledRows.length > 0
      ? 'scheduled'
      : 'draft';

  // Deduplicate by civitai_post_id so re-logged rows for the same post do not double-count stats
  const seenPostIds = new Set<number>();
  let reactionCount = 0;
  let commentCount = 0;
  let heartCount = 0;
  let likeCount = 0;
  let laughCount = 0;
  let cryCount = 0;
  let hasUnseenActivity = false;

  for (const r of publishedRows) {
    const pid = Number(r.civitai_post_id);
    const rCnt = Math.max(0, Number(r.reaction_count || 0));
    const cCnt = Math.max(0, Number(r.comment_count || 0));
    const seenR = Math.max(0, Number(r.seen_reaction_count || 0));
    const seenC = Math.max(0, Number(r.seen_comment_count || 0));
    if (rCnt > seenR || cCnt > seenC) {
      hasUnseenActivity = true;
    }
    if (!seenPostIds.has(pid)) {
      seenPostIds.add(pid);
      reactionCount += rCnt;
      commentCount += cCnt;
      heartCount += Math.max(0, Number(r.heart_count || 0));
      likeCount += Math.max(0, Number(r.like_count || 0));
      laughCount += Math.max(0, Number(r.laugh_count || 0));
      cryCount += Math.max(0, Number(r.cry_count || 0));
    }
  }

  const primaryRow = publishedRows[0] || scheduledRows[0] || sorted[0];
  const primaryUrl = String(primaryRow.published_url || primaryRow.draft_url || '');
  const scheduledAt =
    status === 'scheduled' && primaryRow.scheduled_at ? String(primaryRow.scheduled_at) : null;
  const nsfwLevel =
    normalizeCivitaiNsfwLevel(primaryRow.civitai_nsfw_level) ??
    maxCivitaiNsfwLevel(sorted.map((r) => r.civitai_nsfw_level));

  return {
    status,
    scheduledAt,
    totalDrafts: sorted.length,
    publishedCount: publishedRows.length,
    reactionCount,
    reactionBreakdown: { heartCount, likeCount, laughCount, cryCount },
    commentCount,
    hasActivity: status === 'published' && (reactionCount > 0 || commentCount > 0),
    hasUnseenActivity,
    primaryUrl,
    nsfwLevel,
  };
}

/**
 * Extracts total reactions, detailed reaction breakdown, per-image stats, and comment count
 * from Civitai `/api/v1/images?postId=...` items.
 */
export function extractCivitaiPostStats(
  items: any[],
  domain: CivitaiDomain,
  postId: number
): {
  civitaiImageId: number | null;
  publishedUrl: string;
  nsfwLevel: number | null;
  reactionCount: number;
  reactionBreakdown: CivitaiReactionBreakdown;
  commentCount: number;
  postImages: CivitaiPostImageStats[];
} {
  const sortedItems = [...items].sort((a, b) => {
    const idxA = typeof a?.index === 'number' ? a.index : null;
    const idxB = typeof b?.index === 'number' ? b.index : null;
    if (idxA !== null && idxB !== null && idxA !== idxB) return idxA - idxB;
    return Number(a?.id || 0) - Number(b?.id || 0);
  });

  let heartCount = 0;
  let likeCount = 0;
  let laughCount = 0;
  let cryCount = 0;
  let commentCount = 0;
  const postImages: CivitaiPostImageStats[] = [];

  sortedItems.forEach((item, idx) => {
    const stats = item?.stats || {};
    const itemHeart = Math.max(0, Number(stats.heartCount || 0));
    const itemLike = Math.max(0, Number(stats.likeCount || 0));
    const itemLaugh = Math.max(0, Number(stats.laughCount || 0));
    const itemCry = Math.max(0, Number(stats.cryCount || 0));
    const itemComment = Math.max(0, Number(stats.commentCount || 0));
    const itemNsfwLevel = normalizeCivitaiNsfwLevel(item?.nsfwLevel ?? item?.nsfw);

    heartCount += itemHeart;
    likeCount += itemLike;
    laughCount += itemLaugh;
    cryCount += itemCry;
    commentCount += itemComment;

    const itemId = Number(item?.id || 0);
    if (Number.isInteger(itemId) && itemId > 0) {
      postImages.push({
        civitaiImageId: itemId,
        index: typeof item?.index === 'number' ? item.index : idx,
        localImageId: null,
        url: `https://${domain}/images/${itemId}`,
        heartCount: itemHeart,
        likeCount: itemLike,
        laughCount: itemLaugh,
        cryCount: itemCry,
        commentCount: itemComment,
        nsfwLevel: itemNsfwLevel,
      });
    }
  });

  const firstId = postImages[0]?.civitaiImageId ?? null;
  const reactionCount = heartCount + likeCount + laughCount + cryCount;
  const publishedUrl = firstId
    ? `https://${domain}/images/${firstId}`
    : `https://${domain}/posts/${postId}`;
  const nsfwLevel = maxCivitaiNsfwLevel(postImages.map((pi) => pi.nsfwLevel));

  return {
    civitaiImageId: firstId,
    publishedUrl,
    nsfwLevel,
    reactionCount,
    reactionBreakdown: { heartCount, likeCount, laughCount, cryCount },
    commentCount,
    postImages,
  };
}
