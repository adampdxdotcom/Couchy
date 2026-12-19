import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, TrendingUp } from 'lucide-react';
import { api } from '../../../api/client.ts';
import type {
  CivitaiModelHistoryBucket,
  CivitaiModelPerformanceHistoryResponse,
  CivitaiPerformancePeriod,
} from '../../../shared/apiTypes.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

interface CivitaiModelPerformanceChartProps {
  civitaiModelId: string;
  refreshToken: number;
}

type SeriesKey = 'downloads' | 'thumbsUp' | 'photoReactions';
type ValueMode = 'delta' | 'total';

const PERIODS: Array<{ value: CivitaiPerformancePeriod; label: string }> = [
  { value: 'day', label: 'D' },
  { value: 'week', label: 'W' },
  { value: 'month', label: 'M' },
  { value: 'year', label: 'Y' },
];

const SERIES_META: Record<
  SeriesKey,
  { label: string; color: string; dotClass: string; activeBgClass: string }
> = {
  downloads: {
    label: 'Downloads',
    color: '#818cf8',
    dotClass: 'bg-indigo-400',
    activeBgClass: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-200',
  },
  thumbsUp: {
    label: 'Model Thumbs Up',
    color: '#34d399',
    dotClass: 'bg-emerald-400',
    activeBgClass: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200',
  },
  photoReactions: {
    label: 'Photo Reactions',
    color: '#fbbf24',
    dotClass: 'bg-amber-400',
    activeBgClass: 'border-amber-500/40 bg-amber-500/10 text-amber-200',
  },
};

function formatCompact(val: number): string {
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toLocaleString();
}

function getBucketValue(bucket: CivitaiModelHistoryBucket, series: SeriesKey, mode: ValueMode): number {
  if (series === 'downloads') return mode === 'delta' ? bucket.downloadsDelta : bucket.downloadsTotal;
  if (series === 'thumbsUp') return mode === 'delta' ? bucket.thumbsUpDelta : bucket.thumbsUpTotal;
  return mode === 'delta' ? bucket.photoReactionsDelta : bucket.photoReactionsTotal;
}

/**
 * Interactive D/W/M/Y performance chart displaying Downloads, Model Thumbs Up,
 * and separated Photo Reactions from Couchy's local SQLite snapshot history.
 */
export const CivitaiModelPerformanceChart: React.FC<CivitaiModelPerformanceChartProps> = ({
  civitaiModelId,
  refreshToken,
}) => {
  const [period, setPeriod] = useState<CivitaiPerformancePeriod>('month');
  const [modeOverride, setModeOverride] = useState<ValueMode | null>(null);
  const [visibleSeries, setVisibleSeries] = useState<Record<SeriesKey, boolean>>({
    downloads: true,
    thumbsUp: true,
    photoReactions: true,
  });
  const [history, setHistory] = useState<CivitaiModelPerformanceHistoryResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    const isSilentUpdate =
      history !== null &&
      history.civitaiModelId === civitaiModelId &&
      history.period === period;
    if (!isSilentUpdate) {
      setIsLoading(true);
      setError(null);
      setHoveredIdx(null);
    }

    api
      .getCivitaiModelPerformanceHistory(civitaiModelId, period)
      .then((res) => {
        if (!cancelled) {
          setHistory(res);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled && !isSilentUpdate) {
          setError(getErrorMessage(err, 'Failed to load history.'));
        }
      })
      .finally(() => {
        if (!cancelled && !isSilentUpdate) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [civitaiModelId, period, refreshToken]);

  const buckets = history?.buckets ?? [];
  // Default to Cumulative Total when only 1 baseline point exists, otherwise Growth (+)
  const activeMode: ValueMode = modeOverride ?? (buckets.length > 1 ? 'delta' : 'total');
  const activeSeriesKeys = (Object.keys(SERIES_META) as SeriesKey[]).filter((k) => visibleSeries[k]);

  const toggleSeries = (key: SeriesKey) => {
    setVisibleSeries((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      // Ensure at least one series stays visible
      if (!next.downloads && !next.thumbsUp && !next.photoReactions) return prev;
      return next;
    });
  };

  // Chart geometry
  const width = 640;
  const height = 205;
  const pad = { top: 14, right: 16, bottom: 26, left: 46 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const { maxVal, yTicks } = useMemo(() => {
    let peak = 0;
    for (const b of buckets) {
      for (const s of activeSeriesKeys) {
        const v = getBucketValue(b, s, activeMode);
        if (v > peak) peak = v;
      }
    }
    const ceiling = peak <= 0 ? 4 : Math.ceil(peak * 1.15);
    return {
      maxVal: ceiling,
      yTicks: [0, Math.round(ceiling / 2), ceiling],
    };
  }, [buckets, activeSeriesKeys, activeMode]);

  const xForIndex = (idx: number) => {
    if (buckets.length <= 1) return pad.left + plotW / 2;
    return pad.left + (idx / (buckets.length - 1)) * plotW;
  };
  const yForValue = (val: number) => pad.top + plotH - (val / Math.max(1, maxVal)) * plotH;

  const xTickIndices = useMemo(() => {
    if (buckets.length <= 6) return buckets.map((_, i) => i);
    const step = Math.ceil((buckets.length - 1) / 5);
    const idxs: number[] = [];
    for (let i = 0; i < buckets.length; i += step) idxs.push(i);
    if (idxs[idxs.length - 1] !== buckets.length - 1) idxs.push(buckets.length - 1);
    return idxs;
  }, [buckets]);

  const focusedBucket = hoveredIdx !== null ? buckets[hoveredIdx] ?? null : buckets[buckets.length - 1] ?? null;
  const trackedSince = history?.firstTrackedAt
    ? new Date(history.firstTrackedAt).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : null;

  return (
    <div className="space-y-3">
      {/* Header + Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <TrendingUp className="w-3.5 h-3.5 text-indigo-400" />
          <span className="text-xs font-medium text-zinc-200">Performance Over Time</span>
        </div>

        <div className="flex items-center gap-2">
          {/* Growth vs Cumulative Mode */}
          <div className="inline-flex rounded-lg bg-zinc-950 border border-zinc-800 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setModeOverride('delta')}
              className={`px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer ${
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
              className={`px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer ${
                activeMode === 'total'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Total
            </button>
          </div>

          {/* D / W / M / Y Period Switcher */}
          <div className="inline-flex rounded-lg bg-zinc-950 border border-zinc-800 p-0.5 text-[11px]">
            {PERIODS.map((p) => (
              <button
                key={p.value}
                type="button"
                onClick={() => setPeriod(p.value)}
                className={`px-2 py-0.5 rounded-md font-mono font-medium transition-colors cursor-pointer ${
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

      {/* Separated Series Toggles + Live Readout */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          {(Object.keys(SERIES_META) as SeriesKey[]).map((key) => {
            const meta = SERIES_META[key];
            const active = visibleSeries[key];
            return (
              <button
                key={key}
                type="button"
                onClick={() => toggleSeries(key)}
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border transition-colors cursor-pointer ${
                  active
                    ? meta.activeBgClass
                    : 'border-zinc-800 bg-zinc-950/60 text-zinc-500 hover:text-zinc-300'
                }`}
              >
                <span className={`w-2 h-2 rounded-xs ${active ? meta.dotClass : 'bg-zinc-600'}`} />
                <span>{meta.label}</span>
              </button>
            );
          })}
        </div>

        {focusedBucket && (
          <div className="flex items-center gap-3 font-mono tabular-nums text-[11px] text-zinc-400">
            <span className="text-zinc-300">{focusedBucket.label}</span>
            {visibleSeries.downloads && (
              <span className="text-indigo-300">
                {activeMode === 'delta' ? '+' : ''}
                {formatCompact(getBucketValue(focusedBucket, 'downloads', activeMode))} DL
              </span>
            )}
            {visibleSeries.thumbsUp && (
              <span className="text-emerald-300">
                {activeMode === 'delta' ? '+' : ''}
                {formatCompact(getBucketValue(focusedBucket, 'thumbsUp', activeMode))} Model
              </span>
            )}
            {visibleSeries.photoReactions && (
              <span className="text-amber-300">
                {activeMode === 'delta' ? '+' : ''}
                {formatCompact(getBucketValue(focusedBucket, 'photoReactions', activeMode))} Photo
              </span>
            )}
          </div>
        )}
      </div>

      {/* Chart Canvas */}
      <div className="relative rounded-lg bg-zinc-950/80 border border-zinc-800/80 px-2 pt-2 pb-1">
        {isLoading && !history ? (
          <div className="h-[205px] flex items-center justify-center gap-2 text-zinc-400 text-xs">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
            <span>Loading history…</span>
          </div>
        ) : error ? (
          <div className="h-[205px] flex items-center justify-center text-rose-300 text-xs">{error}</div>
        ) : buckets.length === 0 ? (
          <div className="h-[205px] flex items-center justify-center text-zinc-500 text-xs">
            No snapshots recorded for this model yet.
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto block select-none"
            onMouseLeave={() => setHoveredIdx(null)}
          >
            {/* Horizontal hairline gridlines + Y labels */}
            {yTicks.map((tick) => {
              const y = yForValue(tick);
              return (
                <g key={tick}>
                  <line
                    x1={pad.left}
                    y1={y}
                    x2={width - pad.right}
                    y2={y}
                    stroke="#27272a"
                    strokeDasharray={tick === 0 ? undefined : '3 3'}
                    strokeWidth={1}
                  />
                  <text
                    x={pad.left - 8}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-zinc-500 text-[10px] font-mono"
                  >
                    {formatCompact(tick)}
                  </text>
                </g>
              );
            })}

            {/* Series lines + points */}
            {activeSeriesKeys.map((seriesKey) => {
              const color = SERIES_META[seriesKey].color;
              const pts = buckets.map((b, i) => ({
                x: xForIndex(i),
                y: yForValue(getBucketValue(b, seriesKey, activeMode)),
              }));
              const polyline = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
              const areaPath =
                pts.length > 1
                  ? `M ${pts[0].x.toFixed(1)},${(pad.top + plotH).toFixed(1)} L ${pts
                      .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                      .join(' L ')} L ${pts[pts.length - 1].x.toFixed(1)},${(pad.top + plotH).toFixed(1)} Z`
                  : null;

              return (
                <g key={seriesKey}>
                  {areaPath && <path d={areaPath} fill={color} fillOpacity={0.07} />}
                  {pts.length > 1 && (
                    <polyline
                      fill="none"
                      stroke={color}
                      strokeWidth={2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      points={polyline}
                    />
                  )}
                  {pts.map((p, i) => {
                    const isFocused = hoveredIdx === i || pts.length === 1;
                    return (
                      <circle
                        key={i}
                        cx={p.x}
                        cy={p.y}
                        r={isFocused ? 4 : pts.length <= 16 ? 2.5 : 0}
                        fill={color}
                        stroke="#09090b"
                        strokeWidth={isFocused ? 1.5 : 1}
                      />
                    );
                  })}
                </g>
              );
            })}

            {/* Hover vertical guide */}
            {hoveredIdx !== null && buckets[hoveredIdx] && (
              <line
                x1={xForIndex(hoveredIdx)}
                y1={pad.top}
                x2={xForIndex(hoveredIdx)}
                y2={pad.top + plotH}
                stroke="#52525b"
                strokeWidth={1}
                strokeDasharray="2 2"
              />
            )}

            {/* X-axis tick labels */}
            {xTickIndices.map((idx) => (
              <text
                key={idx}
                x={xForIndex(idx)}
                y={height - 6}
                textAnchor="middle"
                className="fill-zinc-500 text-[10px] font-mono"
              >
                {buckets[idx].label}
              </text>
            ))}

            {/* Invisible hover hit zones per bucket */}
            {buckets.map((_, i) => {
              const cx = xForIndex(i);
              const sliceW = buckets.length > 1 ? plotW / (buckets.length - 1) : plotW;
              return (
                <rect
                  key={i}
                  x={Math.max(pad.left, cx - sliceW / 2)}
                  y={pad.top}
                  width={Math.max(12, sliceW)}
                  height={plotH}
                  fill="transparent"
                  onMouseEnter={() => setHoveredIdx(i)}
                />
              );
            })}
          </svg>
        )}
      </div>

      {/* Local Tracking Status Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
        <span>
          {(history?.snapshotCount ?? 0) <= 1
            ? 'Baseline recorded today — trend history builds automatically as Couchy syncs.'
            : `Local snapshot history · ${history?.snapshotCount.toLocaleString()} snapshots${
                trackedSince ? ` since ${trackedSince}` : ''
              }`}
        </span>
        <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
          {period === 'day' ? '24h' : period === 'week' ? '7d' : period === 'month' ? '30d' : '12m'}
        </span>
      </div>
    </div>
  );
};
