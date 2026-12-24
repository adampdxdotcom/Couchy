import { db } from '../../db.ts';
import {
  listMyCivitaiUploads,
  type CivitaiCreatorModelsDeps,
} from './civitaiCreatorModelsService.ts';
import { recordCivitaiModelVersionMetricSnapshots } from './civitaiTelemetrySnapshotsService.ts';
import { getCivitaiModelPostMarkers } from './civitaiModelPostMarkers.ts';
import { parseUtcMs } from './civitaiParseUtils.ts';
import type {
  CivitaiModelHistoryBucket,
  CivitaiModelPerformanceHistoryResponse,
  CivitaiPerformancePeriod,
  CivitaiUploadedModelPerformanceItem,
  CivitaiUploadedModelsPerformanceResponse,
} from '../../../shared/civitaiPerformanceTypes.ts';

const HEARTBEAT_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface MetricSnapshotInput {
  civitaiId: string;
  stats: CivitaiUploadedModelPerformanceItem['stats'];
}

interface SnapshotRow {
  id: number;
  civitai_model_id: string;
  captured_at: string;
  download_count: number;
  thumbs_up_count: number;
  thumbs_down_count: number;
  comment_count: number;
  collected_count: number;
  tipped_amount_count: number;
  generation_count: number;
  photo_reaction_count: number;
  photo_comment_count: number;
}

/**
 * Records deduplicated metric snapshots into `civitai_model_metric_snapshots`.
 * Inserts when no baseline exists, any tracked metric changed, or >= 6 hours elapsed.
 */
export function recordCivitaiModelMetricSnapshots(
  items: MetricSnapshotInput[],
  nowIso: string = new Date().toISOString()
): { insertedCount: number } {
  if (items.length === 0) return { insertedCount: 0 };

  const nowMs = parseUtcMs(nowIso) || Date.now();
  const selectLatest = db.prepare(`
    SELECT * FROM civitai_model_metric_snapshots
    WHERE civitai_model_id = ?
    ORDER BY captured_at DESC, id DESC
    LIMIT 1
  `);
  const insertStmt = db.prepare(`
    INSERT INTO civitai_model_metric_snapshots (
      civitai_model_id,
      captured_at,
      download_count,
      thumbs_up_count,
      thumbs_down_count,
      comment_count,
      collected_count,
      tipped_amount_count,
      generation_count,
      photo_reaction_count,
      photo_comment_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let insertedCount = 0;
  const tx = db.transaction((records: MetricSnapshotInput[]) => {
    for (const item of records) {
      const modelId = String(item.civitaiId || '').trim();
      if (!modelId) continue;

      const latest = selectLatest.get(modelId) as SnapshotRow | undefined;
      const s = item.stats;
      const changed =
        !latest ||
        Number(latest.download_count) !== s.downloadCount ||
        Number(latest.thumbs_up_count) !== s.thumbsUpCount ||
        Number(latest.thumbs_down_count) !== s.thumbsDownCount ||
        Number(latest.comment_count) !== s.commentCount ||
        Number(latest.collected_count) !== s.collectedCount ||
        Number(latest.tipped_amount_count) !== s.tippedAmountCount ||
        Number(latest.generation_count) !== s.generationCount ||
        Number(latest.photo_reaction_count) !== s.photoReactionCount ||
        Number(latest.photo_comment_count) !== s.photoCommentCount;

      const lastMs = latest ? parseUtcMs(latest.captured_at) : 0;
      const heartbeatDue = !latest || (lastMs > 0 && nowMs - lastMs >= HEARTBEAT_INTERVAL_MS);

      if (changed || heartbeatDue) {
        insertStmt.run(
          modelId,
          nowIso,
          s.downloadCount,
          s.thumbsUpCount,
          s.thumbsDownCount,
          s.commentCount,
          s.collectedCount,
          s.tippedAmountCount,
          s.generationCount,
          s.photoReactionCount,
          s.photoCommentCount
        );
        insertedCount += 1;
      }
    }
  });

  tx(items);
  return { insertedCount };
}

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

function getBucketInfo(tsMs: number, period: CivitaiPerformancePeriod): { key: string; label: string } {
  const d = new Date(tsMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mon = MONTH_SHORT[d.getUTCMonth()];

  if (period === 'day') {
    return { key: `${yyyy}-${mm}-${dd}T${hh}`, label: `${mon} ${d.getUTCDate()} ${hh}:00` };
  }
  if (period === 'year') {
    return { key: `${yyyy}-${mm}`, label: `${mon} ${yyyy}` };
  }
  return { key: `${yyyy}-${mm}-${dd}`, label: `${mon} ${d.getUTCDate()}` };
}

/**
 * Aggregates local SQLite metric snapshots for a single Civitai model into D/W/M/Y buckets
 * containing both cumulative totals and per-bucket growth deltas.
 */
export function getCivitaiModelPerformanceHistory(
  civitaiModelId: string,
  period: CivitaiPerformancePeriod,
  nowMs: number = Date.now()
): CivitaiModelPerformanceHistoryResponse {
  const modelId = String(civitaiModelId || '').trim();
  const rows = db
    .prepare(`
      SELECT * FROM civitai_model_metric_snapshots
      WHERE civitai_model_id = ?
      ORDER BY captured_at ASC, id ASC
    `)
    .all(modelId) as SnapshotRow[];

  const windowSpanMs: Record<CivitaiPerformancePeriod, number> = {
    day: 24 * 60 * 60 * 1000,
    week: 7 * 24 * 60 * 60 * 1000,
    month: 30 * 24 * 60 * 60 * 1000,
    year: 365 * 24 * 60 * 60 * 1000,
  };
  const windowStartMs = nowMs - windowSpanMs[period];
  const postMarkers = getCivitaiModelPostMarkers({
    civitaiModelId: modelId,
    windowStartMs,
    nowMs,
  });

  if (rows.length === 0) {
    return {
      civitaiModelId: modelId,
      period,
      firstTrackedAt: null,
      snapshotCount: 0,
      buckets: [],
      postMarkers,
    };
  }

  let baselineBeforeWindow: SnapshotRow | null = null;
  const inWindow: Array<{ row: SnapshotRow; tsMs: number }> = [];

  for (const row of rows) {
    const tsMs = parseUtcMs(row.captured_at);
    if (!tsMs || tsMs > nowMs) continue;
    if (tsMs < windowStartMs) {
      baselineBeforeWindow = row;
    } else {
      inWindow.push({ row, tsMs });
    }
  }

  // If tracking exists only prior to this window, surface the latest baseline as current point
  if (inWindow.length === 0 && baselineBeforeWindow) {
    const baseMs = parseUtcMs(baselineBeforeWindow.captured_at) || nowMs;
    const { key, label } = getBucketInfo(baseMs, period);
    return {
      civitaiModelId: modelId,
      period,
      firstTrackedAt: rows[0].captured_at,
      snapshotCount: rows.length,
      buckets: [
        {
          bucketKey: key,
          label,
          capturedAt: baselineBeforeWindow.captured_at,
          downloadsTotal: Number(baselineBeforeWindow.download_count || 0),
          downloadsDelta: 0,
          thumbsUpTotal: Number(baselineBeforeWindow.thumbs_up_count || 0),
          thumbsUpDelta: 0,
          photoReactionsTotal: Number(baselineBeforeWindow.photo_reaction_count || 0),
          photoReactionsDelta: 0,
        },
      ],
      postMarkers,
    };
  }

  // Group in-window snapshots into ordered buckets keeping first & last snapshot per bucket
  const grouped = new Map<string, { label: string; first: SnapshotRow; last: SnapshotRow }>();
  for (const entry of inWindow) {
    const { key, label } = getBucketInfo(entry.tsMs, period);
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, { label, first: entry.row, last: entry.row });
    } else {
      existing.last = entry.row;
    }
  }

  const buckets: CivitaiModelHistoryBucket[] = [];
  let prevEnd: SnapshotRow | null = baselineBeforeWindow;

  for (const [bucketKey, group] of grouped.entries()) {
    const ref = prevEnd ?? group.first;
    const downloadsTotal = Number(group.last.download_count || 0);
    const thumbsUpTotal = Number(group.last.thumbs_up_count || 0);
    const photoReactionsTotal = Number(group.last.photo_reaction_count || 0);

    buckets.push({
      bucketKey,
      label: group.label,
      capturedAt: group.last.captured_at,
      downloadsTotal,
      downloadsDelta: Math.max(0, downloadsTotal - Number(ref.download_count || 0)),
      thumbsUpTotal,
      thumbsUpDelta: Math.max(0, thumbsUpTotal - Number(ref.thumbs_up_count || 0)),
      photoReactionsTotal,
      photoReactionsDelta: Math.max(0, photoReactionsTotal - Number(ref.photo_reaction_count || 0)),
    });

    prevEnd = group.last;
  }

  return {
    civitaiModelId: modelId,
    period,
    firstTrackedAt: rows[0].captured_at,
    snapshotCount: rows.length,
    buckets,
    postMarkers,
  };
}
