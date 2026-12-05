import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { logger } from '../../logger.ts';
import { notifyWorkspaceDataChanged } from '../comfyuiLiveMonitor.ts';
import { getCivitaiHeaders, type CivitaiDomain } from './civitaiHttpAndParse.ts';
import {
  createLazyMcpListCommentsFn,
  fetchPostCommentsViaMcp,
  type ListCommentsFn,
} from './civitaiCommentsService.ts';
import {
  autoMatchOwnCivitaiUploads,
  syncLinkedModelsCivitaiStats,
} from './civitaiCreatorModelsService.ts';
import { getCivitaiUploadedModelsPerformance } from './civitaiModelPerformanceService.ts';
import { syncDailyCivitaiProfileIfDue } from './civitaiUserProfileService.ts';
import {
  clearAccountCivitaiPostsState,
  listUnseenAccountCivitaiPosts,
  markAccountCivitaiPostSeen,
  markAllAccountCivitaiPostsSeen,
  syncAccountCivitaiPosts,
} from './civitaiAccountPostsService.ts';
import type {
  CivitaiCommentRecord,
  CivitaiDraftRecord,
  CivitaiPostImageStats,
  CivitaiReactionBreakdown,
  CivitaiShareSummary,
  CivitaiUnseenActivityItem,
} from '../../../shared/apiTypes.ts';

export const CIVITAI_STATS_REFRESH_INTERVAL_MS = 60 * 1000;
const DEFAULT_BACKGROUND_INTERVAL_MS = CIVITAI_STATS_REFRESH_INTERVAL_MS;
// Keep per-post cooldown below the 60s timer so 1-2s HTTP latency never skips alternating ticks
export const DEFAULT_POST_STATS_MIN_INTERVAL_MS = 45 * 1000;
const DEFAULT_INSPECTOR_MIN_INTERVAL_MS = 45 * 1000;
const POST_COMMENTS_RECHECK_INTERVAL_MS = 5 * 60 * 1000;
const RECENT_DRAFTS_FOR_COMMENT_RECHECK = 8;
const HEAVY_MODEL_SWEEP_INTERVAL_MS = 10 * 60 * 1000;
const COMMENT_FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8000;

let activitySyncTimer: ReturnType<typeof setInterval> | null = null;
let activityStartupTimer: ReturnType<typeof setTimeout> | null = null;
let isSyncRunning = false;
let lastHeavyModelSweepAt = 0;
const commentFailureUntilByPost = new Map<number, number>();

export interface CivitaiActivitySyncDeps {
  fetchFn?: typeof fetch;
  listCommentsFn?: ListCommentsFn;
  whoAmIFn?: () => Promise<{ username: string | null }>;
}

function parseSqliteUtcMs(raw: string | null | undefined): number {
  if (!raw || !String(raw).trim()) return 0;
  const s = String(raw).trim();
  const normalized = s.includes('T') ? (s.endsWith('Z') ? s : `${s}Z`) : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

function inferDomainFromDraftUrl(url: string | null | undefined): CivitaiDomain {
  return String(url || '').toLowerCase().includes('civitai.red') ? 'civitai.red' : 'civitai.com';
}

function safeParseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

/**
 * Maps a raw `image_civitai_drafts` SQLite row into a typed `CivitaiDraftRecord`.
 */
export function mapDraftRowToRecord(row: any): CivitaiDraftRecord {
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
export function summarizeCivitaiDraftRows(rows: any[]): CivitaiShareSummary | null {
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
  };
}

/**
 * Returns a compact list of unseen Civitai activity across both locally shared images
 * (`image_civitai_drafts`) and account-wide Civitai posts (`civitai_account_posts`).
 */
export function listUnseenCivitaiActivity(): CivitaiUnseenActivityItem[] {
  const rows = db
    .prepare(
      `
      SELECT
        i.id AS resolved_image_id,
        d.*
      FROM image_civitai_drafts d
      JOIN images i
        ON (d.image_id = i.id OR (d.image_content_hash != '' AND d.image_content_hash = i.content_hash))
      LEFT JOIN ratings r ON r.content_hash = i.content_hash
      WHERE i.is_missing = 0
        AND COALESCE(i.is_uploaded_reference, 0) = 0
        AND COALESCE(r.is_rejected, 0) = 0
        AND COALESCE(r.is_archived, 0) = 0
        AND d.status = 'published'
        AND (
          COALESCE(d.reaction_count, 0) > COALESCE(d.seen_reaction_count, 0)
          OR COALESCE(d.comment_count, 0) > COALESCE(d.seen_comment_count, 0)
        )
      ORDER BY d.id DESC
    `
    )
    .all() as any[];

  const rowsByImageId = new Map<number, any[]>();
  for (const row of rows) {
    const imgId = Number(row.resolved_image_id);
    const list = rowsByImageId.get(imgId);
    if (list) list.push(row);
    else rowsByImageId.set(imgId, [row]);
  }

  const out: CivitaiUnseenActivityItem[] = [];

  for (const [imageId, imgRows] of rowsByImageId.entries()) {
    const summary = summarizeCivitaiDraftRows(imgRows);
    if (summary && summary.hasUnseenActivity) {
      const primary = imgRows[0];
      out.push({
        imageId,
        civitaiPostId: primary?.civitai_post_id ? Number(primary.civitai_post_id) : undefined,
        publishedUrl: summary.primaryUrl || null,
        source: 'local_share',
        reactionCount: summary.reactionCount,
        commentCount: summary.commentCount,
        hasUnseenActivity: true,
      });
    }
  }

  // Exclude posts already owned by published local Image Inspector drafts to avoid double alerts
  const publishedDraftPostIds = new Set<number>(
    (
      db
        .prepare(`SELECT DISTINCT civitai_post_id FROM image_civitai_drafts WHERE status = 'published'`)
        .all() as Array<{ civitai_post_id: number }>
    ).map((r) => Number(r.civitai_post_id))
  );

  const accountUnseen = listUnseenAccountCivitaiPosts(publishedDraftPostIds);
  for (const post of accountUnseen) {
    out.push({
      imageId: null,
      civitaiPostId: post.civitaiPostId,
      publishedUrl: post.publishedUrl,
      thumbnailUrl: post.thumbnailUrl,
      source: 'account_post',
      reactionCount: post.reactionCount,
      commentCount: post.commentCount,
      newReactionCount: post.newReactionCount,
      newCommentCount: post.newCommentCount,
      hasUnseenActivity: true,
    });
  }

  return out;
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
      });
    }
  });

  const firstId = postImages[0]?.civitaiImageId ?? null;
  const reactionCount = heartCount + likeCount + laughCount + cryCount;
  const publishedUrl = firstId
    ? `https://${domain}/images/${firstId}`
    : `https://${domain}/posts/${postId}`;

  return {
    civitaiImageId: firstId,
    publishedUrl,
    reactionCount,
    reactionBreakdown: { heartCount, likeCount, laughCount, cryCount },
    commentCount,
    postImages,
  };
}

async function queryPostStatsAcrossDomains(
  postId: number,
  preferredDomain: CivitaiDomain,
  fetchFn: typeof fetch,
  expectedImageCount = 1
): Promise<{
  domain: CivitaiDomain;
  civitaiImageId: number | null;
  publishedUrl: string;
  reactionCount: number;
  reactionBreakdown: CivitaiReactionBreakdown;
  commentCount: number;
  postImages: CivitaiPostImageStats[];
} | null> {
  const domains: CivitaiDomain[] =
    preferredDomain === 'civitai.red'
      ? ['civitai.red', 'civitai.com']
      : ['civitai.com', 'civitai.red'];
  const headers = getCivitaiHeaders();
  let bestResult: {
    domain: CivitaiDomain;
    civitaiImageId: number | null;
    publishedUrl: string;
    reactionCount: number;
    reactionBreakdown: CivitaiReactionBreakdown;
    commentCount: number;
    postImages: CivitaiPostImageStats[];
  } | null = null;

  for (const domain of domains) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      const res = await fetchFn(
        `https://${domain}/api/v1/images?postId=${encodeURIComponent(String(postId))}&nsfw=X&limit=20`,
        { headers, signal: controller.signal }
      );
      clearTimeout(timer);
      if (!res.ok) continue;

      const data = (await res.json()) as { items?: any[] };
      const items = Array.isArray(data?.items) ? data.items : [];
      if (items.length === 0) continue;

      const candidate = {
        domain,
        ...extractCivitaiPostStats(items, domain, postId),
      };

      // Return immediately when all expected images were returned; otherwise check alternate domain
      // so mixed SFW/NSFW carousels do not miss reactions on civitai.red-only frames.
      if (
        !bestResult ||
        candidate.postImages.length > bestResult.postImages.length ||
        (candidate.postImages.length === bestResult.postImages.length &&
          candidate.reactionCount + candidate.commentCount >
            bestResult.reactionCount + bestResult.commentCount)
      ) {
        bestResult = candidate;
      }
      if (bestResult.postImages.length >= expectedImageCount) {
        return bestResult;
      }
    } catch {
      // try alternate domain or leave unchanged on transient failure
    }
  }
  return bestResult;
}

/**
 * Syncs live publish status, reaction breakdowns, per-image post mappings, and optionally MCP comments
 * for a single `civitai_post_id` across matching draft rows in SQLite.
 */
async function syncPostIdStats(
  postId: number,
  sampleDraftRow: any,
  deps?: CivitaiActivitySyncDeps,
  options?: {
    syncComments?: boolean;
    forceCommentCheck?: boolean;
    allowPeriodicCommentCheck?: boolean;
  }
): Promise<boolean> {
  const fetchFn = deps?.fetchFn || fetch;
  const preferredDomain = inferDomainFromDraftUrl(
    sampleDraftRow.published_url || sampleDraftRow.draft_url
  );

  // Match Civitai post images to local Couchy draft rows in upload order (id ASC)
  const draftRowsForPost = db
    .prepare(
      `SELECT id, image_id, status, civitai_image_id, reaction_count, comment_count,
              heart_count, like_count, laugh_count, cry_count, comments_json
       FROM image_civitai_drafts
       WHERE civitai_post_id = ?
       ORDER BY id ASC`
    )
    .all(postId) as Array<{
    id: number;
    image_id: number;
    status: string;
    civitai_image_id: number | null;
    reaction_count: number;
    comment_count: number;
    heart_count: number;
    like_count: number;
    laugh_count: number;
    cry_count: number;
    comments_json: string | null;
  }>;

  const live = await queryPostStatsAcrossDomains(
    postId,
    preferredDomain,
    fetchFn,
    Math.max(1, draftRowsForPost.length)
  );
  if (!live) {
    db.prepare(
      `UPDATE image_civitai_drafts
       SET stats_synced_at = datetime('now')
       WHERE civitai_post_id = ?`
    ).run(postId);
    return false;
  }

  const mappedPostImages = live.postImages.map((pi, idx) => {
    let localImageId: number | null = null;
    if (draftRowsForPost.length === 1 && idx === 0) {
      localImageId = Number(draftRowsForPost[0].image_id);
    } else if (live.postImages.length === draftRowsForPost.length) {
      localImageId = Number(draftRowsForPost[idx].image_id);
    }
    return { ...pi, localImageId };
  });

  const prevComments = Number(sampleDraftRow.comment_count || 0);
  const prevPostImages = safeParseJsonArray<CivitaiPostImageStats>(sampleDraftRow.post_images_json);
  const prevRestCommentCount =
    prevPostImages.length > 0
      ? prevPostImages.reduce((sum, pi) => sum + Math.max(0, Number(pi.commentCount || 0)), 0)
      : prevComments;
  // Preserve higher previously synced MCP comment count (which includes post-level comments)
  // when REST image-level comment count did not change.
  let nextCommentCount = Math.max(live.commentCount, prevComments);
  let commentsJsonToSave: string | null = null;
  let shouldUpdateComments = false;

  const canQueryComments = Boolean(deps?.listCommentsFn || appConfig.civitaiApiKey?.trim());
  const nowMs = Date.now();
  const inCommentFailureCooldown = (commentFailureUntilByPost.get(postId) ?? 0) > nowMs;
  const commentCountChanged = live.commentCount !== prevRestCommentCount;
  const missingCachedComments =
    !sampleDraftRow.comments_synced_at ||
    (live.commentCount > 0 && !sampleDraftRow.comments_json);
  const lastCommentsMs = parseSqliteUtcMs(sampleDraftRow.comments_synced_at);
  // Periodically re-check recent posts via MCP so post-level comments (invisible to REST) trigger alerts
  const periodicCommentCheckDue =
    Boolean(options?.allowPeriodicCommentCheck) &&
    !inCommentFailureCooldown &&
    lastCommentsMs > 0 &&
    nowMs - lastCommentsMs >= POST_COMMENTS_RECHECK_INTERVAL_MS;
  const needsCommentsSync =
    Boolean(options?.syncComments) &&
    canQueryComments &&
    (options?.forceCommentCheck
      ? live.commentCount > 0 || commentCountChanged || !sampleDraftRow.comments_synced_at
      : commentCountChanged ||
        periodicCommentCheckDue ||
        (missingCachedComments && !inCommentFailureCooldown));

  if (needsCommentsSync) {
    try {
      const commentResult = await fetchPostCommentsViaMcp({
        postId,
        domain: live.domain,
        postImages: mappedPostImages,
        apiKey: appConfig.civitaiApiKey,
        fetchFn,
        listCommentsFn: deps?.listCommentsFn,
      });
      if (commentResult.ok) {
        commentFailureUntilByPost.delete(postId);
        shouldUpdateComments = true;
        commentsJsonToSave = JSON.stringify(commentResult.comments);
        nextCommentCount = Math.max(live.commentCount, commentResult.comments.length);
      } else {
        commentFailureUntilByPost.set(postId, nowMs + COMMENT_FAILURE_COOLDOWN_MS);
      }
    } catch {
      commentFailureUntilByPost.set(postId, nowMs + COMMENT_FAILURE_COOLDOWN_MS);
      // Preserve existing cached comments if MCP query fails
    }
  }

  const changed = draftRowsForPost.some((row) => {
    const matched = mappedPostImages.find((pi) => pi.localImageId === Number(row.image_id));
    const rowCivitaiImageId = matched?.civitaiImageId ?? live.civitaiImageId;
    return (
      row.status !== 'published' ||
      (row.civitai_image_id ? Number(row.civitai_image_id) : null) !== rowCivitaiImageId ||
      Number(row.reaction_count || 0) !== live.reactionCount ||
      Number(row.comment_count || 0) !== nextCommentCount ||
      Number(row.heart_count || 0) !== live.reactionBreakdown.heartCount ||
      Number(row.like_count || 0) !== live.reactionBreakdown.likeCount ||
      Number(row.laugh_count || 0) !== live.reactionBreakdown.laughCount ||
      Number(row.cry_count || 0) !== live.reactionBreakdown.cryCount ||
      (shouldUpdateComments && commentsJsonToSave !== (row.comments_json || null))
    );
  });

  const postImagesJson = JSON.stringify(mappedPostImages);

  const updateRowStmt = db.prepare(
    `UPDATE image_civitai_drafts
     SET status = 'published',
         scheduled_at = NULL,
         civitai_image_id = COALESCE(?, civitai_image_id),
         published_url = ?,
         reaction_count = ?,
         heart_count = ?,
         like_count = ?,
         laugh_count = ?,
         cry_count = ?,
         comment_count = ?,
         seen_reaction_count = MIN(seen_reaction_count, ?),
         seen_comment_count = MIN(seen_comment_count, ?),
         post_images_json = ?,
         comments_json = CASE WHEN ? = 1 THEN ? ELSE comments_json END,
         comments_synced_at = CASE WHEN ? = 1 THEN datetime('now') ELSE comments_synced_at END,
         stats_synced_at = datetime('now')
     WHERE id = ?`
  );

  const tx = db.transaction(() => {
    for (let i = 0; i < draftRowsForPost.length; i++) {
      const row = draftRowsForPost[i];
      const matched = mappedPostImages.find((pi) => pi.localImageId === Number(row.image_id));
      const rowCivitaiImageId = matched?.civitaiImageId ?? live.civitaiImageId;
      const rowPublishedUrl = matched?.url ?? live.publishedUrl;

      updateRowStmt.run(
        rowCivitaiImageId,
        rowPublishedUrl,
        live.reactionCount,
        live.reactionBreakdown.heartCount,
        live.reactionBreakdown.likeCount,
        live.reactionBreakdown.laughCount,
        live.reactionBreakdown.cryCount,
        nextCommentCount,
        live.reactionCount,
        nextCommentCount,
        postImagesJson,
        shouldUpdateComments ? 1 : 0,
        commentsJsonToSave,
        shouldUpdateComments ? 1 : 0,
        row.id
      );
    }
  });
  tx();

  return changed;
}

/**
 * Refreshes Civitai publish status, reaction breakdown, and MCP comment threads for a specific image's
 * drafts when opening the Image Inspector (throttled per-draft by `minIntervalMs`).
 */
export async function syncCivitaiActivityForImage(
  imageId: number,
  options?: { minIntervalMs?: number; syncComments?: boolean; deps?: CivitaiActivitySyncDeps }
): Promise<{ syncedPosts: number; changed: boolean }> {
  const imageRow = db
    .prepare('SELECT id, content_hash FROM images WHERE id = ?')
    .get(imageId) as { id: number; content_hash: string } | undefined;
  if (!imageRow) return { syncedPosts: 0, changed: false };

  const draftRows = db
    .prepare(
      `SELECT * FROM image_civitai_drafts
       WHERE image_id = ? OR image_content_hash = ?
       ORDER BY id DESC`
    )
    .all(imageId, imageRow.content_hash) as any[];

  if (draftRows.length === 0) return { syncedPosts: 0, changed: false };

  const minIntervalMs = options?.minIntervalMs ?? DEFAULT_INSPECTOR_MIN_INTERVAL_MS;
  const syncComments = options?.syncComments ?? true;
  const nowMs = Date.now();
  const seenPosts = new Set<number>();
  let syncedPosts = 0;
  let anyChanged = false;

  for (const row of draftRows) {
    const postId = Number(row.civitai_post_id);
    if (!postId || seenPosts.has(postId)) continue;
    seenPosts.add(postId);

    const needsBreakdownBackfill =
      row.status === 'published' &&
      Number(row.reaction_count || 0) > 0 &&
      Number(row.heart_count || 0) +
        Number(row.like_count || 0) +
        Number(row.laugh_count || 0) +
        Number(row.cry_count || 0) ===
        0;
    const needsCommentBackfill =
      syncComments &&
      row.status === 'published' &&
      (!row.comments_synced_at || (Number(row.comment_count || 0) > 0 && !row.comments_json));

    const lastSyncMs = parseSqliteUtcMs(row.stats_synced_at);
    if (
      !needsBreakdownBackfill &&
      !needsCommentBackfill &&
      minIntervalMs > 0 &&
      lastSyncMs > 0 &&
      nowMs - lastSyncMs < minIntervalMs
    ) {
      continue;
    }

    const changed = await syncPostIdStats(postId, row, options?.deps, {
      syncComments,
      forceCommentCheck: true,
    });
    syncedPosts += 1;
    if (changed) anyChanged = true;
  }

  if (anyChanged) {
    notifyWorkspaceDataChanged();
  }

  return { syncedPosts, changed: anyChanged };
}

/**
 * Marks all current Civitai reaction and comment counts on an image's shared posts as seen,
 * including sibling rows belonging to the same multi-image Civitai post.
 */
export function markCivitaiActivitySeenForImage(imageId: number): boolean {
  const imageRow = db
    .prepare('SELECT id, content_hash FROM images WHERE id = ?')
    .get(imageId) as { id: number; content_hash: string } | undefined;
  if (!imageRow) return false;

  const info = db
    .prepare(
      `UPDATE image_civitai_drafts
       SET seen_reaction_count = MAX(seen_reaction_count, reaction_count),
           seen_comment_count = MAX(seen_comment_count, comment_count)
       WHERE status = 'published'
         AND (reaction_count > seen_reaction_count OR comment_count > seen_comment_count)
         AND (
           image_id = ?
           OR (image_content_hash != '' AND image_content_hash = ?)
           OR civitai_post_id IN (
             SELECT civitai_post_id
             FROM image_civitai_drafts
             WHERE (image_id = ? OR (image_content_hash != '' AND image_content_hash = ?))
               AND status = 'published'
           )
         )`
    )
    .run(imageId, imageRow.content_hash, imageId, imageRow.content_hash);

  if (info.changes > 0) {
    // Also sync seen state on matching account-wide post records if present
    db.prepare(
      `UPDATE civitai_account_posts
       SET seen_reaction_count = MAX(seen_reaction_count, reaction_count),
           seen_comment_count = MAX(seen_comment_count, comment_count)
       WHERE civitai_post_id IN (
         SELECT civitai_post_id
         FROM image_civitai_drafts
         WHERE (image_id = ? OR (image_content_hash != '' AND image_content_hash = ?))
           AND status = 'published'
       )`
    ).run(imageId, imageRow.content_hash);
    notifyWorkspaceDataChanged();
  }
  return info.changes > 0;
}

/**
 * Marks a single account-wide Civitai post as seen and notifies connected UI clients.
 */
export function markCivitaiAccountPostSeen(postId: number): boolean {
  const changed = markAccountCivitaiPostSeen(postId);
  if (changed) {
    notifyWorkspaceDataChanged();
  }
  return changed;
}

/**
 * Marks all current Civitai reaction and comment counts across both local shared posts
 * and account-wide Civitai posts as seen.
 */
export function markAllCivitaiActivitySeen(): number {
  const info = db
    .prepare(
      `UPDATE image_civitai_drafts
       SET seen_reaction_count = MAX(seen_reaction_count, reaction_count),
           seen_comment_count = MAX(seen_comment_count, comment_count)
       WHERE status = 'published'
         AND (reaction_count > seen_reaction_count OR comment_count > seen_comment_count)`
    )
    .run();

  const accountUpdated = markAllAccountCivitaiPostsSeen();
  const totalChanges = info.changes + accountUpdated;

  if (totalChanges > 0) {
    notifyWorkspaceDataChanged();
  }
  return totalChanges;
}

function isCivitaiNotificationsEnabledInDb(): boolean {
  try {
    const row = db
      .prepare(`SELECT value FROM app_settings WHERE key = 'civitai_activity_notifications_enabled'`)
      .get() as { value: string } | undefined;
    return row ? row.value !== '0' : true;
  } catch {
    return true;
  }
}

/**
 * Sweeps shared Civitai posts and own uploaded model stats every minute in the background,
 * while throttling heavier full-catalog model/comment sweeps so 1-minute stats stay fast and reliable.
 */
export async function syncAllCivitaiShareActivity(options?: {
  minIntervalMs?: number;
  includeModels?: boolean;
  includeAccountPosts?: boolean;
  deps?: CivitaiActivitySyncDeps;
}): Promise<{
  checkedPosts: number;
  changedPosts: number;
  checkedAccountPosts?: number;
  changedAccountPosts?: number;
  checkedModels?: number;
  changedModels?: number;
  newlyLinkedModels?: number;
}> {
  if (isSyncRunning) {
    logger.warn('CivitaiSync', 'Poll skipped (previous sync still running)');
    return { checkedPosts: 0, changedPosts: 0 };
  }
  if (!options?.deps?.fetchFn && !appConfig.civitaiApiKey?.trim()) {
    logger.info('CivitaiSync', 'Poll skipped (no Civitai API key configured)');
    return { checkedPosts: 0, changedPosts: 0 };
  }

  const pollStartedAt = Date.now();
  const notificationsEnabled = isCivitaiNotificationsEnabledInDb();
  isSyncRunning = true;
  let checkedPosts = 0;
  let changedPosts = 0;
  let skippedDraftPosts = 0;
  let totalDraftPostIds = 0;
  const draftChangeNotes: string[] = [];
  let checkedAccountPosts = 0;
  let changedAccountPosts = 0;
  let accountLogSummary = notificationsEnabled ? 'account=skipped' : 'notifications=OFF';

  try {
    const minIntervalMs = options?.minIntervalMs ?? DEFAULT_POST_STATS_MIN_INTERVAL_MS;
    const nowMs = Date.now();

    // Reuse one MCP session across all posts/models that need comment updates during this sweep
    const sharedListCommentsFn =
      options?.deps?.listCommentsFn ??
      createLazyMcpListCommentsFn({
        apiKey: appConfig.civitaiApiKey,
        fetchFn: options?.deps?.fetchFn,
      });
    const postDeps: CivitaiActivitySyncDeps = {
      fetchFn: options?.deps?.fetchFn,
      listCommentsFn: sharedListCommentsFn,
      whoAmIFn: options?.deps?.whoAmIFn,
    };

    // Primary 1-minute path: fetch the creator's account feed (3 fast REST calls) which updates
    // BOTH account-wide posts and matching local image_civitai_drafts without 65+ per-post calls.
    const shouldSyncAccountPosts =
      (options?.includeAccountPosts ?? (!options?.deps?.fetchFn || Boolean(options?.deps?.whoAmIFn))) &&
      notificationsEnabled;

    if (shouldSyncAccountPosts) {
      try {
        const acctRes = await syncAccountCivitaiPosts({
          deps: {
            fetchFn: options?.deps?.fetchFn,
            listCommentsFn: sharedListCommentsFn,
            whoAmIFn: options?.deps?.whoAmIFn,
          },
        });
        checkedAccountPosts = acctRes.checkedPosts;
        changedAccountPosts = acctRes.changedPosts;
        checkedPosts = acctRes.syncedLocalDraftPosts;
        changedPosts = acctRes.changedLocalDraftPosts;
        draftChangeNotes.push(...acctRes.localDraftChangeNotes);

        const userLabel = acctRes.username ? `@${acctRes.username}` : 'unresolved';
        const parts = [
          `account=${userLabel}`,
          `com=${acctRes.comStatus}(${acctRes.comImages}img)`,
          `red=${acctRes.redStatus}(${acctRes.redImages}img)`,
          `posts=${acctRes.checkedPosts}(drafts=${acctRes.syncedLocalDraftPosts})`,
          `changed=${acctRes.changedPosts + acctRes.changedLocalDraftPosts}`,
        ];
        if (acctRes.seededBaseline) parts.push('baseline=seeded');
        if (acctRes.topPostSummary) parts.push(`top=${acctRes.topPostSummary}`);
        const combinedChanges = [...acctRes.localDraftChangeNotes, ...acctRes.changeNotes].slice(0, 4);
        if (combinedChanges.length > 0) {
          parts.push(`[${combinedChanges.join(', ')}]`);
        }
        accountLogSummary = parts.join(' ');
      } catch (acctErr) {
        accountLogSummary = 'account=error';
        logger.warn('CivitaiSync', 'Failed to sync account-wide Civitai posts', acctErr);
      }
    } else {
      // Fallback per-draft loop only used when account feed is explicitly disabled (e.g., isolated draft tests)
      const rows = db
        .prepare('SELECT * FROM image_civitai_drafts ORDER BY id DESC')
        .all() as any[];
      const seenPosts = new Set<number>();
      let uniqueDraftIndex = 0;

      for (const row of rows) {
        const postId = Number(row.civitai_post_id);
        if (!postId || seenPosts.has(postId)) continue;
        seenPosts.add(postId);
        const currentDraftIndex = uniqueDraftIndex;
        uniqueDraftIndex += 1;

        const needsBreakdownBackfill =
          row.status === 'published' &&
          Number(row.reaction_count || 0) > 0 &&
          Number(row.heart_count || 0) +
            Number(row.like_count || 0) +
            Number(row.laugh_count || 0) +
            Number(row.cry_count || 0) ===
            0;
        const lastSyncMs = parseSqliteUtcMs(row.stats_synced_at);
        if (
          !needsBreakdownBackfill &&
          minIntervalMs > 0 &&
          lastSyncMs > 0 &&
          nowMs - lastSyncMs < minIntervalMs
        ) {
          skippedDraftPosts += 1;
          continue;
        }

        const prevR = Number(row.reaction_count || 0);
        const prevC = Number(row.comment_count || 0);
        const changed = await syncPostIdStats(postId, row, postDeps, {
          syncComments: true,
          forceCommentCheck: false,
          allowPeriodicCommentCheck: currentDraftIndex < RECENT_DRAFTS_FOR_COMMENT_RECHECK,
        });
        checkedPosts += 1;
        if (changed) {
          changedPosts += 1;
          if (draftChangeNotes.length < 4) {
            const updated = db
              .prepare(
                `SELECT reaction_count, comment_count FROM image_civitai_drafts WHERE civitai_post_id = ? LIMIT 1`
              )
              .get(postId) as { reaction_count?: number; comment_count?: number } | undefined;
            draftChangeNotes.push(
              `#${postId} R:${prevR}->${Number(updated?.reaction_count ?? prevR)} C:${prevC}->${Number(updated?.comment_count ?? prevC)}`
            );
          }
        }

        if (!options?.deps?.fetchFn) {
          await new Promise((r) => setTimeout(r, 150));
        }
      }
      totalDraftPostIds = seenPosts.size;
    }

    // Notify connected UI clients immediately when local or account-wide post reactions/comments change
    if (changedPosts > 0 || changedAccountPosts > 0) {
      notifyWorkspaceDataChanged();
    }

    // Daily 5:45 PM PT creator profile, badges, and leaderboard refresh (runs once per day in background)
    let profileLogSummary = 'profile=skip';
    const shouldCheckDailyProfile = !options?.deps?.fetchFn;
    if (shouldCheckDailyProfile) {
      try {
        const profRes = await syncDailyCivitaiProfileIfDue();
        if (profRes.ran) {
          profileLogSummary = `profile=refreshed(${profRes.reason})`;
          if (profRes.connected) {
            notifyWorkspaceDataChanged();
          }
        } else {
          profileLogSummary = 'profile=cached(daily 17:45 PT)';
        }
      } catch (profErr) {
        profileLogSummary = 'profile=err';
        logger.warn('CivitaiSync', 'Failed daily Civitai profile/leaderboard refresh', profErr);
      }
    }

    let checkedModels = 0;
    let changedModels = 0;
    let newlyLinkedModels = 0;
    let modelLogSummary = 'models=skip';
    const shouldSyncModels =
      (options?.includeModels ?? !options?.deps?.fetchFn) && notificationsEnabled;

    if (shouldSyncModels) {
      // Refresh own uploaded models performance & record snapshots every minute (2 fast REST calls)
      try {
        const perf = await getCivitaiUploadedModelsPerformance({
          forceRefresh: false,
          deps: {
            fetchFn: options?.deps?.fetchFn,
            listCommentsFn: sharedListCommentsFn,
          },
        });
        const totalDownloads = perf.items.reduce(
          (sum, m) => sum + Number(m.stats?.downloadCount || 0),
          0
        );
        modelLogSummary = `models=${perf.items.length}(dl=${totalDownloads})`;
      } catch (snapErr) {
        modelLogSummary = 'models=err';
        logger.warn('CivitaiSync', 'Failed to record uploaded model metric snapshots', snapErr);
      }

      // Throttle full third-party model catalog & preview auto-matching to every 10 minutes
      const isHeavySweepDue =
        options?.minIntervalMs === 0 ||
        lastHeavyModelSweepAt === 0 ||
        Date.now() - lastHeavyModelSweepAt >= HEAVY_MODEL_SWEEP_INTERVAL_MS;

      if (isHeavySweepDue) {
        lastHeavyModelSweepAt = Date.now();
        const matchRes = await autoMatchOwnCivitaiUploads({
          deps: {
            fetchFn: options?.deps?.fetchFn,
            listCommentsFn: sharedListCommentsFn,
          },
        });
        newlyLinkedModels = matchRes.newlyLinkedCount;

        const modelStatsRes = await syncLinkedModelsCivitaiStats({
          minIntervalMs:
            options?.minIntervalMs === 0 ? 0 : HEAVY_MODEL_SWEEP_INTERVAL_MS,
          deps: {
            fetchFn: options?.deps?.fetchFn,
            listCommentsFn: sharedListCommentsFn,
          },
        });
        checkedModels = modelStatsRes.checkedModels;
        changedModels = modelStatsRes.changedModels;

        if (changedModels > 0 || newlyLinkedModels > 0) {
          notifyWorkspaceDataChanged();
        }
      }
    }

    const unseenItems = listUnseenCivitaiActivity();
    const unseenLocal = unseenItems.filter((i) => i.imageId !== null).length;
    const unseenAccount = unseenItems.length - unseenLocal;
    const durationMs = Date.now() - pollStartedAt;

    if (shouldSyncAccountPosts) {
      logger.info(
        'CivitaiSync',
        `Poll (${durationMs}ms) | ${accountLogSummary} | unseen=${unseenItems.length}(${unseenLocal} local, ${unseenAccount} acct) | ${modelLogSummary} | ${profileLogSummary}`
      );
    } else {
      const draftSummary = [
        `drafts=${checkedPosts}/${totalDraftPostIds}`,
        skippedDraftPosts > 0 ? `(cooldownSkip=${skippedDraftPosts})` : '',
        `changed=${changedPosts}`,
        draftChangeNotes.length > 0 ? `[${draftChangeNotes.join(', ')}]` : '',
      ]
        .filter(Boolean)
        .join(' ');
      logger.info(
        'CivitaiSync',
        `Poll (${durationMs}ms) | ${draftSummary} | ${accountLogSummary} | unseen=${unseenItems.length}(${unseenLocal} local, ${unseenAccount} acct) | ${modelLogSummary}`
      );
    }

    return {
      checkedPosts,
      changedPosts,
      checkedAccountPosts,
      changedAccountPosts,
      checkedModels,
      changedModels,
      newlyLinkedModels,
    };
  } catch (err) {
    logger.warn('CivitaiSync', 'Background Civitai activity check failed', err);
  } finally {
    isSyncRunning = false;
  }

  return { checkedPosts, changedPosts, checkedAccountPosts, changedAccountPosts };
}

/**
 * Starts the 1-minute background scheduler checking shared Civitai posts, account-wide
 * Civitai posts, and uploaded model stats for publish state, reactions, downloads, and comments.
 */
export function startCivitaiActivityScheduler(): void {
  if (activitySyncTimer) return;

  logger.info(
    'CivitaiSync',
    `Started ${Math.round(DEFAULT_BACKGROUND_INTERVAL_MS / 1000)}s Civitai poll scheduler (first poll in 10s)`
  );

  activityStartupTimer = setTimeout(() => {
    syncAllCivitaiShareActivity().catch(() => {});
  }, 10_000);

  activitySyncTimer = setInterval(() => {
    syncAllCivitaiShareActivity().catch(() => {});
  }, DEFAULT_BACKGROUND_INTERVAL_MS);
}

/**
 * Stops any active Civitai activity background timers on server shutdown.
 */
export function stopCivitaiActivityScheduler(): void {
  if (activityStartupTimer) {
    clearTimeout(activityStartupTimer);
    activityStartupTimer = null;
  }
  if (activitySyncTimer) {
    clearInterval(activitySyncTimer);
    activitySyncTimer = null;
  }
  lastHeavyModelSweepAt = 0;
  commentFailureUntilByPost.clear();
  clearAccountCivitaiPostsState();
}
