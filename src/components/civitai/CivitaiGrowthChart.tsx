import React, { useMemo, useState } from 'react';
import { Flag, Loader2, Trophy } from 'lucide-react';
import type {
  CivitaiCreatorGrowthResponse,
  CivitaiGrowthBucket,
  CivitaiGrowthMetricKey,
  CivitaiGrowthModelReleaseMarker,
  CivitaiPerformancePeriod,
} from '../../shared/civitaiPerformanceTypes.ts';

export const OVERLAY_MODEL_COLORS = [
  { stroke: '#fb7185', dotClass: 'bg-rose-400', chipClass: 'border-rose-500/40 bg-rose-500/10 text-rose-200' },
  { stroke: '#22d3ee', dotClass: 'bg-cyan-400', chipClass: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200' },
  { stroke: '#a3e635', dotClass: 'bg-lime-400', chipClass: 'border-lime-500/40 bg-lime-500/10 text-lime-200' },
] as const;

type CountMetricKey = Exclude<CivitaiGrowthMetricKey, 'leaderboard'>;
type ValueMode = 'delta' | 'total';

const PERIODS: Array<{ value: CivitaiPerformancePeriod; label: string }> = [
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

function formatCompact(val: number): string {
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toLocaleString();
}

function getCreatorCountValue(
  bucket: CivitaiGrowthBucket,
  key: CountMetricKey,
  mode: ValueMode
): number | null {
  if (key === 'followers') return mode === 'delta' ? bucket.followersDelta : bucket.followersTotal;
  if (key === 'downloads') return mode === 'delta' ? bucket.downloadsDelta : bucket.downloadsTotal;
  if (key === 'generations') return mode === 'delta' ? bucket.generationsDelta : bucket.generationsTotal;
  return mode === 'delta' ? bucket.totalModelsDelta : bucket.totalModelsTotal;
}

/** Splits numeric point arrays into contiguous polyline segments so null gaps render cleanly. */
function buildContiguousSegments(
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

interface CivitaiGrowthChartProps {
  data: CivitaiCreatorGrowthResponse | null;
  isLoading: boolean;
  period: CivitaiPerformancePeriod;
  onChangePeriod: (period: CivitaiPerformancePeriod) => void;
  visibleMetrics: Record<CivitaiGrowthMetricKey, boolean>;
  onToggleMetric: (key: CivitaiGrowthMetricKey) => void;
  selectedLeaderboardKey: string | null;
  onSelectLeaderboardKey: (key: string) => void;
  showReleaseMarkers: boolean;
  onToggleReleaseMarkers: () => void;
  overlayModelIds: string[];
  onToggleOverlayModel: (civitaiId: string) => void;
}

/**
 * Multi-metric Creator Growth & Leaderboard SVG chart supporting inverted rank placement,
 * adaptive Y-axis normalization, model release drop markers, and up to 3 model download overlays.
 */
export const CivitaiGrowthChart: React.FC<CivitaiGrowthChartProps> = ({
  data,
  isLoading,
  period,
  onChangePeriod,
  visibleMetrics,
  onToggleMetric,
  selectedLeaderboardKey,
  onSelectLeaderboardKey,
  showReleaseMarkers,
  onToggleReleaseMarkers,
  overlayModelIds,
  onToggleOverlayModel,
}) => {
  const [modeOverride, setModeOverride] = useState<ValueMode | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const buckets = data?.buckets ?? [];
  const activeMode: ValueMode = modeOverride ?? (buckets.length > 1 ? 'delta' : 'total');
  const activeCountKeys = (['followers', 'downloads', 'generations', 'totalModels'] as CountMetricKey[]).filter(
    (k) => visibleMetrics[k]
  );
  const showLeaderboard = Boolean(visibleMetrics.leaderboard && data?.leaderboards.length);
  const modelOverlays = data?.modelOverlays ?? [];

  const totalCountLines = activeCountKeys.length + modelOverlays.length;
  const useNormalizedCountScale = totalCountLines > 1;

  // Map release markers by bucketKey for fast rendering & hover tooltips
  const markersByBucketKey = useMemo(() => {
    const map = new Map<string, CivitaiGrowthModelReleaseMarker[]>();
    for (const marker of data?.releaseMarkers ?? []) {
      const list = map.get(marker.bucketKey) ?? [];
      list.push(marker);
      map.set(marker.bucketKey, list);
    }
    return map;
  }, [data?.releaseMarkers]);

  // SVG geometry
  const width = 760;
  const height = 256;
  const padLeft = 50;
  const padRight = showLeaderboard ? 46 : 18;
  const padTop = 26;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const getX = (idx: number): number => {
    if (buckets.length <= 1) return padLeft + plotW / 2;
    return padLeft + (idx / (buckets.length - 1)) * plotW;
  };

  // Compute per-series min/max bounds for count metrics & model download overlays
  const countSeriesBounds = useMemo(() => {
    const bounds = new Map<string, { min: number; max: number }>();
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

    for (const key of activeCountKeys) {
      bounds.set(
        key,
        computeRange(buckets.map((b) => getCreatorCountValue(b, key, activeMode)))
      );
    }
    for (const ov of modelOverlays) {
      bounds.set(
        `model:${ov.civitaiId}`,
        computeRange(
          ov.points.map((p) => (activeMode === 'delta' ? p.downloadsDelta : p.downloadsTotal))
        )
      );
    }
    return bounds;
  }, [activeCountKeys, activeMode, buckets, modelOverlays]);

  const toCountY = (seriesId: string, val: number | null): number | null => {
    if (val === null || !Number.isFinite(val)) return null;
    const b = countSeriesBounds.get(seriesId) ?? { min: 0, max: 1 };
    const span = Math.max(1e-6, b.max - b.min);
    const ratio = (val - b.min) / span;
    return padTop + plotH - ratio * plotH;
  };

  // Compute inverted leaderboard rank bounds (#1 / best at top, larger rank numbers lower)
  const leaderboardBounds = useMemo(() => {
    const positions = buckets
      .map((b) => b.leaderboardPosition)
      .filter((v): v is number => v !== null && v > 0);
    if (positions.length === 0) return { minRank: 1, maxRank: 100 };
    const minPos = Math.min(...positions);
    const maxPos = Math.max(...positions);
    if (minPos === maxPos) {
      const best = Math.max(1, minPos - 5);
      const worst = minPos + 5;
      return { minRank: best, maxRank: worst };
    }
    const pad = Math.max(1, Math.round((maxPos - minPos) * 0.12));
    return { minRank: Math.max(1, minPos - pad), maxRank: maxPos + pad };
  }, [buckets]);

  const toRankY = (pos: number | null): number | null => {
    if (pos === null || pos <= 0) return null;
    const span = Math.max(1, leaderboardBounds.maxRank - leaderboardBounds.minRank);
    // Inverted: smaller rank (closer to #1) maps closer to padTop
    const ratio = (pos - leaderboardBounds.minRank) / span;
    return padTop + ratio * plotH;
  };

  const singleCountSeriesId =
    !useNormalizedCountScale && totalCountLines === 1
      ? activeCountKeys[0] ?? `model:${modelOverlays[0]?.civitaiId}`
      : null;

  const leftTicks = useMemo(() => {
    if (!singleCountSeriesId) return [0, 0.25, 0.5, 0.75, 1];
    const b = countSeriesBounds.get(singleCountSeriesId) ?? { min: 0, max: 1 };
    return [0, 0.25, 0.5, 0.75, 1].map((r) => b.min + r * (b.max - b.min));
  }, [countSeriesBounds, singleCountSeriesId]);

  const rightRankTicks = useMemo(() => {
    const { minRank, maxRank } = leaderboardBounds;
    return [0, 0.5, 1].map((r) => Math.round(minRank + r * (maxRank - minRank)));
  }, [leaderboardBounds]);

  const xLabelIndices = useMemo(() => {
    if (buckets.length === 0) return [];
    if (buckets.length <= 7) return buckets.map((_, i) => i);
    const step = Math.ceil((buckets.length - 1) / 6);
    const idxs: number[] = [];
    for (let i = 0; i < buckets.length; i += step) idxs.push(i);
    if (idxs[idxs.length - 1] !== buckets.length - 1) idxs.push(buckets.length - 1);
    return idxs;
  }, [buckets]);

  const hoveredBucket = hoveredIdx !== null ? buckets[hoveredIdx] ?? null : null;
  const hoveredMarkers = hoveredBucket
    ? markersByBucketKey.get(hoveredBucket.bucketKey) ?? []
    : [];

  return (
    <div className="rounded-xl bg-zinc-900 border border-zinc-800 p-4 space-y-3">
      {/* Row 1: Title, D/W/M/Y period tabs, Growth/Total switch, Drop markers toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
            Growth Over Time
          </span>
          {useNormalizedCountScale && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400">
              Relative scale · exact values on hover
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleReleaseMarkers}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
              showReleaseMarkers
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                : 'border-zinc-800 bg-zinc-950/60 text-zinc-500 hover:text-zinc-300'
            }`}
            title="Show vertical markers where your models published on Civitai"
          >
            <Flag className="w-3 h-3" />
            <span>Drop Markers</span>
            {data && data.releaseMarkers.length > 0 && (
              <span className="text-[10px] opacity-80">({data.releaseMarkers.length})</span>
            )}
          </button>

          <div className="inline-flex rounded-lg bg-zinc-950 border border-zinc-800 p-0.5">
            <button
              type="button"
              onClick={() => setModeOverride('delta')}
              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                activeMode === 'delta'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Growth (+)
            </button>
            <button
              type="button"
              onClick={() => setModeOverride('total')}
              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                activeMode === 'total'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Total
            </button>
          </div>

          <div className="inline-flex rounded-lg bg-zinc-950 border border-zinc-800 p-0.5">
            {PERIODS.map((p) => (
              <button
                key={p.value}
                type="button"
                onClick={() => onChangePeriod(p.value)}
                className={`px-2 py-0.5 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                  period === p.value
                    ? 'bg-indigo-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Row 2: Metric Toggle Chips + Leaderboard Selector */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(Object.keys(GROWTH_METRIC_META) as CivitaiGrowthMetricKey[]).map((key) => {
          const meta = GROWTH_METRIC_META[key];
          const active = visibleMetrics[key];
          const isBoardDisabled = key === 'leaderboard' && (!data || data.leaderboards.length === 0);
          return (
            <button
              key={key}
              type="button"
              disabled={isBoardDisabled}
              onClick={() => onToggleMetric(key)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors ${
                isBoardDisabled
                  ? 'border-zinc-800/70 bg-zinc-950/40 text-zinc-600 cursor-not-allowed'
                  : active
                    ? `${meta.activeBgClass} cursor-pointer`
                    : 'border-zinc-800 bg-zinc-950/60 text-zinc-500 hover:text-zinc-300 cursor-pointer'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${active && !isBoardDisabled ? meta.dotClass : 'bg-zinc-600'}`}
              />
              <span>{meta.label}</span>
            </button>
          );
        })}

        {data && data.leaderboards.length > 0 && visibleMetrics.leaderboard && (
          <div className="inline-flex items-center gap-1.5 ml-1 pl-2 border-l border-zinc-800">
            <Trophy className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <select
              value={selectedLeaderboardKey || data.selectedLeaderboardKey || ''}
              onChange={(e) => onSelectLeaderboardKey(e.target.value)}
              aria-label="Select leaderboard"
              className="bg-zinc-950 border border-zinc-800 rounded-md px-2 py-1 text-[11px] text-zinc-200 focus:outline-none focus:border-amber-500/60"
            >
              {data.leaderboards.map((lb) => (
                <option key={lb.key} value={lb.key}>
                  {lb.title} (#{lb.latestPosition}
                  {lb.domain === 'civitai.red' ? ' · .red' : ''})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Chart Body */}
      {isLoading ? (
        <div className="h-[256px] flex items-center justify-center gap-2 text-xs text-zinc-400">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
          Loading growth analytics...
        </div>
      ) : buckets.length === 0 ? (
        <div className="h-[220px] flex flex-col items-center justify-center text-center px-4">
          <p className="text-xs text-zinc-300 font-medium">No creator growth snapshots recorded yet.</p>
          <p className="text-[11px] text-zinc-500 mt-1 max-w-md">
            Click <span className="text-zinc-300">Sync Stats</span> to record your first baseline.
            Couchy then tracks followers, downloads, generations, total models, and leaderboard
            placements automatically over time.
          </p>
        </div>
      ) : (
        <div className="relative">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-[256px] select-none overflow-visible"
            onMouseLeave={() => setHoveredIdx(null)}
          >
            {/* Horizontal grid lines + Left Y-axis labels */}
            {[0, 0.25, 0.5, 0.75, 1].map((ratio, idx) => {
              const y = padTop + plotH - ratio * plotH;
              const tickVal = leftTicks[idx];
              const leftLabel = singleCountSeriesId
                ? `${activeMode === 'delta' && tickVal > 0 ? '+' : ''}${formatCompact(Math.round(tickVal))}`
                : useNormalizedCountScale
                  ? `${Math.round(ratio * 100)}%`
                  : '';
              return (
                <g key={ratio}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="#27272a"
                    strokeDasharray={ratio === 0 ? undefined : '3 3'}
                    strokeWidth="1"
                  />
                  {leftLabel && (
                    <text
                      x={padLeft - 8}
                      y={y + 3}
                      textAnchor="end"
                      fill="#71717a"
                      fontSize="10"
                    >
                      {leftLabel}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Right Inverted Leaderboard Rank Axis */}
            {showLeaderboard &&
              [0, 0.5, 1].map((ratio, idx) => {
                const y = padTop + ratio * plotH;
                const rank = rightRankTicks[idx];
                return (
                  <text
                    key={ratio}
                    x={width - padRight + 8}
                    y={y + 3}
                    textAnchor="start"
                    fill="#fbbf24"
                    fontSize="10"
                    opacity="0.85"
                  >
                    #{rank}
                  </text>
                );
              })}

            {/* Model Release Drop Vertical Markers */}
            {showReleaseMarkers &&
              buckets.map((bucket, idx) => {
                const drops = markersByBucketKey.get(bucket.bucketKey);
                if (!drops || drops.length === 0) return null;
                const x = getX(idx);
                const anyOverlaid = drops.some((d) => overlayModelIds.includes(d.civitaiId));
                return (
                  <g key={`drop-${bucket.bucketKey}`}>
                    <line
                      x1={x}
                      y1={padTop - 8}
                      x2={x}
                      y2={padTop + plotH}
                      stroke={anyOverlaid ? '#f43f5e' : '#f59e0b'}
                      strokeWidth={anyOverlaid ? '1.5' : '1'}
                      strokeDasharray="3 3"
                      opacity="0.65"
                    />
                    <g
                      className="cursor-pointer"
                      onClick={() => onToggleOverlayModel(drops[0].civitaiId)}
                    >
                      <title>
                        {drops.map((d) => `Drop: ${d.name}`).join('\n')} (click to toggle overlay)
                      </title>
                      <circle
                        cx={x}
                        cy={padTop - 10}
                        r={drops.length > 1 ? 7 : 5}
                        fill={anyOverlaid ? '#f43f5e' : '#f59e0b'}
                        stroke="#09090b"
                        strokeWidth="1.5"
                      />
                      {drops.length > 1 && (
                        <text
                          x={x}
                          y={padTop - 7}
                          textAnchor="middle"
                          fill="#09090b"
                          fontSize="8.5"
                          fontWeight="700"
                        >
                          {drops.length}
                        </text>
                      )}
                    </g>
                  </g>
                );
              })}

            {/* Creator Count Metric Lines */}
            {activeCountKeys.map((key) => {
              const color = GROWTH_METRIC_META[key].color;
              const pts = buckets.map((b, i) => ({
                x: getX(i),
                y: toCountY(key, getCreatorCountValue(b, key, activeMode)),
              }));
              const segments = buildContiguousSegments(pts);
              return (
                <g key={key}>
                  {segments.map((seg, sIdx) =>
                    seg.length > 1 ? (
                      <polyline
                        key={sIdx}
                        fill="none"
                        stroke={color}
                        strokeWidth="2.2"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        points={seg.map((p) => `${p.x},${p.y}`).join(' ')}
                      />
                    ) : null
                  )}
                  {pts.map(
                    (p, i) =>
                      p.y !== null &&
                      (buckets.length <= 24 || hoveredIdx === i) && (
                        <circle
                          key={i}
                          cx={p.x}
                          cy={p.y}
                          r={hoveredIdx === i ? 4.5 : 2.5}
                          fill={color}
                          stroke="#18181b"
                          strokeWidth="1.2"
                        />
                      )
                  )}
                </g>
              );
            })}

            {/* Up to 3 Overlaid Model Download Curves (dashed) */}
            {modelOverlays.map((ov, ovIdx) => {
              const palette = OVERLAY_MODEL_COLORS[ovIdx % OVERLAY_MODEL_COLORS.length];
              const seriesId = `model:${ov.civitaiId}`;
              const pts = ov.points.map((pt, i) => ({
                x: getX(i),
                y: toCountY(
                  seriesId,
                  activeMode === 'delta' ? pt.downloadsDelta : pt.downloadsTotal
                ),
              }));
              const segments = buildContiguousSegments(pts);
              return (
                <g key={ov.civitaiId}>
                  {segments.map((seg, sIdx) =>
                    seg.length > 1 ? (
                      <polyline
                        key={sIdx}
                        fill="none"
                        stroke={palette.stroke}
                        strokeWidth="2"
                        strokeDasharray="6 3"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        points={seg.map((p) => `${p.x},${p.y}`).join(' ')}
                      />
                    ) : null
                  )}
                  {pts.map(
                    (p, i) =>
                      p.y !== null &&
                      (buckets.length <= 24 || hoveredIdx === i) && (
                        <circle
                          key={i}
                          cx={p.x}
                          cy={p.y}
                          r={hoveredIdx === i ? 4 : 2.2}
                          fill={palette.stroke}
                          stroke="#18181b"
                          strokeWidth="1.2"
                        />
                      )
                  )}
                </g>
              );
            })}

            {/* Inverted Leaderboard Rank Line (gaps stay broken on unranked buckets) */}
            {showLeaderboard && (() => {
              const color = GROWTH_METRIC_META.leaderboard.color;
              const pts = buckets.map((b, i) => ({
                x: getX(i),
                y: toRankY(b.leaderboardPosition),
              }));
              const segments = buildContiguousSegments(pts);
              return (
                <g>
                  {segments.map((seg, sIdx) =>
                    seg.length > 1 ? (
                      <polyline
                        key={sIdx}
                        fill="none"
                        stroke={color}
                        strokeWidth="2.4"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        points={seg.map((p) => `${p.x},${p.y}`).join(' ')}
                      />
                    ) : null
                  )}
                  {pts.map(
                    (p, i) =>
                      p.y !== null && (
                        <circle
                          key={i}
                          cx={p.x}
                          cy={p.y}
                          r={hoveredIdx === i ? 5 : 3}
                          fill={color}
                          stroke="#18181b"
                          strokeWidth="1.5"
                        />
                      )
                  )}
                </g>
              );
            })()}

            {/* Hover vertical guide line */}
            {hoveredIdx !== null && (
              <line
                x1={getX(hoveredIdx)}
                y1={padTop}
                x2={getX(hoveredIdx)}
                y2={padTop + plotH}
                stroke="#52525b"
                strokeDasharray="2 2"
                strokeWidth="1"
              />
            )}

            {/* X-axis date labels */}
            {xLabelIndices.map((idx) => (
              <text
                key={idx}
                x={getX(idx)}
                y={height - 6}
                textAnchor={
                  idx === 0 && buckets.length > 1
                    ? 'start'
                    : idx === buckets.length - 1 && buckets.length > 1
                      ? 'end'
                      : 'middle'
                }
                fill="#71717a"
                fontSize="10"
              >
                {buckets[idx].label}
              </text>
            ))}

            {/* Invisible hover hit zones */}
            {buckets.map((bucket, idx) => {
              const x = getX(idx);
              const sliceW = buckets.length > 1 ? plotW / (buckets.length - 1) : plotW;
              return (
                <rect
                  key={bucket.bucketKey}
                  x={Math.max(padLeft, x - sliceW / 2)}
                  y={padTop}
                  width={Math.min(width - padRight - Math.max(padLeft, x - sliceW / 2), sliceW)}
                  height={plotH}
                  fill="transparent"
                  onMouseEnter={() => setHoveredIdx(idx)}
                />
              );
            })}
          </svg>

          {/* Floating Hover Tooltip */}
          {hoveredBucket && hoveredIdx !== null && (
            <div
              className="pointer-events-none absolute top-2 z-20 rounded-lg bg-zinc-950/95 border border-zinc-700/90 px-3 py-2 shadow-2xl text-[11px] min-w-[205px] max-w-[280px]"
              style={{
                left: hoveredIdx > buckets.length / 2 ? '12px' : undefined,
                right: hoveredIdx <= buckets.length / 2 ? '12px' : undefined,
              }}
            >
              <div className="font-semibold text-zinc-100 mb-1.5 border-b border-zinc-800 pb-1">
                {hoveredBucket.label}
              </div>

              <div className="space-y-1">
                {showLeaderboard && (
                  <div className="flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-1.5 text-amber-300">
                      <span className="w-2 h-2 rounded-full bg-amber-400" />
                      Rank
                    </span>
                    <span className="font-mono font-semibold text-zinc-100">
                      {hoveredBucket.leaderboardPosition !== null
                        ? `#${hoveredBucket.leaderboardPosition}`
                        : 'Unranked'}
                      {hoveredBucket.leaderboardDelta !== null && hoveredBucket.leaderboardDelta !== 0 && (
                        <span
                          className={`ml-1 text-[10px] ${
                            hoveredBucket.leaderboardDelta > 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          ({hoveredBucket.leaderboardDelta > 0 ? '▲' : '▼'}
                          {Math.abs(hoveredBucket.leaderboardDelta)})
                        </span>
                      )}
                    </span>
                  </div>
                )}

                {activeCountKeys.map((key) => {
                  const meta = GROWTH_METRIC_META[key];
                  const val = getCreatorCountValue(hoveredBucket, key, activeMode);
                  const totalVal = getCreatorCountValue(hoveredBucket, key, 'total');
                  return (
                    <div key={key} className="flex items-center justify-between gap-3">
                      <span className="inline-flex items-center gap-1.5 text-zinc-300">
                        <span className={`w-2 h-2 rounded-full ${meta.dotClass}`} />
                        {meta.label}
                      </span>
                      <span className="font-mono font-semibold text-zinc-100">
                        {val === null
                          ? '—'
                          : activeMode === 'delta'
                            ? `${val >= 0 ? '+' : ''}${val.toLocaleString()}`
                            : val.toLocaleString()}
                        {activeMode === 'delta' && totalVal !== null && (
                          <span className="text-[10px] text-zinc-500 ml-1">
                            ({formatCompact(totalVal)})
                          </span>
                        )}
                      </span>
                    </div>
                  );
                })}

                {modelOverlays.length > 0 && (
                  <div className="pt-1 mt-1 border-t border-zinc-800/80 space-y-1">
                    {modelOverlays.map((ov, ovIdx) => {
                      const palette = OVERLAY_MODEL_COLORS[ovIdx % OVERLAY_MODEL_COLORS.length];
                      const pt = ov.points[hoveredIdx];
                      const val =
                        pt && (activeMode === 'delta' ? pt.downloadsDelta : pt.downloadsTotal);
                      return (
                        <div key={ov.civitaiId} className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-zinc-300 truncate">
                            <span className={`w-2 h-2 rounded-full shrink-0 ${palette.dotClass}`} />
                            <span className="truncate">{ov.name}</span>
                          </span>
                          <span className="font-mono font-semibold text-zinc-100 shrink-0">
                            {val === null || val === undefined
                              ? '—'
                              : activeMode === 'delta'
                                ? `+${val.toLocaleString()} dl`
                                : `${val.toLocaleString()} dl`}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {showReleaseMarkers && hoveredMarkers.length > 0 && (
                  <div className="pt-1 mt-1 border-t border-amber-500/30 space-y-1">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">
                      Model Drop{hoveredMarkers.length > 1 ? 's' : ''}
                    </div>
                    {hoveredMarkers.map((drop) => (
                      <div key={drop.civitaiId} className="flex items-center justify-between gap-2">
                        <span className="text-zinc-200 truncate">{drop.name}</span>
                        <span className="text-[10px] text-zinc-400 shrink-0">
                          {formatCompact(drop.downloadCount)} dl
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Footer note */}
      {data && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800/70 text-[11px] text-zinc-500">
          <span>
            {data.firstTrackedAt
              ? `Tracking since ${new Date(data.firstTrackedAt).toLocaleDateString()} · ${data.creatorSnapshotCount} creator & ${data.leaderboardSnapshotCount} leaderboard snapshots`
              : 'Snapshots accumulate automatically as Couchy syncs your Civitai account.'}
          </span>
          {showReleaseMarkers && data.releaseMarkers.length > 0 && (
            <span className="text-amber-300/80">Click any drop marker to overlay its downloads</span>
          )}
        </div>
      )}
    </div>
  );
};
