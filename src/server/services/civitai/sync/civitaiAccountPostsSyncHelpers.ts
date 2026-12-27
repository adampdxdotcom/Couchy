import type Database from 'better-sqlite3';
import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import {
  fetchPostCommentsViaMcp,
  type ListCommentsFn,
} from '../core/civitaiCommentsService.ts';
import type { PostMetricSnapshotInput } from './civitaiTelemetrySnapshotsService.ts';
import type { CivitaiPostImageStats } from '../../../../shared/apiTypes.ts';
import {
  parseSqliteUtcMs,
  safeParseJsonArray,
  type GroupedAccountPost,
} from './civitaiAccountPostsFeed.ts';

const POST_COMMENTS_RECHECK_INTERVAL_MS = 5 * 60 * 1000;
const RECENT_POSTS_FOR_MCP_COMMENT_SWEEP = 8;
const COMMENT_FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
const NEW_POST_ALERT_WINDOW_MS = 24 * 60 * 60 * 1000;

const accountCommentFailureUntilByPost = new Map<number, number>();

export interface FetchedPostComments {
  commentsJson: string;
  commentCount: number;
}

export interface AccountPostPreparedStatements {
  updateLocalDraftStmt: Database.Statement;
  insertAccountPostStmt: Database.Statement;
  updateAccountPostStmt: Database.Statement;
}

export function clearAccountCommentCooldowns(): void {
  accountCommentFailureUntilByPost.clear();
}

function sumRestPostImageComments(rawPostImagesJson: unknown, fallbackCount: number): number {
  const prevImages = safeParseJsonArray<CivitaiPostImageStats>(rawPostImagesJson);
  if (prevImages.length === 0) return fallbackCount;
  return prevImages.reduce((sum, pi) => sum + Math.max(0, Number(pi.commentCount || 0)), 0);
}

/** Shared MCP comment fetch wrapper with per-post failure cooldown tracking. */
async function maybeFetchPostCommentsViaMcp(params: {
  post: GroupedAccountPost;
  postImages: CivitaiPostImageStats[];
  nowMs: number;
  canQueryComments: boolean;
  shouldFetch: boolean;
  fetchFn: typeof fetch;
  listCommentsFn?: ListCommentsFn;
}): Promise<FetchedPostComments | null> {
  const { post, postImages, nowMs, canQueryComments, shouldFetch, fetchFn, listCommentsFn } = params;
  if (!canQueryComments || !shouldFetch) return null;
  if ((accountCommentFailureUntilByPost.get(post.postId) ?? 0) > nowMs) return null;

  try {
    const res = await fetchPostCommentsViaMcp({
      postId: post.postId,
      domain: post.domain,
      postImages,
      apiKey: appConfig.civitaiApiKey,
      fetchFn,
      listCommentsFn,
    });
    if (res.ok) {
      accountCommentFailureUntilByPost.delete(post.postId);
      return {
        commentsJson: JSON.stringify(res.comments),
        commentCount: Math.max(post.restCommentCount, res.comments.length),
      };
    }
    accountCommentFailureUntilByPost.set(post.postId, nowMs + COMMENT_FAILURE_COOLDOWN_MS);
  } catch {
    accountCommentFailureUntilByPost.set(post.postId, nowMs + COMMENT_FAILURE_COOLDOWN_MS);
  }
  return null;
}

/** Prepares the SQL statements reused across every post in an account sync run. */
export function prepareAccountPostSyncStatements(): AccountPostPreparedStatements {
  const updateLocalDraftStmt = db.prepare(
    `UPDATE image_civitai_drafts
     SET status = 'published',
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

  const insertAccountPostStmt = db.prepare(
    `INSERT INTO civitai_account_posts (
       civitai_post_id, username, domain, primary_image_id, published_url, thumbnail_url,
       image_count, reaction_count, heart_count, like_count, laugh_count, cry_count,
       comment_count, seen_reaction_count, seen_comment_count, post_images_json,
       model_version_ids_json, base_model,
       comments_json, post_created_at, stats_synced_at, comments_synced_at
     ) VALUES (
       ?, ?, ?, ?, ?, ?,
       ?, ?, ?, ?, ?, ?,
       ?, ?, ?, ?,
       ?, ?,
       ?, ?, datetime('now'), CASE WHEN ? = 1 THEN datetime('now') ELSE NULL END
     )`
  );

  const updateAccountPostStmt = db.prepare(
    `UPDATE civitai_account_posts
     SET domain = ?,
         primary_image_id = COALESCE(?, primary_image_id),
         published_url = ?,
         thumbnail_url = COALESCE(?, thumbnail_url),
         image_count = ?,
         reaction_count = ?,
         heart_count = ?,
         like_count = ?,
         laugh_count = ?,
         cry_count = ?,
         comment_count = ?,
         seen_reaction_count = MIN(seen_reaction_count, ?),
         seen_comment_count = MIN(seen_comment_count, ?),
         post_images_json = ?,
         model_version_ids_json = CASE WHEN ? != '[]' THEN ? ELSE COALESCE(model_version_ids_json, '[]') END,
         base_model = COALESCE(?, base_model),
         comments_json = CASE WHEN ? = 1 THEN ? ELSE comments_json END,
         comments_synced_at = CASE WHEN ? = 1 THEN datetime('now') ELSE comments_synced_at END,
         post_created_at = COALESCE(?, post_created_at),
         stats_synced_at = datetime('now')
     WHERE civitai_post_id = ?`
  );

  return { updateLocalDraftStmt, insertAccountPostStmt, updateAccountPostStmt };
}

/**
 * Updates matching local `image_civitai_drafts` rows from the account feed and returns
 * any fetched MCP comments so the companion `civitai_account_posts` upsert can reuse them.
 */
export async function syncLocalDraftsForAccountPost(params: {
  post: GroupedAccountPost;
  postIndex: number;
  localDraftRows: any[];
  nowMs: number;
  canQueryComments: boolean;
  fetchFn: typeof fetch;
  listCommentsFn?: ListCommentsFn;
  updateLocalDraftStmt: Database.Statement;
}): Promise<{
  changed: boolean;
  changeNote: string | null;
  fetchedComments: FetchedPostComments | null;
}> {
  const {
    post,
    postIndex,
    localDraftRows,
    nowMs,
    canQueryComments,
    fetchFn,
    listCommentsFn,
    updateLocalDraftStmt,
  } = params;

  const sampleDraft = localDraftRows[0];
  const prevDraftComments = Number(sampleDraft.comment_count || 0);
  const prevDraftReaction = Number(sampleDraft.reaction_count || 0);
  const prevDraftRestComments = sumRestPostImageComments(
    sampleDraft.post_images_json,
    prevDraftComments
  );

  const mappedDraftImages = post.postImages.map((pi, imgIdx) => {
    let localImageId: number | null = null;
    if (localDraftRows.length === 1 && imgIdx === 0) {
      localImageId = Number(localDraftRows[0].image_id);
    } else if (post.postImages.length === localDraftRows.length) {
      localImageId = Number(localDraftRows[imgIdx].image_id);
    }
    return { ...pi, localImageId };
  });

  const draftRestChanged = post.restCommentCount !== prevDraftRestComments;
  const draftMissingComments =
    !sampleDraft.comments_synced_at ||
    (post.restCommentCount > 0 && !sampleDraft.comments_json);
  const draftLastCommentsMs = parseSqliteUtcMs(sampleDraft.comments_synced_at);
  const draftPeriodicDue =
    postIndex < RECENT_POSTS_FOR_MCP_COMMENT_SWEEP &&
    draftLastCommentsMs > 0 &&
    nowMs - draftLastCommentsMs >= POST_COMMENTS_RECHECK_INTERVAL_MS;

  const fetchedComments = await maybeFetchPostCommentsViaMcp({
    post,
    postImages: mappedDraftImages,
    nowMs,
    canQueryComments,
    shouldFetch: draftRestChanged || draftMissingComments || draftPeriodicDue,
    fetchFn,
    listCommentsFn,
  });

  const shouldUpdateDraftComments = Boolean(fetchedComments);
  const draftCommentsJson = fetchedComments?.commentsJson ?? null;
  const nextDraftComments = fetchedComments
    ? fetchedComments.commentCount
    : Math.max(post.restCommentCount, prevDraftComments);

  const draftChanged = localDraftRows.some((row) => {
    const matched = mappedDraftImages.find((pi) => pi.localImageId === Number(row.image_id));
    const rowImgId = matched?.civitaiImageId ?? post.primaryImageId;
    return (
      row.status !== 'published' ||
      (row.civitai_image_id ? Number(row.civitai_image_id) : null) !== rowImgId ||
      Number(row.reaction_count || 0) !== post.reactionCount ||
      Number(row.comment_count || 0) !== nextDraftComments ||
      Number(row.heart_count || 0) !== post.heartCount ||
      Number(row.like_count || 0) !== post.likeCount ||
      Number(row.laugh_count || 0) !== post.laughCount ||
      Number(row.cry_count || 0) !== post.cryCount ||
      (shouldUpdateDraftComments && draftCommentsJson !== (row.comments_json || null))
    );
  });

  const mappedDraftImagesJson = JSON.stringify(mappedDraftImages);
  const tx = db.transaction(() => {
    for (const row of localDraftRows) {
      const matched = mappedDraftImages.find((pi) => pi.localImageId === Number(row.image_id));
      const rowImgId = matched?.civitaiImageId ?? post.primaryImageId;
      const rowUrl = matched?.url ?? post.publishedUrl;
      updateLocalDraftStmt.run(
        rowImgId,
        rowUrl,
        post.reactionCount,
        post.heartCount,
        post.likeCount,
        post.laughCount,
        post.cryCount,
        nextDraftComments,
        post.reactionCount,
        nextDraftComments,
        mappedDraftImagesJson,
        shouldUpdateDraftComments ? 1 : 0,
        draftCommentsJson,
        shouldUpdateDraftComments ? 1 : 0,
        row.id
      );
    }
  });
  tx();

  return {
    changed: draftChanged,
    changeNote: draftChanged
      ? `#${post.postId} R:${prevDraftReaction}->${post.reactionCount} C:${prevDraftComments}->${nextDraftComments}`
      : null,
    fetchedComments,
  };
}

/**
 * Inserts or updates a single row in `civitai_account_posts`, reusing already-fetched MCP
 * comments when available so locally-tracked posts stay accurate with zero extra API calls.
 */
export async function upsertAccountPostRow(params: {
  username: string;
  post: GroupedAccountPost;
  postIndex: number;
  existing: any | undefined;
  isTrackedLocally: boolean;
  hadExistingBaseline: boolean;
  reusedComments: FetchedPostComments | null;
  nowMs: number;
  canQueryComments: boolean;
  fetchFn: typeof fetch;
  listCommentsFn?: ListCommentsFn;
  insertAccountPostStmt: Database.Statement;
  updateAccountPostStmt: Database.Statement;
}): Promise<{
  changed: boolean;
  changeNote: string | null;
  snapshot: PostMetricSnapshotInput;
}> {
  const {
    username,
    post,
    postIndex,
    existing,
    isTrackedLocally,
    hadExistingBaseline,
    reusedComments,
    nowMs,
    canQueryComments,
    fetchFn,
    listCommentsFn,
    insertAccountPostStmt,
    updateAccountPostStmt,
  } = params;

  const prevComments = existing ? Number(existing.comment_count || 0) : 0;
  const prevRestComments = existing
    ? sumRestPostImageComments(existing.post_images_json, prevComments)
    : 0;

  let fetchedComments: FetchedPostComments | null = reusedComments;
  if (!fetchedComments && !isTrackedLocally) {
    const restCommentsChanged = Boolean(existing) && post.restCommentCount !== prevRestComments;
    const lastCommentsMs = existing ? parseSqliteUtcMs(existing.comments_synced_at) : 0;
    const isRecentForPostComments =
      postIndex < RECENT_POSTS_FOR_MCP_COMMENT_SWEEP &&
      (!lastCommentsMs || nowMs - lastCommentsMs >= POST_COMMENTS_RECHECK_INTERVAL_MS);

    fetchedComments = await maybeFetchPostCommentsViaMcp({
      post,
      postImages: post.postImages,
      nowMs,
      canQueryComments,
      shouldFetch: restCommentsChanged || isRecentForPostComments,
      fetchFn,
      listCommentsFn,
    });
  }

  const shouldUpdateComments = Boolean(fetchedComments);
  const commentsJsonToSave = fetchedComments?.commentsJson ?? null;
  const nextCommentCount = fetchedComments
    ? fetchedComments.commentCount
    : Math.max(post.restCommentCount, prevComments);

  const postImagesJson = JSON.stringify(post.postImages);
  const modelVersionIdsJson = JSON.stringify(post.modelVersionIds);

  const snapshot: PostMetricSnapshotInput = {
    postId: post.postId,
    domain: post.domain,
    imageCount: post.imageCount,
    reactionCount: post.reactionCount,
    heartCount: post.heartCount,
    likeCount: post.likeCount,
    laughCount: post.laughCount,
    cryCount: post.cryCount,
    commentCount: nextCommentCount,
  };

  if (!existing) {
    const postCreatedMs = parseSqliteUtcMs(post.postCreatedAt);
    const isFreshPostAfterBaseline =
      hadExistingBaseline &&
      !isTrackedLocally &&
      (postCreatedMs === 0 || nowMs - postCreatedMs <= NEW_POST_ALERT_WINDOW_MS);

    const initialSeenReactions = isFreshPostAfterBaseline ? 0 : post.reactionCount;
    const initialSeenComments = isFreshPostAfterBaseline ? 0 : nextCommentCount;

    insertAccountPostStmt.run(
      post.postId,
      username,
      post.domain,
      post.primaryImageId,
      post.publishedUrl,
      post.thumbnailUrl,
      post.imageCount,
      post.reactionCount,
      post.heartCount,
      post.likeCount,
      post.laughCount,
      post.cryCount,
      nextCommentCount,
      initialSeenReactions,
      initialSeenComments,
      postImagesJson,
      modelVersionIdsJson,
      post.baseModel,
      commentsJsonToSave,
      post.postCreatedAt,
      shouldUpdateComments ? 1 : 0
    );

    const changed =
      isFreshPostAfterBaseline &&
      (post.reactionCount > initialSeenReactions || nextCommentCount > initialSeenComments);
    return {
      changed,
      changeNote: changed
        ? `#${post.postId} new(R=${post.reactionCount},C=${nextCommentCount})`
        : null,
      snapshot,
    };
  }

  const prevReaction = Number(existing.reaction_count || 0);
  const statsChanged =
    prevReaction !== post.reactionCount ||
    prevComments !== nextCommentCount ||
    (shouldUpdateComments && commentsJsonToSave !== (existing.comments_json || null));

  updateAccountPostStmt.run(
    post.domain,
    post.primaryImageId,
    post.publishedUrl,
    post.thumbnailUrl,
    post.imageCount,
    post.reactionCount,
    post.heartCount,
    post.likeCount,
    post.laughCount,
    post.cryCount,
    nextCommentCount,
    post.reactionCount,
    nextCommentCount,
    postImagesJson,
    modelVersionIdsJson,
    modelVersionIdsJson,
    post.baseModel,
    shouldUpdateComments ? 1 : 0,
    commentsJsonToSave,
    shouldUpdateComments ? 1 : 0,
    post.postCreatedAt,
    post.postId
  );

  const changed = statsChanged && !isTrackedLocally;
  return {
    changed,
    changeNote: changed
      ? `#${post.postId} R:${prevReaction}->${post.reactionCount} C:${prevComments}->${nextCommentCount}`
      : null,
    snapshot,
  };
}
