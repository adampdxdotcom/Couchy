import React, { useEffect, useMemo, useState } from 'react';
import { Camera, Loader2, TrendingUp } from 'lucide-react';
import { api } from '../../../api/client.ts';
import type {
  CivitaiModelHistoryBucket,
  CivitaiModelPerformanceHistoryResponse,
  CivitaiPerformancePeriod,
} from '../../../shared/apiTypes.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';
import { formatCompactNumber as formatCompact } from '../civitaiFormatters.ts';
import { buildTimeScaledChartLayout } from './civitaiModelChartScale.ts';
import { CivitaiModelPostMarkerPopover } from './CivitaiModelPostMarkerPopover.tsx';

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

function getBucketValue(bucket: CivitaiModelHistoryBucket, series: SeriesKey, mode: ValueMode): number {
  if (series === 'downloads') return mode === 'delta' ? bucket.downloadsDelta : bucket.downloadsTotal;
  if (series === 'thumbsUp') return mode === 'delta' ? bucket.thumbsUpDelta : bucket.thumbsUpTotal;
  return mode === 'delta' ? bucket.photoReactionsDelta : bucket.photoReactionsTotal;
}

/**
 * Interactive D/W/M/Y time-scaled performance chart displaying Downloads, Model Thumbs Up,
 * separated Photo Reactions, and clickable Photo Post markers from Couchy's local SQLite history.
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
  const [showPostMarkers, setShowPostMarkers] = useState<boolean>(true);
  const [history, setHistory] = useState<CivitaiModelPerformanceHistoryResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [hoveredClusterId, setHoveredClusterId] = useState<string | null>(null);
  const [pinnedClusterId, setPinnedClusterId] = useState<string | null>(null);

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
      setHoveredClusterId(null);
      setPinnedClusterId(null);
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
  const postMarkers = history?.postMarkers ?? [];
  // Default to Cumulative Total when only 1 baseline point exists, otherwise Growth (+)
  const activeMode: ValueMode = modeOverride ?? (buckets.length > 1 ? 'delta' : 'total');
  const activeSeriesKeys = (Object.keys(SERIES_META) as SeriesKey[]).filter((k) => visibleSeries[k]);

  const toggleSeries = (key: SeriesKey) => {
    setVisibleSeries((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (!next.downloads && !next.thumbsUp && !next.photoReactions) return prev;
      return next;
    });
  };

  // Chart geometry (extra top padding accommodates photo-post pin badges cleanly)
  const width = 640;
  const height = 212;
  const pad = { top: 22, right: 16, bottom: 26, left: 46 };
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

  const layout = useMemo(
    () =>
      buildTimeScaledChartLayout({
        buckets,
        postMarkers: showPostMarkers ? postMarkers : [],
        period,
        padLeft: pad.left,
        plotW,
      }),
    [buckets, postMarkers, showPostMarkers, period, pad.left, plotW]
  );

  const yForValue = (val: number) => pad.top + plotH - (val / Math.max(1, maxVal)) * plotH;

  const focusedBucket = hoveredIdx !== null ? buckets[hoveredIdx] ?? null : buckets[buckets.length - 1] ?? null;
  const activeClusterId = pinnedClusterId ?? hoveredClusterId;
  const activeCluster = useMemo(
    () =>
      showPostMarkers && activeClusterId
        ? layout.postClusters.find((c) => c.id === activeClusterId) ?? null
        : null,
    [showPostMarkers, activeClusterId, layout.postClusters]
  );

  const trackedSince = history?.firstTrackedAt
    ? new Date(history.firstTrackedAt).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : null;

  const handleSvgMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (layout.bucketPoints.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * width;
    if (svgX < pad.left - 8 || svgX > width - pad.right + 8) {
      setHoveredIdx(null);
      return;
    }
    setHoveredIdx(layout.findNearestBucketIdx(svgX));
  };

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

      {/* Separated Series Toggles + Photo Post Markers Toggle + Live Readout */}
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

          <button
            type="button"
            onClick={() => {
              setShowPostMarkers((prev) => {
                if (prev) {
                  setHoveredClusterId(null);
                  setPinnedClusterId(null);
                }
                return !prev;
              });
            }}
            title="Show vertical markers where photos of this model were posted on Civitai"
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border transition-colors cursor-pointer ${
              showPostMarkers && postMarkers.length > 0
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                : 'border-zinc-800 bg-zinc-950/60 text-zinc-500 hover:text-zinc-300'
            }`}
          >
            <Camera className="w-3 h-3" />
            <span>Photo Posts</span>
            {postMarkers.length > 0 && (
              <span className="text-[10px] font-mono opacity-80">({postMarkers.length})</span>
            )}
          </button>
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
          <div className="h-[212px] flex items-center justify-center gap-2 text-zinc-400 text-xs">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
            <span>Loading history…</span>
          </div>
        ) : error ? (
          <div className="h-[212px] flex items-center justify-center text-rose-300 text-xs">{error}</div>
        ) : buckets.length === 0 ? (
          <div className="h-[212px] flex items-center justify-center text-zinc-500 text-xs">
            No snapshots recorded for this model yet.
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto block select-none"
            onMouseMove={handleSvgMouseMove}
            onMouseLeave={() => {
              setHoveredIdx(null);
              setHoveredClusterId(null);
            }}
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

            {/* Photo post vertical guide lines (behind data lines for visual clarity) */}
            {showPostMarkers &&
              layout.postClusters.map((cluster) => {
                const isActive = activeClusterId === cluster.id;
                return (
                  <line
                    key={`guide-${cluster.id}`}
                    x1={cluster.x}
                    y1={pad.top - 4}
                    x2={cluster.x}
                    y2={pad.top + plotH}
                    stroke="#f59e0b"
                    strokeOpacity={isActive ? 0.85 : 0.35}
                    strokeWidth={isActive ? 1.5 : 1}
                    strokeDasharray="3 3"
                  />
                );
              })}

            {/* Series lines + points on true time scale */}
            {activeSeriesKeys.map((seriesKey) => {
              const color = SERIES_META[seriesKey].color;
              const pts = layout.bucketPoints.map((pt) => ({
                x: pt.x,
                y: yForValue(getBucketValue(pt.bucket, seriesKey, activeMode)),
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

            {/* Hover vertical guide on nearest snapshot bucket */}
            {hoveredIdx !== null && layout.bucketPoints[hoveredIdx] && (
              <line
                x1={layout.bucketPoints[hoveredIdx].x}
                y1={pad.top}
                x2={layout.bucketPoints[hoveredIdx].x}
                y2={pad.top + plotH}
                stroke="#52525b"
                strokeWidth={1}
                strokeDasharray="2 2"
              />
            )}

            {/* Interactive photo post top pins (rendered on top for crisp hit targets) */}
            {showPostMarkers &&
              layout.postClusters.map((cluster) => {
                const isActive = activeClusterId === cluster.id;
                const count = cluster.posts.length;
                const pinY = pad.top - 10;
                return (
                  <g
                    key={`pin-${cluster.id}`}
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredClusterId(cluster.id)}
                    onMouseLeave={() => setHoveredClusterId((prev) => (prev === cluster.id ? null : prev))}
                    onClick={(e) => {
                      e.stopPropagation();
                      setPinnedClusterId((prev) => (prev === cluster.id ? null : cluster.id));
                    }}
                  >
                    {/* Generous invisible hit strip along the pin & upper guide */}
                    <rect
                      x={cluster.x - 10}
                      y={2}
                      width={20}
                      height={26}
                      fill="transparent"
                    />
                    <circle
                      cx={cluster.x}
                      cy={pinY}
                      r={isActive ? 7.5 : 6}
                      fill={isActive ? '#f59e0b' : '#27272a'}
                      stroke="#f59e0b"
                      strokeWidth={isActive ? 1.5 : 1.2}
                    />
                    {count > 1 ? (
                      <text
                        x={cluster.x}
                        y={pinY + 3}
                        textAnchor="middle"
                        className={`text-[8.5px] font-mono font-bold ${
                          isActive ? 'fill-zinc-950' : 'fill-amber-300'
                        }`}
                      >
                        {count}
                      </text>
                    ) : (
                      <circle
                        cx={cluster.x}
                        cy={pinY}
                        r={2}
                        fill={isActive ? '#09090b' : '#fbbf24'}
                      />
                    )}
                  </g>
                );
              })}

            {/* Evenly spaced time-scaled X-axis ticks */}
            {layout.xTicks.map((tick, idx) => (
              <text
                key={`${tick.label}-${idx}`}
                x={tick.x}
                y={height - 6}
                textAnchor={
                  idx === 0
                    ? 'start'
                    : idx === layout.xTicks.length - 1
                      ? 'end'
                      : 'middle'
                }
                className="fill-zinc-500 text-[10px] font-mono"
              >
                {tick.label}
              </text>
            ))}
          </svg>
        )}
      </div>

      {/* Hovered or pinned Photo Post detail strip */}
      {activeCluster && (
        <CivitaiModelPostMarkerPopover
          cluster={activeCluster}
          isPinned={pinnedClusterId === activeCluster.id}
          onClose={() => {
            setPinnedClusterId(null);
            setHoveredClusterId(null);
          }}
        />
      )}

      {/* Local Tracking Status Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
        <span>
          {(history?.snapshotCount ?? 0) <= 1
            ? 'Baseline recorded today — trend history builds automatically as Couchy syncs.'
            : `Local snapshot history · ${history?.snapshotCount.toLocaleString()} snapshots${
                trackedSince ? ` since ${trackedSince}` : ''
              }`}
          {showPostMarkers && postMarkers.length > 0 && (
            <span className="text-amber-300/80"> · Hover or click any amber pin for photo post details</span>
          )}
        </span>
        <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
          {period === 'day' ? '24h' : period === 'week' ? '7d' : period === 'month' ? '30d' : '12m'}
        </span>
      </div>
    </div>
  );
};
