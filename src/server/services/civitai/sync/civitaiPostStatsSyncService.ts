import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import { notifyWorkspaceDataChanged } from '../../comfyuiLiveMonitor.ts';
import { getCivitaiHeaders, type CivitaiDomain } from '../core/civitaiHttpAndParse.ts';
import { fetchPostCommentsViaMcp, type ListCommentsFn } from '../core/civitaiCommentsService.ts';
import {
  extractCivitaiPostStats,
  inferDomainFromDraftUrl,
  needsReactionBreakdownBackfill,
  parseSqliteUtcMs,
  safeParseJsonArray,
} from './civitaiDraftStatsMapper.ts';
import { CivitaiTrpcClient } from '../core/civitaiTrpcClient.ts';
import {
  markCivitaiScheduledEventPublished,
  recordScheduledCivitaiPostByPostId,
} from '../schedule/civitaiScheduleHistoryService.ts';
import {
  maxCivitaiNsfwLevel,
  normalizeCivitaiNsfwLevel,
} from '../../../../shared/civitaiNsfwRating.ts';
import type {
  CivitaiPostImageStats,
  CivitaiReactionBreakdown,
} from '../../../../shared/apiTypes.ts';

const DEFAULT_INSPECTOR_MIN_INTERVAL_MS = 45 * 1000;
const POST_COMMENTS_RECHECK_INTERVAL_MS = 5 * 60 * 1000;
const COMMENT_FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8000;

const commentFailureUntilByPost = new Map<number, number>();

export interface CivitaiActivitySyncDeps {
  fetchFn?: typeof fetch;
  listCommentsFn?: ListCommentsFn;
  whoAmIFn?: () => Promise<{ username: string | null }>;
}

/** Clears per-post MCP comment failure cooldowns (used on scheduler shutdown and in tests). */
export function clearPostCommentFailureCooldowns(): void {
  commentFailureUntilByPost.clear();
}

interface QueriedPostStats {
  domain: CivitaiDomain;
  civitaiImageId: number | null;
  publishedUrl: string;
  nsfwLevel: number | null;
  reactionCount: number;
  reactionBreakdown: CivitaiReactionBreakdown;
  commentCount: number;
  postImages: CivitaiPostImageStats[];
}

async function queryPostStatsAcrossDomains(
  postId: number,
  preferredDomain: CivitaiDomain,
  fetchFn: typeof fetch,
  expectedImageCount = 1
): Promise<QueriedPostStats | null> {
  const domains: CivitaiDomain[] =
    preferredDomain === 'civitai.red'
      ? ['civitai.red', 'civitai.com']
      : ['civitai.com', 'civitai.red'];
  const headers = getCivitaiHeaders();
  let bestResult: QueriedPostStats | null = null;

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

      const candidate: QueriedPostStats = {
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
export async function syncPostIdStats(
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
      `SELECT d.id, d.image_id, d.status, d.scheduled_at, d.civitai_image_id, d.civitai_nsfw_level,
              d.reaction_count, d.comment_count, d.heart_count, d.like_count,
              d.laugh_count, d.cry_count, d.comments_json, i.filename
       FROM image_civitai_drafts d
       LEFT JOIN images i ON i.id = d.image_id
       WHERE d.civitai_post_id = ?
       ORDER BY d.id ASC`
    )
    .all(postId) as Array<{
    id: number;
    image_id: number;
    status: string;
    scheduled_at: string | null;
    civitai_image_id: number | null;
    civitai_nsfw_level: number | null;
    reaction_count: number;
    comment_count: number;
    heart_count: number;
    like_count: number;
    laugh_count: number;
    cry_count: number;
    comments_json: string | null;
    filename: string | null;
  }>;

  const live = await queryPostStatsAcrossDomains(
    postId,
    preferredDomain,
    fetchFn,
    Math.max(1, draftRowsForPost.length)
  );
  if (!live) {
    // Draft & Scheduled posts aren't visible on /api/v1/images yet; try tRPC post.getEdit on
    // civitai.red to backfill Civitai's assigned per-image PG-XXX rating when an API key is set.
    let ratingChanged = false;
    const apiKey = (appConfig.civitaiApiKey || '').trim();
    if (apiKey && draftRowsForPost.length > 0) {
      try {
        const trpc = new CivitaiTrpcClient(apiKey, {
          fetchFn,
          timeoutMs: REQUEST_TIMEOUT_MS,
          domain: 'civitai.red',
        });
        const rawPost = await trpc.query<any>('post.getEdit', { id: postId }).catch(() => null);
        const rawImages: any[] = Array.isArray(rawPost?.images) ? rawPost.images : [];
        if (rawPost?.id && rawImages.length > 0) {
          const sortedRemote = [...rawImages]
            .filter((img) => Number(img?.id || 0) > 0)
            .sort((a, b) => Number(a?.index ?? 0) - Number(b?.index ?? 0));
          const postMaxLevel =
            normalizeCivitaiNsfwLevel(rawPost?.nsfwLevel) ??
            maxCivitaiNsfwLevel(sortedRemote.map((img) => img?.nsfwLevel));

          const updateRatingStmt = db.prepare(
            `UPDATE image_civitai_drafts
             SET civitai_image_id = COALESCE(?, civitai_image_id),
                 civitai_nsfw_level = COALESCE(?, civitai_nsfw_level),
                 stats_synced_at = datetime('now')
             WHERE id = ?`
          );

          const ratingTx = db.transaction(() => {
            draftRowsForPost.forEach((row, idx) => {
              const matchedRemote =
                (row.civitai_image_id
                  ? sortedRemote.find((img) => Number(img.id) === Number(row.civitai_image_id))
                  : undefined) ||
                (row.filename
                  ? sortedRemote.find(
                      (img) =>
                        typeof img?.name === 'string' &&
                        img.name.trim().toLowerCase() === row.filename!.trim().toLowerCase()
                    )
                  : undefined) ||
                (sortedRemote.length === draftRowsForPost.length ? sortedRemote[idx] : undefined) ||
                (draftRowsForPost.length === 1 ? sortedRemote[0] : undefined);

              const nextImageId = matchedRemote ? Number(matchedRemote.id) : null;
              const nextLevel =
                normalizeCivitaiNsfwLevel(matchedRemote?.nsfwLevel) ?? postMaxLevel;
              const prevLevel = normalizeCivitaiNsfwLevel(row.civitai_nsfw_level);

              if (nextLevel !== null && nextLevel !== prevLevel) {
                ratingChanged = true;
              }
              updateRatingStmt.run(nextImageId, nextLevel, row.id);
            });
          });
          ratingTx();
          return ratingChanged;
        }
      } catch {
        // Non-fatal: leave stats_synced_at updated below
      }
    }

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
    const rowNsfwLevel = matched?.nsfwLevel ?? live.nsfwLevel ?? null;
    const prevNsfwLevel = normalizeCivitaiNsfwLevel(row.civitai_nsfw_level);
    return (
      row.status !== 'published' ||
      (row.civitai_image_id ? Number(row.civitai_image_id) : null) !== rowCivitaiImageId ||
      (rowNsfwLevel !== null && rowNsfwLevel !== prevNsfwLevel) ||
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
         civitai_nsfw_level = COALESCE(?, civitai_nsfw_level),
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

  const previouslyScheduledAt =
    draftRowsForPost.find(
      (r) => String(r.status || '').toLowerCase() === 'scheduled' && Boolean(r.scheduled_at)
    )?.scheduled_at ?? null;

  const tx = db.transaction(() => {
    for (let i = 0; i < draftRowsForPost.length; i++) {
      const row = draftRowsForPost[i];
      const matched = mappedPostImages.find((pi) => pi.localImageId === Number(row.image_id));
      const rowCivitaiImageId = matched?.civitaiImageId ?? live.civitaiImageId;
      const rowNsfwLevel = matched?.nsfwLevel ?? live.nsfwLevel ?? null;
      const rowPublishedUrl = matched?.url ?? live.publishedUrl;

      updateRowStmt.run(
        rowCivitaiImageId,
        rowNsfwLevel,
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

  // Preserve original schedule time in history before/after image_civitai_drafts clears scheduled_at
  if (previouslyScheduledAt) {
    recordScheduledCivitaiPostByPostId(postId, {
      scheduledAt: String(previouslyScheduledAt),
      status: 'published',
      publishedUrl: live.publishedUrl,
    });
  } else {
    markCivitaiScheduledEventPublished(`post-${postId}`, {
      publishedUrl: live.publishedUrl,
    });
  }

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

    const needsBreakdownBackfill = needsReactionBreakdownBackfill(row);
    const needsCommentBackfill =
      syncComments &&
      row.status === 'published' &&
      (!row.comments_synced_at || (Number(row.comment_count || 0) > 0 && !row.comments_json));
    const needsRatingBackfill = normalizeCivitaiNsfwLevel(row.civitai_nsfw_level) === null;

    const lastSyncMs = parseSqliteUtcMs(row.stats_synced_at);
    if (
      !needsBreakdownBackfill &&
      !needsCommentBackfill &&
      !needsRatingBackfill &&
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
