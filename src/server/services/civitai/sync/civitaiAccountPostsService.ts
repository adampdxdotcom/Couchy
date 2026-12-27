import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import type { ListCommentsFn } from '../core/civitaiCommentsService.ts';
import { resolveAuthenticatedCivitaiUsername } from '../models/civitaiCreatorModelsService.ts';
import {
  recordCivitaiPostMetricSnapshots,
  type PostMetricSnapshotInput,
} from './civitaiTelemetrySnapshotsService.ts';
import {
  MAX_FEED_PAGES,
  fetchCreatorImagesForDomain,
  groupCreatorImagesByPost,
} from './civitaiAccountPostsFeed.ts';
import {
  clearAccountCommentCooldowns,
  prepareAccountPostSyncStatements,
  syncLocalDraftsForAccountPost,
  upsertAccountPostRow,
  type FetchedPostComments,
} from './civitaiAccountPostsSyncHelpers.ts';

export interface SyncAccountPostsDeps {
  fetchFn?: typeof fetch;
  listCommentsFn?: ListCommentsFn;
  whoAmIFn?: () => Promise<{ username: string | null }>;
}

export interface UnseenAccountPostItem {
  civitaiPostId: number;
  publishedUrl: string;
  thumbnailUrl: string | null;
  reactionCount: number;
  commentCount: number;
  newReactionCount: number;
  newCommentCount: number;
}

export interface SyncAccountPostsResult {
  username: string | null;
  comStatus: string;
  comImages: number;
  redStatus: string;
  redImages: number;
  checkedPosts: number;
  changedPosts: number;
  syncedLocalDraftPosts: number;
  changedLocalDraftPosts: number;
  seededBaseline: boolean;
  topPostSummary: string | null;
  changeNotes: string[];
  localDraftChangeNotes: string[];
}

function emptySyncResult(
  username: string | null,
  comStatus = 'skip',
  redStatus = 'skip'
): SyncAccountPostsResult {
  return {
    username,
    comStatus,
    comImages: 0,
    redStatus,
    redImages: 0,
    checkedPosts: 0,
    changedPosts: 0,
    syncedLocalDraftPosts: 0,
    changedLocalDraftPosts: 0,
    seededBaseline: false,
    topPostSummary: null,
    changeNotes: [],
    localDraftChangeNotes: [],
  };
}

/**
 * Syncs all recent published Civitai posts for the authenticated creator across `.com` and `.red`
 * into `civitai_account_posts` so reactions and comments on Model Upload showcases and direct
 * Civitai posts trigger notifications without flooding historical posts on initial seed.
 */
export async function syncAccountCivitaiPosts(options?: {
  deps?: SyncAccountPostsDeps;
}): Promise<SyncAccountPostsResult> {
  const fetchFn = options?.deps?.fetchFn || fetch;
  if (!options?.deps?.fetchFn && !appConfig.civitaiApiKey?.trim()) {
    return emptySyncResult(null);
  }

  const username = await resolveAuthenticatedCivitaiUsername({
    deps: {
      fetchFn: options?.deps?.fetchFn,
      whoAmIFn: options?.deps?.whoAmIFn,
    },
  });
  if (!username) {
    return emptySyncResult(null, 'no-user', 'no-user');
  }

  // Fetch page 1-2 on civitai.com and page 1 on civitai.red to catch both SFW and .red-only posts
  const [comRes, redRes] = await Promise.all([
    fetchCreatorImagesForDomain(username, 'civitai.com', fetchFn, MAX_FEED_PAGES),
    fetchCreatorImagesForDomain(username, 'civitai.red', fetchFn, 1),
  ]);

  const groupedPosts = groupCreatorImagesByPost(comRes.items, redRes.items);
  if (groupedPosts.length === 0) {
    return {
      ...emptySyncResult(username, comRes.status, redRes.status),
      comImages: comRes.items.length,
      redImages: redRes.items.length,
    };
  }

  const baselineRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM civitai_account_posts WHERE username = ?`)
    .get(username) as { cnt?: number } | undefined;
  const hadExistingBaseline = Number(baselineRow?.cnt || 0) > 0;

  // Group all local image_civitai_drafts rows by postId so the account feed updates them directly
  const draftRowsByPostId = new Map<number, any[]>();
  const allDraftRows = db
    .prepare(`SELECT * FROM image_civitai_drafts ORDER BY id ASC`)
    .all() as any[];
  for (const row of allDraftRows) {
    const pid = Number(row.civitai_post_id);
    if (!pid) continue;
    const list = draftRowsByPostId.get(pid);
    if (list) list.push(row);
    else draftRowsByPostId.set(pid, [row]);
  }

  const existingByPostId = new Map<number, any>();
  const existingRows = db
    .prepare(`SELECT * FROM civitai_account_posts WHERE username = ?`)
    .all(username) as any[];
  for (const row of existingRows) {
    existingByPostId.set(Number(row.civitai_post_id), row);
  }

  const statements = prepareAccountPostSyncStatements();
  const canQueryComments = Boolean(options?.deps?.listCommentsFn || appConfig.civitaiApiKey?.trim());
  const nowMs = Date.now();

  let changedPosts = 0;
  let syncedLocalDraftPosts = 0;
  let changedLocalDraftPosts = 0;
  const changeNotes: string[] = [];
  const localDraftChangeNotes: string[] = [];
  const postSnapshots: PostMetricSnapshotInput[] = [];

  for (let idx = 0; idx < groupedPosts.length; idx++) {
    const post = groupedPosts[idx];
    const existing = existingByPostId.get(post.postId);
    const localDraftRows = draftRowsByPostId.get(post.postId) || [];
    const isTrackedLocally = localDraftRows.length > 0;

    let reusedComments: FetchedPostComments | null = null;
    if (isTrackedLocally) {
      syncedLocalDraftPosts += 1;
      const draftResult = await syncLocalDraftsForAccountPost({
        post,
        postIndex: idx,
        localDraftRows,
        nowMs,
        canQueryComments,
        fetchFn,
        listCommentsFn: options?.deps?.listCommentsFn,
        updateLocalDraftStmt: statements.updateLocalDraftStmt,
      });
      reusedComments = draftResult.fetchedComments;
      if (draftResult.changed) {
        changedLocalDraftPosts += 1;
        if (draftResult.changeNote && localDraftChangeNotes.length < 4) {
          localDraftChangeNotes.push(draftResult.changeNote);
        }
      }
    }

    const upsertResult = await upsertAccountPostRow({
      username,
      post,
      postIndex: idx,
      existing,
      isTrackedLocally,
      hadExistingBaseline,
      reusedComments,
      nowMs,
      canQueryComments,
      fetchFn,
      listCommentsFn: options?.deps?.listCommentsFn,
      insertAccountPostStmt: statements.insertAccountPostStmt,
      updateAccountPostStmt: statements.updateAccountPostStmt,
    });

    if (upsertResult.changed) {
      changedPosts += 1;
      if (upsertResult.changeNote && changeNotes.length < 4) {
        changeNotes.push(upsertResult.changeNote);
      }
    }
    postSnapshots.push(upsertResult.snapshot);
  }

  // Record deduplicated per-post time-series snapshots with zero extra API calls
  if (postSnapshots.length > 0) {
    try {
      recordCivitaiPostMetricSnapshots(postSnapshots);
    } catch {
      // Never block account post sync on telemetry snapshot writes
    }
  }

  const top = groupedPosts[0];
  const topPostSummary = top
    ? `#${top.postId}(R=${top.reactionCount},C=${top.restCommentCount})`
    : null;

  return {
    username,
    comStatus: comRes.status,
    comImages: comRes.items.length,
    redStatus: redRes.status,
    redImages: redRes.items.length,
    checkedPosts: groupedPosts.length,
    changedPosts,
    syncedLocalDraftPosts,
    changedLocalDraftPosts,
    seededBaseline: !hadExistingBaseline,
    topPostSummary,
    changeNotes,
    localDraftChangeNotes,
  };
}

/**
 * Lists unseen account-wide Civitai posts that are NOT already represented by a published
 * `image_civitai_drafts` row (preventing duplicate alerts for Image Inspector shares).
 */
export function listUnseenAccountCivitaiPosts(excludePostIds?: Set<number>): UnseenAccountPostItem[] {
  const rows = db
    .prepare(
      `SELECT civitai_post_id, published_url, thumbnail_url,
              reaction_count, comment_count, seen_reaction_count, seen_comment_count
       FROM civitai_account_posts
       WHERE reaction_count > seen_reaction_count
          OR comment_count > seen_comment_count
       ORDER BY COALESCE(post_created_at, stats_synced_at) DESC, civitai_post_id DESC`
    )
    .all() as Array<{
    civitai_post_id: number;
    published_url: string;
    thumbnail_url: string | null;
    reaction_count: number;
    comment_count: number;
    seen_reaction_count: number;
    seen_comment_count: number;
  }>;

  const out: UnseenAccountPostItem[] = [];
  for (const row of rows) {
    const postId = Number(row.civitai_post_id);
    if (excludePostIds?.has(postId)) continue;
    const reactionCount = Math.max(0, Number(row.reaction_count || 0));
    const commentCount = Math.max(0, Number(row.comment_count || 0));
    const seenReaction = Math.max(0, Number(row.seen_reaction_count || 0));
    const seenComment = Math.max(0, Number(row.seen_comment_count || 0));
    out.push({
      civitaiPostId: postId,
      publishedUrl: String(row.published_url || `https://civitai.com/posts/${postId}`),
      thumbnailUrl: row.thumbnail_url ? String(row.thumbnail_url) : null,
      reactionCount,
      commentCount,
      newReactionCount: Math.max(0, reactionCount - seenReaction),
      newCommentCount: Math.max(0, commentCount - seenComment),
    });
  }
  return out;
}

/** Marks a single account-wide Civitai post's current activity as seen. */
export function markAccountCivitaiPostSeen(postId: number): boolean {
  const info = db
    .prepare(
      `UPDATE civitai_account_posts
       SET seen_reaction_count = MAX(seen_reaction_count, reaction_count),
           seen_comment_count = MAX(seen_comment_count, comment_count)
       WHERE civitai_post_id = ?
         AND (reaction_count > seen_reaction_count OR comment_count > seen_comment_count)`
    )
    .run(postId);
  return info.changes > 0;
}

/** Marks all current unseen account-wide Civitai posts as seen. */
export function markAllAccountCivitaiPostsSeen(): number {
  const info = db
    .prepare(
      `UPDATE civitai_account_posts
       SET seen_reaction_count = MAX(seen_reaction_count, reaction_count),
           seen_comment_count = MAX(seen_comment_count, comment_count)
       WHERE reaction_count > seen_reaction_count
          OR comment_count > seen_comment_count`
    )
    .run();
  return info.changes;
}

/** Resets in-memory failure cooldowns (primarily for tests or shutdown). */
export function clearAccountCivitaiPostsState(): void {
  clearAccountCommentCooldowns();
}
