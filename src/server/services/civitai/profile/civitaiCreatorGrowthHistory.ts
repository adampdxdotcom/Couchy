import { db } from '../../../db.ts';
import { parseUtcMs } from '../core/civitaiParseUtils.ts';
import {
  listTrackedCivitaiLeaderboards,
  type CreatorSnapshotRow,
  type LeaderboardSnapshotRow,
  type ModelSnapshotRow,
} from './civitaiCreatorGrowthSnapshots.ts';
import {
  buildAlignedGrowthBuckets,
  buildModelOverlaySeries,
  getGrowthBucketInfo,
  partitionBoardSnapshots,
  partitionCreatorSnapshots,
  partitionOverlaySnapshots,
} from './civitaiCreatorGrowthBuckets.ts';
import type {
  CivitaiCreatorGrowthResponse,
  CivitaiGrowthAvailableModel,
  CivitaiGrowthModelReleaseMarker,
  CivitaiPerformancePeriod,
  CivitaiUploadedModelPerformanceItem,
} from '../../../../shared/civitaiPerformanceTypes.ts';

export const MAX_GROWTH_OVERLAY_MODELS = 3;

const WINDOW_SPAN_MS: Record<CivitaiPerformancePeriod, number> = {
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  month: 30 * 24 * 60 * 60 * 1000,
  year: 365 * 24 * 60 * 60 * 1000,
};

/**
 * Aggregates creator metrics, selected leaderboard history, release drop markers,
 * and up to 3 overlaid model download curves into aligned D/W/M/Y buckets.
 */
export function getCivitaiCreatorGrowthHistory(options: {
  hasCivitaiKey: boolean;
  username: string | null;
  period: CivitaiPerformancePeriod;
  leaderboardKey?: string | null;
  overlayModelIds?: string[];
  models?: CivitaiUploadedModelPerformanceItem[];
  nowMs?: number;
}): CivitaiCreatorGrowthResponse {
  const nowMs = options.nowMs ?? Date.now();
  const syncedAt = new Date(nowMs).toISOString();
  const period = options.period;
  const windowStartMs = nowMs - WINDOW_SPAN_MS[period];

  const creatorRows = db
    .prepare(`SELECT * FROM civitai_creator_metric_snapshots ORDER BY captured_at ASC, id ASC`)
    .all() as CreatorSnapshotRow[];

  const leaderboards = listTrackedCivitaiLeaderboards();
  const requestedBoardKey = (options.leaderboardKey || '').trim();
  const selectedBoard =
    leaderboards.find((b) => b.key === requestedBoardKey) ?? leaderboards[0] ?? null;
  const selectedLeaderboardKey = selectedBoard?.key ?? null;

  const boardRows: LeaderboardSnapshotRow[] = selectedBoard
    ? (db
        .prepare(
          `SELECT * FROM civitai_leaderboard_snapshots
           WHERE domain = ? AND leaderboard_id = ?
           ORDER BY captured_at ASC, id ASC`
        )
        .all(selectedBoard.domain, selectedBoard.leaderboardId) as LeaderboardSnapshotRow[])
    : [];

  const totalBoardSnapshotsRow = db
    .prepare(`SELECT COUNT(*) AS c FROM civitai_leaderboard_snapshots`)
    .get() as { c: number } | undefined;

  // Normalize & cap model overlays at MAX_GROWTH_OVERLAY_MODELS (3)
  const models = options.models ?? [];
  const modelById = new Map(models.map((m) => [String(m.civitaiId), m]));
  const overlayIds: string[] = [];
  for (const rawId of options.overlayModelIds ?? []) {
    const clean = String(rawId || '').trim();
    if (!clean || overlayIds.includes(clean)) continue;
    overlayIds.push(clean);
    if (overlayIds.length >= MAX_GROWTH_OVERLAY_MODELS) break;
  }

  // Load model snapshots for requested overlays
  const overlayRowsByModel = new Map<string, ModelSnapshotRow[]>();
  const selectModelRows = db.prepare(
    `SELECT id, civitai_model_id, captured_at, download_count
     FROM civitai_model_metric_snapshots
     WHERE civitai_model_id = ?
     ORDER BY captured_at ASC, id ASC`
  );
  for (const modelId of overlayIds) {
    overlayRowsByModel.set(modelId, selectModelRows.all(modelId) as ModelSnapshotRow[]);
  }

  const creatorPart = partitionCreatorSnapshots(creatorRows, windowStartMs, nowMs, period);
  let creatorBaseline = creatorPart.baseline;
  const creatorByBucket = creatorPart.byBucket;

  const boardPart = partitionBoardSnapshots(boardRows, windowStartMs, nowMs, period);
  let boardBaseline = boardPart.baseline;
  const boardByBucket = boardPart.byBucket;

  const overlayState = partitionOverlaySnapshots(
    overlayIds,
    overlayRowsByModel,
    windowStartMs,
    nowMs,
    period
  );

  // Collect unified timeline bucket keys across creator, leaderboard, overlays, and in-window release drops
  const allBucketMeta = new Map<string, { label: string; capturedAt: string }>();
  const registerBucket = (key: string, label: string, capturedAt: string) => {
    const existing = allBucketMeta.get(key);
    if (!existing || capturedAt > existing.capturedAt) {
      allBucketMeta.set(key, { label, capturedAt });
    }
  };

  for (const [k, g] of creatorByBucket.entries()) registerBucket(k, g.label, g.last.captured_at);
  for (const [k, g] of boardByBucket.entries()) registerBucket(k, g.label, g.last.captured_at);
  for (const st of overlayState.values()) {
    for (const [k, g] of st.byBucket.entries()) registerBucket(k, g.label, g.last.captured_at);
  }

  // Include release markers that fall within the active window when we have at least some tracked history
  const hasAnyHistory =
    creatorRows.length > 0 ||
    boardRows.length > 0 ||
    Array.from(overlayRowsByModel.values()).some((r) => r.length > 0);

  const releaseMarkers: CivitaiGrowthModelReleaseMarker[] = [];
  for (const m of models) {
    const pubIso = m.publishedAt || null;
    if (!pubIso) continue;
    const pubMs = parseUtcMs(pubIso);
    if (!pubMs || pubMs < windowStartMs || pubMs > nowMs) continue;
    const { key, label } = getGrowthBucketInfo(pubMs, period);
    releaseMarkers.push({
      civitaiId: m.civitaiId,
      name: m.name,
      publishedAt: pubIso,
      bucketKey: key,
      previewUrl: m.previewUrl,
      civitaiUrl: m.civitaiUrl,
      downloadCount: m.stats.downloadCount,
      linkedCharacterName: m.linkedCharacter?.name ?? null,
    });
    if (hasAnyHistory) {
      registerBucket(key, label, pubIso);
    }
  }
  releaseMarkers.sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));

  // If no in-window snapshots exist yet, surface the latest pre-window baseline so the user still sees a starting point
  if (allBucketMeta.size === 0 && (creatorBaseline || boardBaseline)) {
    const baseIso = creatorBaseline?.captured_at || boardBaseline!.captured_at;
    const baseMs = parseUtcMs(baseIso) || nowMs;
    const { key, label } = getGrowthBucketInfo(baseMs, period);
    registerBucket(key, label, baseIso);
    if (creatorBaseline) {
      creatorByBucket.set(key, { label, first: creatorBaseline, last: creatorBaseline });
      creatorBaseline = null;
    }
    if (boardBaseline) {
      boardByBucket.set(key, { label, last: boardBaseline });
      boardBaseline = null;
    }
  }

  const sortedKeys = Array.from(allBucketMeta.keys()).sort((a, b) => a.localeCompare(b));
  const buckets = buildAlignedGrowthBuckets({
    sortedKeys,
    allBucketMeta,
    creatorByBucket,
    boardByBucket,
    creatorBaseline,
    boardBaseline,
  });
  const modelOverlays = buildModelOverlaySeries(overlayIds, overlayState, modelById, sortedKeys);

  // Compute summary KPI cards & period deltas
  const latestCreator = creatorRows.length > 0 ? creatorRows[creatorRows.length - 1] : null;
  const firstInWindowCreator =
    creatorBaseline ??
    (sortedKeys.length > 0
      ? creatorByBucket.get(sortedKeys.find((k) => creatorByBucket.has(k)) || '')?.first ?? null
      : null);

  const firstBoardInWindow =
    boardBaseline ??
    (sortedKeys.length > 0
      ? boardByBucket.get(sortedKeys.find((k) => boardByBucket.has(k)) || '')?.last ?? null
      : null);
  const latestBoardRow = boardRows.length > 0 ? boardRows[boardRows.length - 1] : null;

  const firstTrackedCandidates = [
    creatorRows[0]?.captured_at ?? null,
    boardRows[0]?.captured_at ?? null,
  ].filter((v): v is string => Boolean(v));
  firstTrackedCandidates.sort();

  const availableModels: CivitaiGrowthAvailableModel[] = models.map((m) => ({
    civitaiId: m.civitaiId,
    name: m.name,
    type: m.type,
    publishedAt: m.publishedAt ?? null,
    previewUrl: m.previewUrl,
    civitaiUrl: m.civitaiUrl,
    downloadCount: m.stats.downloadCount,
    linkedCharacterName: m.linkedCharacter?.name ?? null,
    snapshotCount: m.snapshotCount,
  }));

  return {
    hasCivitaiKey: options.hasCivitaiKey,
    username: options.username,
    period,
    syncedAt,
    firstTrackedAt: firstTrackedCandidates[0] ?? null,
    creatorSnapshotCount: creatorRows.length,
    leaderboardSnapshotCount: Number(totalBoardSnapshotsRow?.c || 0),
    selectedLeaderboardKey,
    leaderboards,
    summary: {
      followers: latestCreator ? Number(latestCreator.follower_count) : null,
      followersPeriodDelta:
        latestCreator && firstInWindowCreator
          ? Number(latestCreator.follower_count) - Number(firstInWindowCreator.follower_count)
          : null,
      downloads: latestCreator ? Number(latestCreator.download_count) : null,
      downloadsPeriodDelta:
        latestCreator && firstInWindowCreator
          ? Math.max(
              0,
              Number(latestCreator.download_count) - Number(firstInWindowCreator.download_count)
            )
          : null,
      generations: latestCreator ? Number(latestCreator.generation_count) : null,
      generationsPeriodDelta:
        latestCreator && firstInWindowCreator
          ? Math.max(
              0,
              Number(latestCreator.generation_count) -
                Number(firstInWindowCreator.generation_count)
            )
          : null,
      totalModels: latestCreator ? Number(latestCreator.upload_count) : null,
      totalModelsPeriodDelta:
        latestCreator && firstInWindowCreator
          ? Number(latestCreator.upload_count) - Number(firstInWindowCreator.upload_count)
          : null,
      leaderboardPosition: latestBoardRow ? Number(latestBoardRow.position) : null,
      leaderboardPeriodDelta:
        latestBoardRow && firstBoardInWindow
          ? Number(firstBoardInWindow.position) - Number(latestBoardRow.position)
          : null,
      leaderboardTitle: selectedBoard?.title ?? null,
      leaderboardDomain: selectedBoard?.domain ?? null,
    },
    buckets,
    releaseMarkers,
    modelOverlays,
    availableModels,
  };
}
