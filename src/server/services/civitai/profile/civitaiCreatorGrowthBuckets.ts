import { parseUtcMs } from '../core/civitaiParseUtils.ts';
import type {
  CreatorSnapshotRow,
  LeaderboardSnapshotRow,
  ModelSnapshotRow,
} from './civitaiCreatorGrowthSnapshots.ts';
import type {
  CivitaiGrowthBucket,
  CivitaiGrowthModelOverlaySeries,
  CivitaiPerformancePeriod,
  CivitaiUploadedModelPerformanceItem,
} from '../../../../shared/civitaiPerformanceTypes.ts';

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export type CreatorBucketEntry = {
  label: string;
  first: CreatorSnapshotRow;
  last: CreatorSnapshotRow;
};

export type BoardBucketEntry = {
  label: string;
  last: LeaderboardSnapshotRow;
};

export type OverlayModelState = {
  baseline: ModelSnapshotRow | null;
  byBucket: Map<string, { label: string; first: ModelSnapshotRow; last: ModelSnapshotRow }>;
};

/** Maps a UTC timestamp into its aligned D/W/M/Y bucket key and short display label. */
export function getGrowthBucketInfo(
  tsMs: number,
  period: CivitaiPerformancePeriod
): { key: string; label: string } {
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

/** Partitions creator snapshots into the latest pre-window baseline and in-window bucket groups. */
export function partitionCreatorSnapshots(
  rows: CreatorSnapshotRow[],
  windowStartMs: number,
  nowMs: number,
  period: CivitaiPerformancePeriod
): { baseline: CreatorSnapshotRow | null; byBucket: Map<string, CreatorBucketEntry> } {
  let baseline: CreatorSnapshotRow | null = null;
  const byBucket = new Map<string, CreatorBucketEntry>();
  for (const row of rows) {
    const tsMs = parseUtcMs(row.captured_at);
    if (!tsMs || tsMs > nowMs) continue;
    if (tsMs < windowStartMs) {
      baseline = row;
    } else {
      const { key, label } = getGrowthBucketInfo(tsMs, period);
      const existing = byBucket.get(key);
      if (!existing) byBucket.set(key, { label, first: row, last: row });
      else existing.last = row;
    }
  }
  return { baseline, byBucket };
}

/** Partitions leaderboard snapshots without carrying forward across unranked gaps. */
export function partitionBoardSnapshots(
  rows: LeaderboardSnapshotRow[],
  windowStartMs: number,
  nowMs: number,
  period: CivitaiPerformancePeriod
): { baseline: LeaderboardSnapshotRow | null; byBucket: Map<string, BoardBucketEntry> } {
  let baseline: LeaderboardSnapshotRow | null = null;
  const byBucket = new Map<string, BoardBucketEntry>();
  for (const row of rows) {
    const tsMs = parseUtcMs(row.captured_at);
    if (!tsMs || tsMs > nowMs) continue;
    if (tsMs < windowStartMs) {
      baseline = row;
    } else {
      const { key, label } = getGrowthBucketInfo(tsMs, period);
      byBucket.set(key, { label, last: row });
    }
  }
  return { baseline, byBucket };
}

/** Partitions per-model overlay snapshots into baselines and in-window bucket groups. */
export function partitionOverlaySnapshots(
  overlayIds: string[],
  overlayRowsByModel: Map<string, ModelSnapshotRow[]>,
  windowStartMs: number,
  nowMs: number,
  period: CivitaiPerformancePeriod
): Map<string, OverlayModelState> {
  const overlayState = new Map<string, OverlayModelState>();
  for (const modelId of overlayIds) {
    let baseline: ModelSnapshotRow | null = null;
    const byBucket = new Map<
      string,
      { label: string; first: ModelSnapshotRow; last: ModelSnapshotRow }
    >();
    for (const row of overlayRowsByModel.get(modelId) || []) {
      const tsMs = parseUtcMs(row.captured_at);
      if (!tsMs || tsMs > nowMs) continue;
      if (tsMs < windowStartMs) {
        baseline = row;
      } else {
        const { key, label } = getGrowthBucketInfo(tsMs, period);
        const existing = byBucket.get(key);
        if (!existing) byBucket.set(key, { label, first: row, last: row });
        else existing.last = row;
      }
    }
    overlayState.set(modelId, { baseline, byBucket });
  }
  return overlayState;
}

/** Walks the unified timeline keys to build aligned creator and leaderboard growth buckets. */
export function buildAlignedGrowthBuckets(params: {
  sortedKeys: string[];
  allBucketMeta: Map<string, { label: string; capturedAt: string }>;
  creatorByBucket: Map<string, CreatorBucketEntry>;
  boardByBucket: Map<string, BoardBucketEntry>;
  creatorBaseline: CreatorSnapshotRow | null;
  boardBaseline: LeaderboardSnapshotRow | null;
}): CivitaiGrowthBucket[] {
  const { sortedKeys, allBucketMeta, creatorByBucket, boardByBucket } = params;
  const buckets: CivitaiGrowthBucket[] = [];
  let prevCreator: CreatorSnapshotRow | null = params.creatorBaseline;
  let prevBoardPos: number | null = params.boardBaseline ? Number(params.boardBaseline.position) : null;

  for (const key of sortedKeys) {
    const meta = allBucketMeta.get(key)!;
    const cGroup = creatorByBucket.get(key);
    const bGroup = boardByBucket.get(key);

    let followersTotal: number | null = null;
    let followersDelta: number | null = null;
    let downloadsTotal: number | null = null;
    let downloadsDelta: number | null = null;
    let generationsTotal: number | null = null;
    let generationsDelta: number | null = null;
    let totalModelsTotal: number | null = null;
    let totalModelsDelta: number | null = null;

    if (cGroup) {
      const ref = prevCreator ?? cGroup.first;
      followersTotal = Number(cGroup.last.follower_count || 0);
      downloadsTotal = Number(cGroup.last.download_count || 0);
      generationsTotal = Number(cGroup.last.generation_count || 0);
      totalModelsTotal = Number(cGroup.last.upload_count || 0);

      // Followers and total models can legitimately fluctuate slightly, while downloads/generations are monotonic
      followersDelta = followersTotal - Number(ref.follower_count || 0);
      downloadsDelta = Math.max(0, downloadsTotal - Number(ref.download_count || 0));
      generationsDelta = Math.max(0, generationsTotal - Number(ref.generation_count || 0));
      totalModelsDelta = totalModelsTotal - Number(ref.upload_count || 0);
      prevCreator = cGroup.last;
    } else if (prevCreator) {
      // Carry forward cumulative creator totals across buckets introduced by leaderboard/release events
      followersTotal = Number(prevCreator.follower_count || 0);
      downloadsTotal = Number(prevCreator.download_count || 0);
      generationsTotal = Number(prevCreator.generation_count || 0);
      totalModelsTotal = Number(prevCreator.upload_count || 0);
      followersDelta = 0;
      downloadsDelta = 0;
      generationsDelta = 0;
      totalModelsDelta = 0;
    }

    let leaderboardPosition: number | null = null;
    let leaderboardDelta: number | null = null;
    if (bGroup) {
      leaderboardPosition = Number(bGroup.last.position);
      leaderboardDelta = prevBoardPos !== null ? prevBoardPos - leaderboardPosition : 0;
      prevBoardPos = leaderboardPosition;
    }

    buckets.push({
      bucketKey: key,
      label: meta.label,
      capturedAt: meta.capturedAt,
      followersTotal,
      followersDelta,
      downloadsTotal,
      downloadsDelta,
      generationsTotal,
      generationsDelta,
      totalModelsTotal,
      totalModelsDelta,
      leaderboardPosition,
      leaderboardDelta,
    });
  }

  return buckets;
}

/** Builds aligned per-model download overlay series across the unified sorted timeline keys. */
export function buildModelOverlaySeries(
  overlayIds: string[],
  overlayState: Map<string, OverlayModelState>,
  modelById: Map<string, CivitaiUploadedModelPerformanceItem>,
  sortedKeys: string[]
): CivitaiGrowthModelOverlaySeries[] {
  return overlayIds.map((modelId) => {
    const st = overlayState.get(modelId)!;
    const meta = modelById.get(modelId);
    let prevRow: ModelSnapshotRow | null = st.baseline;
    const points = sortedKeys.map((key) => {
      const mGroup = st.byBucket.get(key);
      if (mGroup) {
        const ref = prevRow ?? mGroup.first;
        const total = Number(mGroup.last.download_count || 0);
        const delta = Math.max(0, total - Number(ref.download_count || 0));
        prevRow = mGroup.last;
        return { bucketKey: key, downloadsTotal: total, downloadsDelta: delta };
      }
      if (prevRow) {
        return {
          bucketKey: key,
          downloadsTotal: Number(prevRow.download_count || 0),
          downloadsDelta: 0,
        };
      }
      return { bucketKey: key, downloadsTotal: null, downloadsDelta: null };
    });

    return {
      civitaiId: modelId,
      name: meta?.name || `Model #${modelId}`,
      publishedAt: meta?.publishedAt ?? null,
      previewUrl: meta?.previewUrl ?? null,
      downloadCount:
        meta?.stats.downloadCount ?? (prevRow ? Number(prevRow.download_count || 0) : 0),
      points,
    };
  });
}
