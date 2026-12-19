import React from 'react';
import type {
  CivitaiGrowthBucket,
  CivitaiGrowthModelOverlaySeries,
  CivitaiGrowthModelReleaseMarker,
} from '../../../shared/civitaiPerformanceTypes.ts';
import {
  GROWTH_METRIC_META,
  OVERLAY_MODEL_COLORS,
  formatCompact,
  getCreatorCountValue,
  type CountMetricKey,
  type ValueMode,
} from './civitaiGrowthChartUtils.ts';

interface CivitaiGrowthChartTooltipProps {
  hoveredBucket: CivitaiGrowthBucket;
  hoveredIdx: number;
  totalBuckets: number;
  activeMode: ValueMode;
  showLeaderboard: boolean;
  activeCountKeys: CountMetricKey[];
  modelOverlays: CivitaiGrowthModelOverlaySeries[];
  showReleaseMarkers: boolean;
  hoveredMarkers: CivitaiGrowthModelReleaseMarker[];
}

/** Floating hover breakdown for the currently highlighted Creator Growth chart bucket. */
export const CivitaiGrowthChartTooltip: React.FC<CivitaiGrowthChartTooltipProps> = ({
  hoveredBucket,
  hoveredIdx,
  totalBuckets,
  activeMode,
  showLeaderboard,
  activeCountKeys,
  modelOverlays,
  showReleaseMarkers,
  hoveredMarkers,
}) => {
  const alignLeft = hoveredIdx > totalBuckets / 2;

  return (
    <div
      className={`pointer-events-none absolute top-2 z-20 rounded-lg bg-zinc-950/95 border border-zinc-700/90 px-3 py-2 shadow-2xl text-[11px] min-w-[205px] max-w-[280px] ${
        alignLeft ? 'left-3' : 'right-3'
      }`}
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
                  <span className="text-[10px] text-zinc-500 ml-1">({formatCompact(totalVal)})</span>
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
              const val = pt && (activeMode === 'delta' ? pt.downloadsDelta : pt.downloadsTotal);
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
                        ? `${val >= 0 ? '+' : ''}${val.toLocaleString()} dl`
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
  );
};
