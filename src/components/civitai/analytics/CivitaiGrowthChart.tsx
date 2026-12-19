import React, { useMemo, useState } from 'react';
import { Flag, Loader2, Trophy } from 'lucide-react';
import type {
  CivitaiCreatorGrowthResponse,
  CivitaiGrowthMetricKey,
  CivitaiGrowthModelReleaseMarker,
  CivitaiPerformancePeriod,
} from '../../../shared/civitaiPerformanceTypes.ts';
import {
  GROWTH_METRIC_META,
  OVERLAY_MODEL_COLORS,
  PERIODS,
  buildContiguousSegments,
  computeGrowthChartScales,
  formatCompact,
  getCreatorCountValue,
  type CountMetricKey,
  type ValueMode,
} from './civitaiGrowthChartUtils.ts';
import { CivitaiGrowthChartTooltip } from './CivitaiGrowthChartTooltip.tsx';

export { GROWTH_METRIC_META, OVERLAY_MODEL_COLORS };

interface SvgSeriesLinesProps {
  points: Array<{ x: number; y: number | null }>;
  color: string;
  strokeWidth: string;
  strokeDasharray?: string;
  dotRadius: number;
  hoverDotRadius: number;
  dotStrokeWidth?: string;
  alwaysShowDots?: boolean;
  totalBuckets: number;
  hoveredIdx: number | null;
}

/** Renders gap-aware SVG polyline segments and interactive dots for a single chart series. */
const SvgSeriesLines: React.FC<SvgSeriesLinesProps> = ({
  points,
  color,
  strokeWidth,
  strokeDasharray,
  dotRadius,
  hoverDotRadius,
  dotStrokeWidth = '1.2',
  alwaysShowDots = false,
  totalBuckets,
  hoveredIdx,
}) => {
  const segments = buildContiguousSegments(points);
  return (
    <g>
      {segments.map((seg, sIdx) =>
        seg.length > 1 ? (
          <polyline
            key={sIdx}
            fill="none"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeDasharray={strokeDasharray}
            strokeLinejoin="round"
            strokeLinecap="round"
            points={seg.map((p) => `${p.x},${p.y}`).join(' ')}
          />
        ) : null
      )}
      {points.map(
        (p, i) =>
          p.y !== null &&
          (alwaysShowDots || totalBuckets <= 24 || hoveredIdx === i) && (
            <circle
              key={i}
              cx={p.x}
              cy={p.y}
              r={hoveredIdx === i ? hoverDotRadius : dotRadius}
              fill={color}
              stroke="#18181b"
              strokeWidth={dotStrokeWidth}
            />
          )
      )}
    </g>
  );
};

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
  const activeCountKeys = useMemo(
    () =>
      (['followers', 'downloads', 'generations', 'totalModels'] as CountMetricKey[]).filter(
        (k) => visibleMetrics[k]
      ),
    [visibleMetrics]
  );
  const showLeaderboard = Boolean(visibleMetrics.leaderboard && data?.leaderboards.length);
  const modelOverlays = data?.modelOverlays ?? [];

  const markersByBucketKey = useMemo(() => {
    const map = new Map<string, CivitaiGrowthModelReleaseMarker[]>();
    for (const marker of data?.releaseMarkers ?? []) {
      const list = map.get(marker.bucketKey) ?? [];
      list.push(marker);
      map.set(marker.bucketKey, list);
    }
    return map;
  }, [data?.releaseMarkers]);

  const scales = useMemo(
    () =>
      computeGrowthChartScales({
        buckets,
        activeCountKeys,
        modelOverlays,
        activeMode,
        showLeaderboard,
      }),
    [buckets, activeCountKeys, modelOverlays, activeMode, showLeaderboard]
  );

  const {
    width,
    height,
    padLeft,
    padRight,
    padTop,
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
  } = scales;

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
              [0, 0.5, 1].map((ratio, idx) => (
                <text
                  key={ratio}
                  x={width - padRight + 8}
                  y={padTop + ratio * plotH + 3}
                  textAnchor="start"
                  fill="#fbbf24"
                  fontSize="10"
                  opacity="0.85"
                >
                  #{rightRankTicks[idx]}
                </text>
              ))}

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
            {activeCountKeys.map((key) => (
              <SvgSeriesLines
                key={key}
                points={buckets.map((b, i) => ({
                  x: getX(i),
                  y: toCountY(key, getCreatorCountValue(b, key, activeMode)),
                }))}
                color={GROWTH_METRIC_META[key].color}
                strokeWidth="2.2"
                dotRadius={2.5}
                hoverDotRadius={4.5}
                totalBuckets={buckets.length}
                hoveredIdx={hoveredIdx}
              />
            ))}

            {/* Up to 3 Overlaid Model Download Curves (dashed) */}
            {modelOverlays.map((ov, ovIdx) => {
              const palette = OVERLAY_MODEL_COLORS[ovIdx % OVERLAY_MODEL_COLORS.length];
              const seriesId = `model:${ov.civitaiId}`;
              return (
                <SvgSeriesLines
                  key={ov.civitaiId}
                  points={ov.points.map((pt, i) => ({
                    x: getX(i),
                    y: toCountY(
                      seriesId,
                      activeMode === 'delta' ? pt.downloadsDelta : pt.downloadsTotal
                    ),
                  }))}
                  color={palette.stroke}
                  strokeWidth="2"
                  strokeDasharray="6 3"
                  dotRadius={2.2}
                  hoverDotRadius={4}
                  totalBuckets={buckets.length}
                  hoveredIdx={hoveredIdx}
                />
              );
            })}

            {/* Inverted Leaderboard Rank Line (gaps stay broken on unranked buckets) */}
            {showLeaderboard && (
              <SvgSeriesLines
                points={buckets.map((b, i) => ({
                  x: getX(i),
                  y: toRankY(b.leaderboardPosition),
                }))}
                color={GROWTH_METRIC_META.leaderboard.color}
                strokeWidth="2.4"
                dotRadius={3}
                hoverDotRadius={5}
                dotStrokeWidth="1.5"
                alwaysShowDots
                totalBuckets={buckets.length}
                hoveredIdx={hoveredIdx}
              />
            )}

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

          {hoveredBucket && hoveredIdx !== null && (
            <CivitaiGrowthChartTooltip
              hoveredBucket={hoveredBucket}
              hoveredIdx={hoveredIdx}
              totalBuckets={buckets.length}
              activeMode={activeMode}
              showLeaderboard={showLeaderboard}
              activeCountKeys={activeCountKeys}
              modelOverlays={modelOverlays}
              showReleaseMarkers={showReleaseMarkers}
              hoveredMarkers={hoveredMarkers}
            />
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
