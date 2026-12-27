import { db } from '../../../db.ts';
import {
  listMyCivitaiUploads,
  type CivitaiCreatorModelsDeps,
} from './civitaiCreatorModelsService.ts';
import { recordCivitaiModelVersionMetricSnapshots } from '../sync/civitaiTelemetrySnapshotsService.ts';
import {
  getCivitaiModelPerformanceHistory,
  recordCivitaiModelMetricSnapshots,
} from './civitaiModelPerformanceHistory.ts';
import type {
  CivitaiUploadedModelPerformanceItem,
  CivitaiUploadedModelsPerformanceResponse,
} from '../../../../shared/civitaiPerformanceTypes.ts';

export {
  getCivitaiModelPerformanceHistory,
  recordCivitaiModelMetricSnapshots,
};

/**
 * Returns performance metrics for ALL of the authenticated user's uploaded Civitai models,
 * separating Model Thumbs Up from Photo Reactions across linked published posts, and records
 * a local historical snapshot in SQLite.
 */
export async function getCivitaiUploadedModelsPerformance(options?: {
  forceRefresh?: boolean;
  deps?: CivitaiCreatorModelsDeps;
  nowIso?: string;
}): Promise<CivitaiUploadedModelsPerformanceResponse> {
  const syncedAt = options?.nowIso || new Date().toISOString();
  const uploads = await listMyCivitaiUploads({
    forceRefresh: options?.forceRefresh,
    deps: options?.deps,
  });

  if (uploads.items.length === 0) {
    return {
      hasCivitaiKey: uploads.hasCivitaiKey,
      username: uploads.username,
      syncedAt,
      items: [],
    };
  }

  // Local model -> civitai mapping & linked character lookup
  const localModels = db
    .prepare(`SELECT id, civitai_id, civitai_version_id FROM models`)
    .all() as Array<{ id: number; civitai_id: string | null; civitai_version_id: string | null }>;

  const modelIdsByCivitaiId = new Map<string, Set<number>>();
  const modelIdsByVersionId = new Map<string, Set<number>>();
  for (const m of localModels) {
    if (m.civitai_id) {
      const k = String(m.civitai_id).trim();
      if (!modelIdsByCivitaiId.has(k)) modelIdsByCivitaiId.set(k, new Set());
      modelIdsByCivitaiId.get(k)!.add(Number(m.id));
    }
    if (m.civitai_version_id) {
      const vk = String(m.civitai_version_id).trim();
      if (!modelIdsByVersionId.has(vk)) modelIdsByVersionId.set(vk, new Set());
      modelIdsByVersionId.get(vk)!.add(Number(m.id));
    }
  }

  const characterLinks = db
    .prepare(`
      SELECT
        cl.model_id,
        c.id AS character_id,
        c.name AS character_name,
        c.portrait_image_id
      FROM character_loras cl
      JOIN characters c ON c.id = cl.character_id
      ORDER BY c.id ASC
    `)
    .all() as Array<{
    model_id: number;
    character_id: number;
    character_name: string;
    portrait_image_id: number | null;
  }>;

  const characterByModelId = new Map<
    number,
    { id: number; name: string; portraitImageId: number | null; portraitThumbnailUrl: string | null }
  >();
  for (const row of characterLinks) {
    if (characterByModelId.has(row.model_id)) continue;
    const portraitImageId = row.portrait_image_id ? Number(row.portrait_image_id) : null;
    characterByModelId.set(Number(row.model_id), {
      id: Number(row.character_id),
      name: String(row.character_name || ''),
      portraitImageId,
      portraitThumbnailUrl: portraitImageId ? `/api/images/${portraitImageId}/thumbnail` : null,
    });
  }

  // Published photo posts (separated from model thumbs-up)
  const publishedDrafts = db
    .prepare(`
      SELECT
        d.civitai_post_id,
        d.model_version_id,
        d.image_id,
        d.image_content_hash,
        COALESCE(d.reaction_count, 0) AS reaction_count,
        COALESCE(d.comment_count, 0) AS comment_count
      FROM image_civitai_drafts d
      WHERE d.status = 'published'
      ORDER BY d.id DESC
    `)
    .all() as Array<{
    civitai_post_id: number;
    model_version_id: number | null;
    image_id: number | null;
    image_content_hash: string | null;
    reaction_count: number;
    comment_count: number;
  }>;

  // Account-wide Civitai posts (captures initial Model Upload showcase posts & direct uploads via modelVersionIds)
  const accountPosts = db
    .prepare(`
      SELECT
        civitai_post_id,
        model_version_ids_json,
        COALESCE(reaction_count, 0) AS reaction_count,
        COALESCE(comment_count, 0) AS comment_count
      FROM civitai_account_posts
      ORDER BY COALESCE(post_created_at, stats_synced_at) DESC
    `)
    .all() as Array<{
    civitai_post_id: number;
    model_version_ids_json: string | null;
    reaction_count: number;
    comment_count: number;
  }>;

  const parsedAccountPosts = accountPosts.map((row) => {
    let versionIds: string[] = [];
    if (row.model_version_ids_json) {
      try {
        const arr = JSON.parse(row.model_version_ids_json);
        if (Array.isArray(arr)) {
          versionIds = arr.map((v) => String(v)).filter(Boolean);
        }
      } catch {
        // Ignore malformed JSON
      }
    }
    return {
      postId: Number(row.civitai_post_id),
      versionIds,
      reactionCount: Math.max(0, Number(row.reaction_count || 0)),
      commentCount: Math.max(0, Number(row.comment_count || 0)),
    };
  });

  const confirmedCharImages = db
    .prepare(`
      SELECT ic.character_id, ic.image_id, COALESCE(ic.image_content_hash, i.content_hash) AS content_hash
      FROM image_characters ic
      LEFT JOIN images i ON i.id = ic.image_id
      WHERE ic.status = 'confirmed'
    `)
    .all() as Array<{ character_id: number; image_id: number; content_hash: string | null }>;

  const charImageIds = new Map<number, Set<number>>();
  const charImageHashes = new Map<number, Set<string>>();
  for (const row of confirmedCharImages) {
    const cid = Number(row.character_id);
    if (!charImageIds.has(cid)) charImageIds.set(cid, new Set());
    charImageIds.get(cid)!.add(Number(row.image_id));
    if (row.content_hash) {
      if (!charImageHashes.has(cid)) charImageHashes.set(cid, new Set());
      charImageHashes.get(cid)!.add(String(row.content_hash));
    }
  }

  // Roll up banked per-version Buzz earned (compensation + generation tips, excluding cash)
  const earnedBuzzByVersion = new Map<string, number>();
  const earnedBuzzRows = db
    .prepare(
      `SELECT civitai_version_id, COALESCE(SUM(total_buzz), 0) AS total
       FROM civitai_buzz_compensation_daily
       WHERE account_type != 'cash_cents'
       GROUP BY civitai_version_id`
    )
    .all() as Array<{ civitai_version_id: string; total: number }>;
  for (const row of earnedBuzzRows) {
    const vid = String(row.civitai_version_id || '').trim();
    if (vid) earnedBuzzByVersion.set(vid, Math.max(0, Math.round(Number(row.total || 0))));
  }

  const enriched: CivitaiUploadedModelPerformanceItem[] = uploads.items.map((item) => {
    const localIds = new Set<number>(modelIdsByCivitaiId.get(item.civitaiId) || []);
    const versionIdSet = new Set<string>();
    for (const v of item.versions) {
      versionIdSet.add(String(v.versionId));
      if (v.alreadyLinkedModelId) localIds.add(Number(v.alreadyLinkedModelId));
      const matched = modelIdsByVersionId.get(String(v.versionId));
      if (matched) matched.forEach((id) => localIds.add(id));
    }

    let linkedCharacter: CivitaiUploadedModelPerformanceItem['linkedCharacter'] = null;
    for (const mid of localIds) {
      const ch = characterByModelId.get(mid);
      if (ch) {
        linkedCharacter = ch;
        break;
      }
    }

    // Aggregate separated photo reactions across matching published posts (deduplicated by postId)
    const seenPosts = new Set<number>();
    let photoReactionCount = 0;
    let photoCommentCount = 0;
    const chImgIds = linkedCharacter ? charImageIds.get(linkedCharacter.id) : undefined;
    const chImgHashes = linkedCharacter ? charImageHashes.get(linkedCharacter.id) : undefined;

    for (const post of publishedDrafts) {
      const postId = Number(post.civitai_post_id);
      if (!postId || seenPosts.has(postId)) continue;

      const matchesVersion =
        post.model_version_id !== null && versionIdSet.has(String(post.model_version_id));
      const matchesChar =
        Boolean(linkedCharacter) &&
        ((post.image_id !== null && Boolean(chImgIds?.has(Number(post.image_id)))) ||
          (Boolean(post.image_content_hash) && Boolean(chImgHashes?.has(String(post.image_content_hash)))));

      if (matchesVersion || matchesChar) {
        seenPosts.add(postId);
        photoReactionCount += Math.max(0, Number(post.reaction_count || 0));
        photoCommentCount += Math.max(0, Number(post.comment_count || 0));
      }
    }

    // Also include account-wide Civitai posts tagged with any of this model's version IDs (e.g. initial showcase posts)
    for (const acctPost of parsedAccountPosts) {
      if (!acctPost.postId || seenPosts.has(acctPost.postId)) continue;
      if (acctPost.versionIds.some((vid) => versionIdSet.has(vid))) {
        seenPosts.add(acctPost.postId);
        photoReactionCount += acctPost.reactionCount;
        photoCommentCount += acctPost.commentCount;
      }
    }

    let bankedBuzzEarned = 0;
    for (const vid of versionIdSet) {
      bankedBuzzEarned += earnedBuzzByVersion.get(vid) || 0;
    }

    return {
      civitaiId: item.civitaiId,
      name: item.name,
      type: item.type,
      civitaiUrl: item.civitaiUrl,
      previewUrl: item.previewUrl,
      publishedAt: item.publishedAt ?? null,
      linkedCharacter,
      localModelIds: Array.from(localIds),
      stats: {
        downloadCount: Math.max(0, Number(item.stats.downloadCount || 0)),
        thumbsUpCount: Math.max(0, Number(item.stats.thumbsUpCount || 0)),
        thumbsDownCount: Math.max(0, Number(item.stats.thumbsDownCount || 0)),
        collectedCount: Math.max(0, Number(item.stats.collectedCount || 0)),
        commentCount: Math.max(0, Number(item.stats.commentCount || 0)),
        tippedAmountCount: Math.max(0, Number(item.stats.tippedAmountCount || 0), bankedBuzzEarned),
        generationCount: Math.max(0, Number(item.stats.generationCount || 0)),
        photoReactionCount,
        photoCommentCount,
        publishedPostCount: seenPosts.size,
      },
      versions: item.versions.map((v) => ({
        versionId: v.versionId,
        versionName: v.versionName,
        baseModel: v.baseModel,
        civitaiUrl: v.civitaiUrl || item.civitaiUrl,
        downloadCount: Math.max(0, Number(v.downloadCount || 0)),
        thumbsUpCount: Math.max(0, Number(v.thumbsUpCount || 0)),
        thumbsDownCount: Math.max(0, Number(v.thumbsDownCount || 0)),
      })),
      firstTrackedAt: null,
      lastCapturedAt: null,
      snapshotCount: 0,
    };
  });

  // Persist deduplicated model and per-version snapshots locally for historical trend charts
  recordCivitaiModelMetricSnapshots(enriched, syncedAt);
  try {
    recordCivitaiModelVersionMetricSnapshots(enriched, syncedAt);
  } catch {
    // Keep parent model performance response resilient if version snapshot write fails
  }

  const metaRows = db
    .prepare(`
      SELECT
        civitai_model_id,
        MIN(captured_at) AS first_tracked_at,
        MAX(captured_at) AS last_captured_at,
        COUNT(*) AS snapshot_count
      FROM civitai_model_metric_snapshots
      GROUP BY civitai_model_id
    `)
    .all() as Array<{
    civitai_model_id: string;
    first_tracked_at: string | null;
    last_captured_at: string | null;
    snapshot_count: number;
  }>;

  const metaByModelId = new Map(metaRows.map((r) => [String(r.civitai_model_id), r]));
  for (const item of enriched) {
    const meta = metaByModelId.get(item.civitaiId);
    if (meta) {
      item.firstTrackedAt = meta.first_tracked_at;
      item.lastCapturedAt = meta.last_captured_at;
      item.snapshotCount = Number(meta.snapshot_count || 0);
    }
  }

  enriched.sort((a, b) => {
    const dlDiff = b.stats.downloadCount - a.stats.downloadCount;
    if (dlDiff !== 0) return dlDiff;
    const thumbsDiff = b.stats.thumbsUpCount - a.stats.thumbsUpCount;
    if (thumbsDiff !== 0) return thumbsDiff;
    const photoDiff = b.stats.photoReactionCount - a.stats.photoReactionCount;
    if (photoDiff !== 0) return photoDiff;
    return a.name.localeCompare(b.name);
  });

  return {
    hasCivitaiKey: uploads.hasCivitaiKey,
    username: uploads.username,
    syncedAt,
    items: enriched,
  };
}
