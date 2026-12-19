import type {
  CivitaiGrowthBucket,
  CivitaiGrowthMetricKey,
  CivitaiGrowthModelOverlaySeries,
  CivitaiPerformancePeriod,
} from '../../../shared/civitaiPerformanceTypes.ts';

export const OVERLAY_MODEL_COLORS = [
  {
    stroke: '#fb7185',
    dotClass: 'bg-rose-400',
    chipClass: 'border-rose-500/40 bg-rose-500/10 text-rose-200',
  },
  {
    stroke: '#22d3ee',
    dotClass: 'bg-cyan-400',
    chipClass: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200',
  },
  {
    stroke: '#a3e635',
    dotClass: 'bg-lime-400',
    chipClass: 'border-lime-500/40 bg-lime-500/10 text-lime-200',
  },
] as const;

export type CountMetricKey = Exclude<CivitaiGrowthMetricKey, 'leaderboard'>;
export type ValueMode = 'delta' | 'total';

export const PERIODS: Array<{ value: CivitaiPerformancePeriod; label: string }> = [
  { value: 'day', label: 'D' },
  { value: 'week', label: 'W' },
  { value: 'month', label: 'M' },
  { value: 'year', label: 'Y' },
];

export const GROWTH_METRIC_META: Record<
  CivitaiGrowthMetricKey,
  { label: string; color: string; dotClass: string; activeBgClass: string }
> = {
  leaderboard: {
    label: 'Leaderboard',
    color: '#fbbf24',
    dotClass: 'bg-amber-400',
    activeBgClass: 'border-amber-500/40 bg-amber-500/10 text-amber-200',
  },
  followers: {
    label: 'Followers',
    color: '#34d399',
    dotClass: 'bg-emerald-400',
    activeBgClass: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200',
  },
  downloads: {
    label: 'Downloads',
    color: '#818cf8',
    dotClass: 'bg-indigo-400',
    activeBgClass: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-200',
  },
  generations: {
    label: 'Generations',
    color: '#c084fc',
    dotClass: 'bg-purple-400',
    activeBgClass: 'border-purple-500/40 bg-purple-500/10 text-purple-200',
  },
  totalModels: {
    label: 'Total Models',
    color: '#38bdf8',
    dotClass: 'bg-sky-400',
    activeBgClass: 'border-sky-500/40 bg-sky-500/10 text-sky-200',
  },
};

export function formatCompact(val: number): string {
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toLocaleString();
}

export function getCreatorCountValue(
  bucket: CivitaiGrowthBucket,
  key: CountMetricKey,
  mode: ValueMode
): number | null {
  if (key === 'followers') return mode === 'delta' ? bucket.followersDelta : bucket.followersTotal;
  if (key === 'downloads') return mode === 'delta' ? bucket.downloadsDelta : bucket.downloadsTotal;
  if (key === 'generations') {
    return mode === 'delta' ? bucket.generationsDelta : bucket.generationsTotal;
  }
  return mode === 'delta' ? bucket.totalModelsDelta : bucket.totalModelsTotal;
}

/** Splits numeric point arrays into contiguous polyline segments so null gaps render cleanly. */
export function buildContiguousSegments(
  points: Array<{ x: number; y: number | null }>
): Array<Array<{ x: number; y: number }>> {
  const segments: Array<Array<{ x: number; y: number }>> = [];
  let current: Array<{ x: number; y: number }> = [];
  for (const pt of points) {
    if (pt.y === null) {
      if (current.length > 0) {
        segments.push(current);
        current = [];
      }
    } else {
      current.push({ x: pt.x, y: pt.y });
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

/** Computes SVG geometry, per-series count bounds, inverted rank bounds, ticks, and mappers. */
export function computeGrowthChartScales(params: {
  buckets: CivitaiGrowthBucket[];
  activeCountKeys: CountMetricKey[];
  modelOverlays: CivitaiGrowthModelOverlaySeries[];
  activeMode: ValueMode;
  showLeaderboard: boolean;
}) {
  const { buckets, activeCountKeys, modelOverlays, activeMode, showLeaderboard } = params;

  const width = 760;
  const height = 256;
  const padLeft = 50;
  const padRight = showLeaderboard ? 46 : 18;
  const padTop = 26;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const totalCountLines = activeCountKeys.length + modelOverlays.length;
  const useNormalizedCountScale = totalCountLines > 1;
  const singleCountSeriesId =
    !useNormalizedCountScale && totalCountLines === 1
      ? activeCountKeys[0] ?? `model:${modelOverlays[0]?.civitaiId}`
      : null;

  const computeRange = (vals: Array<number | null>) => {
    const nums = vals.filter((v): v is number => v !== null && Number.isFinite(v));
    if (nums.length === 0) return { min: 0, max: 1 };
    let min = Math.min(...nums);
    let max = Math.max(...nums);
    if (min > 0 && activeMode === 'delta') min = 0;
    if (min === max) {
      min = Math.min(0, min);
      max = max === 0 ? 1 : max * 1.15;
    }
    return { min, max };
  };

  const countSeriesBounds = new Map<string, { min: number; max: number }>();
  for (const key of activeCountKeys) {
    countSeriesBounds.set(
      key,
      computeRange(buckets.map((b) => getCreatorCountValue(b, key, activeMode)))
    );
  }
  for (const ov of modelOverlays) {
    countSeriesBounds.set(
      `model:${ov.civitaiId}`,
      computeRange(
        ov.points.map((p) => (activeMode === 'delta' ? p.downloadsDelta : p.downloadsTotal))
      )
    );
  }

  // Inverted leaderboard rank bounds (#1 / best at top, larger rank numbers lower)
  const positions = buckets
    .map((b) => b.leaderboardPosition)
    .filter((v): v is number => v !== null && v > 0);
  let leaderboardBounds = { minRank: 1, maxRank: 100 };
  if (positions.length > 0) {
    const minPos = Math.min(...positions);
    const maxPos = Math.max(...positions);
    if (minPos === maxPos) {
      leaderboardBounds = { minRank: Math.max(1, minPos - 5), maxRank: minPos + 5 };
    } else {
      const pad = Math.max(1, Math.round((maxPos - minPos) * 0.12));
      leaderboardBounds = { minRank: Math.max(1, minPos - pad), maxRank: maxPos + pad };
    }
  }

  const leftTicks = !singleCountSeriesId
    ? [0, 0.25, 0.5, 0.75, 1]
    : (() => {
        const b = countSeriesBounds.get(singleCountSeriesId) ?? { min: 0, max: 1 };
        return [0, 0.25, 0.5, 0.75, 1].map((r) => b.min + r * (b.max - b.min));
      })();

  const rightRankTicks = [0, 0.5, 1].map((r) =>
    Math.round(leaderboardBounds.minRank + r * (leaderboardBounds.maxRank - leaderboardBounds.minRank))
  );

  const xLabelIndices: number[] = [];
  if (buckets.length > 0 && buckets.length <= 7) {
    for (let i = 0; i < buckets.length; i++) xLabelIndices.push(i);
  } else if (buckets.length > 7) {
    const step = Math.ceil((buckets.length - 1) / 6);
    for (let i = 0; i < buckets.length; i += step) xLabelIndices.push(i);
    if (xLabelIndices[xLabelIndices.length - 1] !== buckets.length - 1) {
      xLabelIndices.push(buckets.length - 1);
    }
  }

  const getX = (idx: number): number => {
    if (buckets.length <= 1) return padLeft + plotW / 2;
    return padLeft + (idx / (buckets.length - 1)) * plotW;
  };

  const toCountY = (seriesId: string, val: number | null): number | null => {
    if (val === null || !Number.isFinite(val)) return null;
    const b = countSeriesBounds.get(seriesId) ?? { min: 0, max: 1 };
    const span = Math.max(1e-6, b.max - b.min);
    const ratio = (val - b.min) / span;
    return padTop + plotH - ratio * plotH;
  };

  const toRankY = (pos: number | null): number | null => {
    if (pos === null || pos <= 0) return null;
    const span = Math.max(1, leaderboardBounds.maxRank - leaderboardBounds.minRank);
    // Inverted: smaller rank (closer to #1) maps closer to padTop
    const ratio = (pos - leaderboardBounds.minRank) / span;
    return padTop + ratio * plotH;
  };

  return {
    width,
    height,
    padLeft,
    padRight,
    padTop,
    padBottom,
    plotW,
    plotH,
    useNormalizedCountScale,
    singleCountSeriesId,
    leftTicks,
    rightRankTicks,
    xLabelIndices,
    getX,
    toCountY,
    toRankY,
  };
}
