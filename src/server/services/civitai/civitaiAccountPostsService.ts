import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { getCivitaiHeaders, type CivitaiDomain } from './civitaiHttpAndParse.ts';
import {
  fetchPostCommentsViaMcp,
  type ListCommentsFn,
} from './civitaiCommentsService.ts';
import { resolveAuthenticatedCivitaiUsername } from './civitaiCreatorModelsService.ts';
import {
  recordCivitaiPostMetricSnapshots,
  type PostMetricSnapshotInput,
} from './civitaiTelemetrySnapshotsService.ts';
import type { CivitaiPostImageStats } from '../../../shared/apiTypes.ts';

const REQUEST_TIMEOUT_MS = 9000;
const MAX_FEED_PAGES = 2;
const PAGE_LIMIT = 100;
const POST_COMMENTS_RECHECK_INTERVAL_MS = 5 * 60 * 1000;
const RECENT_POSTS_FOR_MCP_COMMENT_SWEEP = 8;
const COMMENT_FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
const NEW_POST_ALERT_WINDOW_MS = 24 * 60 * 60 * 1000;

const accountCommentFailureUntilByPost = new Map<number, number>();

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

interface RawFeedImage {
  id: number;
  postId: number;
  domain: CivitaiDomain;
  url: string | null;
  createdAt: string | null;
  index: number | null;
  baseModel: string | null;
  modelVersionIds: number[];
  heartCount: number;
  likeCount: number;
  laughCount: number;
  cryCount: number;
  commentCount: number;
}

interface GroupedAccountPost {
  postId: number;
  domain: CivitaiDomain;
  primaryImageId: number | null;
  publishedUrl: string;
  thumbnailUrl: string | null;
  imageCount: number;
  baseModel: string | null;
  modelVersionIds: number[];
  reactionCount: number;
  heartCount: number;
  likeCount: number;
  laughCount: number;
  cryCount: number;
  restCommentCount: number;
  postCreatedAt: string | null;
  postImages: CivitaiPostImageStats[];
}

function parseSqliteUtcMs(raw: string | null | undefined): number {
  if (!raw || !String(raw).trim()) return 0;
  const s = String(raw).trim();
  const normalized = s.includes('T') ? (s.endsWith('Z') ? s : `${s}Z`) : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

function toSafeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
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

/** Fetches up to `maxPages` of a creator's newest images on a given Civitai domain. */
async function fetchCreatorImagesForDomain(
  username: string,
  domain: CivitaiDomain,
  fetchFn: typeof fetch,
  maxPages = MAX_FEED_PAGES
): Promise<{ items: RawFeedImage[]; status: string }> {
  const headers = getCivitaiHeaders();
  const collected: RawFeedImage[] = [];
  let status = 'ok';
  let nextUrl: string | null =
    `https://${domain}/api/v1/images?username=${encodeURIComponent(username)}&sort=Newest&nsfw=X&limit=${PAGE_LIMIT}`;

  for (let page = 0; page < maxPages && nextUrl; page++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetchFn(nextUrl, { headers, signal: controller.signal });
      clearTimeout(timer);
      status = String(res.status);
      if (!res.ok) break;

      const data = (await res.json()) as { items?: any[]; metadata?: { nextPage?: string } };
      const items = Array.isArray(data?.items) ? data.items : [];
      if (items.length === 0) break;

      for (const item of items) {
        const id = Number(item?.id || 0);
        const postId = Number(item?.postId || 0);
        if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(postId) || postId <= 0) {
          continue;
        }
        const stats = item?.stats || {};
        const rawVersionIds: unknown[] = Array.isArray(item?.modelVersionIds)
          ? item.modelVersionIds
          : [];
        const modelVersionIds: number[] = Array.from(
          new Set<number>(
            rawVersionIds
              .map((v) => Number(v))
              .filter((v) => Number.isInteger(v) && v > 0)
          )
        );
        const baseModel =
          typeof item?.baseModel === 'string' && item.baseModel.trim()
            ? item.baseModel.trim()
            : null;
        collected.push({
          id,
          postId,
          domain,
          url: toSafeHttpUrl(item?.url),
          createdAt: typeof item?.createdAt === 'string' ? item.createdAt : null,
          index: typeof item?.index === 'number' ? item.index : null,
          baseModel,
          modelVersionIds,
          heartCount: Math.max(0, Number(stats.heartCount || 0)),
          likeCount: Math.max(0, Number(stats.likeCount || 0)),
          laughCount: Math.max(0, Number(stats.laughCount || 0)),
          cryCount: Math.max(0, Number(stats.cryCount || 0)),
          commentCount: Math.max(0, Number(stats.commentCount || 0)),
        });
      }

      const rawNext = data?.metadata?.nextPage;
      const safeNext = toSafeHttpUrl(rawNext);
      nextUrl = safeNext && safeNext.includes(domain) ? safeNext : null;
    } catch (err: any) {
      clearTimeout(timer);
      status = err?.name === 'AbortError' ? 'timeout' : 'err';
      break;
    }
  }

  return { items: collected, status };
}

/** Merges `.com` and `.red` creator feeds by image ID and aggregates image stats by `postId`. */
function groupCreatorImagesByPost(
  comItems: RawFeedImage[],
  redItems: RawFeedImage[]
): GroupedAccountPost[] {
  const byImageId = new Map<number, RawFeedImage>();

  const upsertImage = (img: RawFeedImage) => {
    const existing = byImageId.get(img.id);
    if (!existing) {
      byImageId.set(img.id, img);
      return;
    }
    const mergedVersionIds = Array.from(
      new Set([...existing.modelVersionIds, ...img.modelVersionIds])
    );
    byImageId.set(img.id, {
      ...existing,
      url: existing.url || img.url,
      createdAt: existing.createdAt || img.createdAt,
      baseModel: existing.baseModel || img.baseModel,
      modelVersionIds: mergedVersionIds,
      heartCount: Math.max(existing.heartCount, img.heartCount),
      likeCount: Math.max(existing.likeCount, img.likeCount),
      laughCount: Math.max(existing.laughCount, img.laughCount),
      cryCount: Math.max(existing.cryCount, img.cryCount),
      commentCount: Math.max(existing.commentCount, img.commentCount),
    });
  };

  comItems.forEach(upsertImage);
  redItems.forEach(upsertImage);

  const byPostId = new Map<number, RawFeedImage[]>();
  for (const img of byImageId.values()) {
    const list = byPostId.get(img.postId);
    if (list) list.push(img);
    else byPostId.set(img.postId, [img]);
  }

  const posts: GroupedAccountPost[] = [];
  for (const [postId, imgs] of byPostId.entries()) {
    imgs.sort((a, b) => {
      if (a.index !== null && b.index !== null && a.index !== b.index) return a.index - b.index;
      return a.id - b.id;
    });

    const domain: CivitaiDomain = imgs.some((i) => i.domain === 'civitai.com')
      ? 'civitai.com'
      : 'civitai.red';

    let heartCount = 0;
    let likeCount = 0;
    let laughCount = 0;
    let cryCount = 0;
    let restCommentCount = 0;
    let earliestCreatedAt: string | null = null;
    let baseModel: string | null = null;
    const versionIdSet = new Set<number>();

    const postImages: CivitaiPostImageStats[] = imgs.map((img, idx) => {
      heartCount += img.heartCount;
      likeCount += img.likeCount;
      laughCount += img.laughCount;
      cryCount += img.cryCount;
      restCommentCount += img.commentCount;
      if (!baseModel && img.baseModel) baseModel = img.baseModel;
      img.modelVersionIds.forEach((vid) => versionIdSet.add(vid));
      if (img.createdAt && (!earliestCreatedAt || img.createdAt < earliestCreatedAt)) {
        earliestCreatedAt = img.createdAt;
      }
      return {
        civitaiImageId: img.id,
        index: img.index ?? idx,
        localImageId: null,
        url: `https://${domain}/images/${img.id}`,
        heartCount: img.heartCount,
        likeCount: img.likeCount,
        laughCount: img.laughCount,
        cryCount: img.cryCount,
        commentCount: img.commentCount,
      };
    });

    const primary = imgs[0];
    const primaryImageId = primary?.id ?? null;
    const publishedUrl =
      imgs.length === 1 && primaryImageId
        ? `https://${domain}/images/${primaryImageId}`
        : `https://${domain}/posts/${postId}`;

    posts.push({
      postId,
      domain,
      primaryImageId,
      publishedUrl,
      thumbnailUrl: primary?.url ?? null,
      imageCount: imgs.length,
      baseModel,
      modelVersionIds: Array.from(versionIdSet).sort((a, b) => a - b),
      reactionCount: heartCount + likeCount + laughCount + cryCount,
      heartCount,
      likeCount,
      laughCount,
      cryCount,
      restCommentCount,
      postCreatedAt: earliestCreatedAt,
      postImages,
    });
  }

  posts.sort((a, b) => {
    const msA = parseSqliteUtcMs(a.postCreatedAt);
    const msB = parseSqliteUtcMs(b.postCreatedAt);
    if (msA !== msB) return msB - msA;
    return b.postId - a.postId;
  });

  return posts;
}

/**
 * Syncs all recent published Civitai posts for the authenticated creator across `.com` and `.red`
 * into `civitai_account_posts` so reactions and comments on Model Upload showcases and direct
 * Civitai posts trigger notifications without flooding historical posts on initial seed.
 */
export async function syncAccountCivitaiPosts(options?: {
  deps?: SyncAccountPostsDeps;
}): Promise<SyncAccountPostsResult> {
  const emptyResult = (
    username: string | null,
    comStatus = 'skip',
    redStatus = 'skip'
  ): SyncAccountPostsResult => ({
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
  });

  const fetchFn = options?.deps?.fetchFn || fetch;
  if (!options?.deps?.fetchFn && !appConfig.civitaiApiKey?.trim()) {
    return emptyResult(null);
  }

  const username = await resolveAuthenticatedCivitaiUsername({
    deps: {
      fetchFn: options?.deps?.fetchFn,
      whoAmIFn: options?.deps?.whoAmIFn,
    },
  });
  if (!username) {
    return emptyResult(null, 'no-user', 'no-user');
  }

  // Fetch page 1-2 on civitai.com and page 1 on civitai.red to catch both SFW and .red-only posts
  const [comRes, redRes] = await Promise.all([
    fetchCreatorImagesForDomain(username, 'civitai.com', fetchFn, MAX_FEED_PAGES),
    fetchCreatorImagesForDomain(username, 'civitai.red', fetchFn, 1),
  ]);

  const groupedPosts = groupCreatorImagesByPost(comRes.items, redRes.items);
  if (groupedPosts.length === 0) {
    return {
      ...emptyResult(username, comRes.status, redRes.status),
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

  const canQueryComments = Boolean(options?.deps?.listCommentsFn || appConfig.civitaiApiKey?.trim());
  const nowMs = Date.now();
  let changedPosts = 0;
  let syncedLocalDraftPosts = 0;
  let changedLocalDraftPosts = 0;
  const changeNotes: string[] = [];
  const localDraftChangeNotes: string[] = [];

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

  const insertStmt = db.prepare(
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

  const updateStmt = db.prepare(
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

  const postSnapshots: PostMetricSnapshotInput[] = [];

  for (let idx = 0; idx < groupedPosts.length; idx++) {
    const post = groupedPosts[idx];
    const existing = existingByPostId.get(post.postId);
    const localDraftRows = draftRowsByPostId.get(post.postId) || [];
    const isTrackedLocally = localDraftRows.length > 0;

    // Update matching local Image Inspector draft rows directly from the account feed
    if (isTrackedLocally) {
      syncedLocalDraftPosts += 1;
      const sampleDraft = localDraftRows[0];
      const prevDraftComments = Number(sampleDraft.comment_count || 0);
      const prevDraftReaction = Number(sampleDraft.reaction_count || 0);
      const prevDraftPostImages = safeParseJsonArray<CivitaiPostImageStats>(
        sampleDraft.post_images_json
      );
      const prevDraftRestComments =
        prevDraftPostImages.length > 0
          ? prevDraftPostImages.reduce((sum, pi) => sum + Math.max(0, Number(pi.commentCount || 0)), 0)
          : prevDraftComments;

      const mappedDraftImages = post.postImages.map((pi, imgIdx) => {
        let localImageId: number | null = null;
        if (localDraftRows.length === 1 && imgIdx === 0) {
          localImageId = Number(localDraftRows[0].image_id);
        } else if (post.postImages.length === localDraftRows.length) {
          localImageId = Number(localDraftRows[imgIdx].image_id);
        }
        return { ...pi, localImageId };
      });

      let nextDraftComments = Math.max(post.restCommentCount, prevDraftComments);
      let draftCommentsJson: string | null = null;
      let shouldUpdateDraftComments = false;

      const draftInCooldown = (accountCommentFailureUntilByPost.get(post.postId) ?? 0) > nowMs;
      const draftRestChanged = post.restCommentCount !== prevDraftRestComments;
      const draftMissingComments =
        !sampleDraft.comments_synced_at ||
        (post.restCommentCount > 0 && !sampleDraft.comments_json);
      const draftLastCommentsMs = parseSqliteUtcMs(sampleDraft.comments_synced_at);
      const draftPeriodicDue =
        idx < RECENT_POSTS_FOR_MCP_COMMENT_SWEEP &&
        draftLastCommentsMs > 0 &&
        nowMs - draftLastCommentsMs >= POST_COMMENTS_RECHECK_INTERVAL_MS;

      if (
        canQueryComments &&
        !draftInCooldown &&
        (draftRestChanged || draftMissingComments || draftPeriodicDue)
      ) {
        try {
          const res = await fetchPostCommentsViaMcp({
            postId: post.postId,
            domain: post.domain,
            postImages: mappedDraftImages,
            apiKey: appConfig.civitaiApiKey,
            fetchFn,
            listCommentsFn: options?.deps?.listCommentsFn,
          });
          if (res.ok) {
            accountCommentFailureUntilByPost.delete(post.postId);
            shouldUpdateDraftComments = true;
            draftCommentsJson = JSON.stringify(res.comments);
            nextDraftComments = Math.max(post.restCommentCount, res.comments.length);
          } else {
            accountCommentFailureUntilByPost.set(post.postId, nowMs + COMMENT_FAILURE_COOLDOWN_MS);
          }
        } catch {
          accountCommentFailureUntilByPost.set(post.postId, nowMs + COMMENT_FAILURE_COOLDOWN_MS);
        }
      }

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

      if (draftChanged) {
        changedLocalDraftPosts += 1;
        if (localDraftChangeNotes.length < 4) {
          localDraftChangeNotes.push(
            `#${post.postId} R:${prevDraftReaction}->${post.reactionCount} C:${prevDraftComments}->${nextDraftComments}`
          );
        }
      }
    }

    const prevComments = existing ? Number(existing.comment_count || 0) : 0;
    const prevPostImages = existing
      ? safeParseJsonArray<CivitaiPostImageStats>(existing.post_images_json)
      : [];
    const prevRestComments =
      prevPostImages.length > 0
        ? prevPostImages.reduce((sum, pi) => sum + Math.max(0, Number(pi.commentCount || 0)), 0)
        : prevComments;

    let nextCommentCount = Math.max(post.restCommentCount, prevComments);
    let commentsJsonToSave: string | null = null;
    let shouldUpdateComments = false;

    const inCooldown = (accountCommentFailureUntilByPost.get(post.postId) ?? 0) > nowMs;
    const restCommentsChanged = Boolean(existing) && post.restCommentCount !== prevRestComments;
    const lastCommentsMs = existing ? parseSqliteUtcMs(existing.comments_synced_at) : 0;
    const isRecentForPostComments =
      idx < RECENT_POSTS_FOR_MCP_COMMENT_SWEEP &&
      (!lastCommentsMs || nowMs - lastCommentsMs >= POST_COMMENTS_RECHECK_INTERVAL_MS);

    if (
      canQueryComments &&
      !isTrackedLocally &&
      !inCooldown &&
      (restCommentsChanged || isRecentForPostComments)
    ) {
      try {
        const res = await fetchPostCommentsViaMcp({
          postId: post.postId,
          domain: post.domain,
          postImages: post.postImages,
          apiKey: appConfig.civitaiApiKey,
          fetchFn,
          listCommentsFn: options?.deps?.listCommentsFn,
        });
        if (res.ok) {
          accountCommentFailureUntilByPost.delete(post.postId);
          shouldUpdateComments = true;
          commentsJsonToSave = JSON.stringify(res.comments);
          nextCommentCount = Math.max(post.restCommentCount, res.comments.length);
        } else {
          accountCommentFailureUntilByPost.set(post.postId, nowMs + COMMENT_FAILURE_COOLDOWN_MS);
        }
      } catch {
        accountCommentFailureUntilByPost.set(post.postId, nowMs + COMMENT_FAILURE_COOLDOWN_MS);
      }
    }

    const postImagesJson = JSON.stringify(post.postImages);
    const modelVersionIdsJson = JSON.stringify(post.modelVersionIds);

    if (!existing) {
      const postCreatedMs = parseSqliteUtcMs(post.postCreatedAt);
      const isFreshPostAfterBaseline =
        hadExistingBaseline &&
        !isTrackedLocally &&
        (postCreatedMs === 0 || nowMs - postCreatedMs <= NEW_POST_ALERT_WINDOW_MS);

      const initialSeenReactions = isFreshPostAfterBaseline ? 0 : post.reactionCount;
      const initialSeenComments = isFreshPostAfterBaseline ? 0 : nextCommentCount;

      insertStmt.run(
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

      if (
        isFreshPostAfterBaseline &&
        (post.reactionCount > initialSeenReactions || nextCommentCount > initialSeenComments)
      ) {
        changedPosts += 1;
        if (changeNotes.length < 4) {
          changeNotes.push(`#${post.postId} new(R=${post.reactionCount},C=${nextCommentCount})`);
        }
      }
      postSnapshots.push({
        postId: post.postId,
        domain: post.domain,
        imageCount: post.imageCount,
        reactionCount: post.reactionCount,
        heartCount: post.heartCount,
        likeCount: post.likeCount,
        laughCount: post.laughCount,
        cryCount: post.cryCount,
        commentCount: nextCommentCount,
      });
      continue;
    }

    const prevReaction = Number(existing.reaction_count || 0);
    const statsChanged =
      prevReaction !== post.reactionCount ||
      prevComments !== nextCommentCount ||
      (shouldUpdateComments && commentsJsonToSave !== (existing.comments_json || null));

    updateStmt.run(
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

    if (statsChanged && !isTrackedLocally) {
      changedPosts += 1;
      if (changeNotes.length < 4) {
        changeNotes.push(
          `#${post.postId} R:${prevReaction}->${post.reactionCount} C:${prevComments}->${nextCommentCount}`
        );
      }
    }
    postSnapshots.push({
      postId: post.postId,
      domain: post.domain,
      imageCount: post.imageCount,
      reactionCount: post.reactionCount,
      heartCount: post.heartCount,
      likeCount: post.likeCount,
      laughCount: post.laughCount,
      cryCount: post.cryCount,
      commentCount: nextCommentCount,
    });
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
  accountCommentFailureUntilByPost.clear();
}
