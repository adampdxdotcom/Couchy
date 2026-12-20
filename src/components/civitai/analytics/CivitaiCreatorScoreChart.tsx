import React, { useMemo, useState } from 'react';
import type { CivitaiCreatorScoreHistoryPoint } from '../../../shared/civitaiCreatorJourneyTypes.ts';
import type { CivitaiDigestWindowDays } from '../../../shared/civitaiAnalyticsDigestTypes.ts';
import { formatCompactNumber as fmtCompact } from '../civitaiFormatters.ts';
import {
  buildScoreChartBuckets,
  SCORE_CHART_CATEGORIES,
  type ScoreChartBucket,
  type ScoreChartMode,
} from './civitaiCreatorScoreChartUtils.ts';

interface CivitaiCreatorScoreChartProps {
  history: CivitaiCreatorScoreHistoryPoint[];
  historyBaseline: CivitaiCreatorScoreHistoryPoint | null;
  windowDays: CivitaiDigestWindowDays;
}

const CHART_W = 460;
const CHART_H = 148;
const PAD = { top: 12, right: 10, bottom: 22, left: 42 };
const PLOT_W = CHART_W - PAD.left - PAD.right;
const PLOT_H = CHART_H - PAD.top - PAD.bottom;

const MODE_OPTIONS: Array<{ id: ScoreChartMode; label: string; title: string }> = [
  { id: 'line', label: 'Line', title: 'Total net Creator Score trend' },
  { id: 'gains', label: 'Gains', title: 'Daily/weekly score gains stacked by category color' },
  { id: 'stacked', label: 'Total', title: 'Cumulative category score breakdown stacked by color' },
];

function computeLineDomain(buckets: ScoreChartBucket[]): { minY: number; maxY: number } {
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (const b of buckets) {
    if (b.totalScore < minVal) minVal = b.totalScore;
    if (b.totalScore > maxVal) maxVal = b.totalScore;
  }
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return { minY: 0, maxY: 100 };
  const span = maxVal - minVal;
  const pad = span > 0 ? Math.max(25, Math.round(span * 0.16)) : Math.max(50, Math.round(maxVal * 0.05) || 50);
  return { minY: Math.max(0, minVal - pad), maxY: maxVal + pad };
}

/**
 * Compact Creator Score growth chart tucked beneath the Score Breakdown rows.
 * Supports switching between Total Score line, Daily/Weekly Gains stacked bars,
 * and Cumulative Stacked category bars using the exact Score Breakdown palette.
 */
export const CivitaiCreatorScoreChart: React.FC<CivitaiCreatorScoreChartProps> = ({
  history,
  historyBaseline,
  windowDays,
}) => {
  const [mode, setMode] = useState<ScoreChartMode>('line');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const { buckets, isWeekly } = useMemo(
    () => buildScoreChartBuckets(history, historyBaseline),
    [history, historyBaseline]
  );

  const hasAnyBreakdown = useMemo(() => buckets.some((b) => b.hasBreakdown), [buckets]);

  const { minY, maxY, yTicks } = useMemo(() => {
    if (buckets.length === 0) return { minY: 0, maxY: 100, yTicks: [0, 50, 100] };
    if (mode === 'line') {
      const { minY: lo, maxY: hi } = computeLineDomain(buckets);
      return { minY: lo, maxY: hi, yTicks: [lo, Math.round((lo + hi) / 2), hi] };
    }
    const maxRaw =
      mode === 'gains'
        ? Math.max(...buckets.map((b) => b.positiveGainSum), 0)
        : Math.max(...buckets.map((b) => b.positiveTotal), 0);
    const hi = maxRaw > 0 ? Math.ceil(maxRaw * 1.12) : 10;
    return { minY: 0, maxY: hi, yTicks: [0, Math.round(hi / 2), hi] };
  }, [buckets, mode]);

  const yFor = (val: number): number => {
    const span = Math.max(1, maxY - minY);
    const ratio = (val - minY) / span;
    return PAD.top + PLOT_H - Math.max(0, Math.min(1, ratio)) * PLOT_H;
  };

  const count = buckets.length;
  const xForIndex = (idx: number): number => {
    if (count <= 1) return PAD.left + PLOT_W / 2;
    if (mode === 'line') {
      return PAD.left + (idx / (count - 1)) * PLOT_W;
    }
    const slotW = PLOT_W / count;
    return PAD.left + slotW * idx + slotW / 2;
  };

  const barSlotW = count > 0 ? PLOT_W / count : PLOT_W;
  const barW = Math.max(4, Math.min(26, barSlotW * 0.68));
  const hoveredBucket = hoveredIdx !== null ? buckets[hoveredIdx] ?? null : null;
  const tooltipOnLeft = hoveredIdx !== null && count > 1 && hoveredIdx >= Math.ceil(count / 2);

  // Pick up to 3 clean X-axis labels (first, middle, last)
  const xLabelIndices = useMemo(() => {
    if (count === 0) return [];
    if (count === 1) return [0];
    if (count === 2) return [0, 1];
    return [0, Math.floor((count - 1) / 2), count - 1];
  }, [count]);

  const linePoints = useMemo(() => {
    if (mode !== 'line' || count === 0) return '';
    return buckets.map((b, i) => `${xForIndex(i).toFixed(1)},${yFor(b.totalScore).toFixed(1)}`).join(' ');
  }, [mode, buckets, count, minY, maxY]);

  const areaPath = useMemo(() => {
    if (mode !== 'line' || count < 2) return '';
    const coords = buckets.map((b, i) => `${xForIndex(i).toFixed(1)},${yFor(b.totalScore).toFixed(1)}`);
    const baseY = (PAD.top + PLOT_H).toFixed(1);
    const firstX = xForIndex(0).toFixed(1);
    const lastX = xForIndex(count - 1).toFixed(1);
    return `M ${firstX},${baseY} L ${coords.join(' L ')} L ${lastX},${baseY} Z`;
  }, [mode, buckets, count, minY, maxY]);

  return (
    <div className="pt-2.5 border-t border-zinc-800/70 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
            Score Growth
          </span>
          <span className="text-[10px] text-zinc-500 truncate">
            {count > 0 ? `${windowDays}d${isWeekly ? ' · weekly' : ''}` : `${windowDays}d`}
          </span>
        </div>

        <div className="inline-flex rounded-md bg-zinc-950 border border-zinc-800 p-0.5 text-[10px] shrink-0">
          {MODE_OPTIONS.map((opt) => {
            const disabled = opt.id !== 'line' && !hasAnyBreakdown;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={disabled}
                title={opt.title}
                onClick={() => setMode(opt.id)}
                className={`px-2 py-0.5 rounded transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  mode === opt.id
                    ? 'bg-indigo-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {count < 2 ? (
        <div className="rounded-lg border border-zinc-800/70 bg-zinc-950/50 px-3 py-5 text-center text-[11px] text-zinc-400">
          {count === 1
            ? `1 snapshot captured (${buckets[0].totalScore.toLocaleString()} pts on ${buckets[0].label}). Growth curve populates once a second day is synced.`
            : 'No Creator Score snapshots recorded in this timeframe yet.'}
        </div>
      ) : (
        <div
          className="relative rounded-lg border border-zinc-800/70 bg-zinc-950/55 px-2 pt-2 pb-1"
          onMouseLeave={() => setHoveredIdx(null)}
        >
          <svg
            viewBox={`0 0 ${CHART_W} ${CHART_H}`}
            className="w-full h-[148px] block select-none overflow-visible"
            role="img"
            aria-label="Creator Score growth chart"
          >
            <defs>
              <linearGradient id="creatorScoreAreaGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#6366f1" stopOpacity="0.28" />
                <stop offset="100%" stopColor="#6366f1" stopOpacity="0.02" />
              </linearGradient>
            </defs>

            {/* Horizontal Gridlines & Y Labels */}
            {yTicks.map((tick, idx) => {
              const y = yFor(tick);
              return (
                <g key={`${tick}-${idx}`}>
                  <line
                    x1={PAD.left}
                    y1={y}
                    x2={CHART_W - PAD.right}
                    y2={y}
                    stroke="#27272a"
                    strokeDasharray={idx === 0 ? undefined : '2 3'}
                    strokeWidth="1"
                  />
                  <text
                    x={PAD.left - 6}
                    y={y + 3}
                    textAnchor="end"
                    fill="#71717a"
                    fontSize="9.5"
                    className="font-mono"
                  >
                    {fmtCompact(tick)}
                  </text>
                </g>
              );
            })}

            {/* Line Mode */}
            {mode === 'line' && (
              <g>
                {areaPath && <path d={areaPath} fill="url(#creatorScoreAreaGrad)" />}
                <polyline
                  fill="none"
                  stroke="#818cf8"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  points={linePoints}
                />
                {hoveredIdx !== null && hoveredBucket && (
                  <line
                    x1={xForIndex(hoveredIdx)}
                    y1={PAD.top}
                    x2={xForIndex(hoveredIdx)}
                    y2={PAD.top + PLOT_H}
                    stroke="#52525b"
                    strokeDasharray="2 2"
                    strokeWidth="1"
                  />
                )}
                {buckets.map((b, i) => {
                  const isHovered = hoveredIdx === i;
                  if (!isHovered && count > 18) return null;
                  return (
                    <circle
                      key={b.key}
                      cx={xForIndex(i)}
                      cy={yFor(b.totalScore)}
                      r={isHovered ? 4 : 2.3}
                      fill={isHovered ? '#a5b4fc' : '#818cf8'}
                      stroke="#18181b"
                      strokeWidth="1.2"
                    />
                  );
                })}
              </g>
            )}

            {/* Stacked Bars Mode (Daily/Weekly Gains or Cumulative Category Totals) */}
            {mode !== 'line' && (
              <g>
                {buckets.map((b, i) => {
                  const cx = xForIndex(i);
                  const x = cx - barW / 2;
                  const isHovered = hoveredIdx === i;
                  let runningVal = 0;

                  return (
                    <g key={b.key}>
                      {isHovered && (
                        <rect
                          x={PAD.left + barSlotW * i}
                          y={PAD.top}
                          width={barSlotW}
                          height={PLOT_H}
                          fill="#ffffff"
                          fillOpacity="0.04"
                          rx="2"
                        />
                      )}
                      {SCORE_CHART_CATEGORIES.map((cat) => {
                        const rawVal = mode === 'gains' ? Math.max(0, b.gains[cat.key]) : b.totals[cat.key];
                        if (rawVal <= 0) return null;
                        const yBottom = yFor(runningVal);
                        runningVal += rawVal;
                        const yTop = yFor(runningVal);
                        const h = Math.max(0.8, yBottom - yTop);
                        return (
                          <rect
                            key={cat.key}
                            x={x}
                            y={yTop}
                            width={barW}
                            height={h}
                            fill={cat.hex}
                            fillOpacity={isHovered ? 1 : 0.88}
                          />
                        );
                      })}
                    </g>
                  );
                })}
              </g>
            )}

            {/* X-Axis Labels */}
            {xLabelIndices.map((idx, pos) => {
              const anchor = pos === 0 ? 'start' : pos === xLabelIndices.length - 1 ? 'end' : 'middle';
              return (
                <text
                  key={buckets[idx].key}
                  x={xForIndex(idx)}
                  y={CHART_H - 5}
                  textAnchor={anchor}
                  fill="#71717a"
                  fontSize="9.5"
                >
                  {buckets[idx].label}
                </text>
              );
            })}

            {/* Full-height invisible hover columns */}
            {buckets.map((b, i) => {
              const slotX =
                mode === 'line'
                  ? i === 0
                    ? PAD.left
                    : (xForIndex(i - 1) + xForIndex(i)) / 2
                  : PAD.left + barSlotW * i;
              const nextX =
                mode === 'line'
                  ? i === count - 1
                    ? CHART_W - PAD.right
                    : (xForIndex(i) + xForIndex(i + 1)) / 2
                  : PAD.left + barSlotW * (i + 1);
              return (
                <rect
                  key={`hit-${b.key}`}
                  x={slotX}
                  y={PAD.top}
                  width={Math.max(4, nextX - slotX)}
                  height={PLOT_H}
                  fill="transparent"
                  className="cursor-crosshair"
                  onMouseEnter={() => setHoveredIdx(i)}
                />
              );
            })}
          </svg>

          {/* Compact Floating Tooltip (clamped left or right so it never clips) */}
          {hoveredBucket && (
            <div
              className={`pointer-events-none absolute top-2 z-10 w-44 rounded-lg border border-zinc-700/90 bg-zinc-900/95 px-2.5 py-2 shadow-lg text-[10px] space-y-1 ${
                tooltipOnLeft ? 'left-3' : 'right-3'
              }`}
            >
              <div className="flex items-center justify-between gap-2 border-b border-zinc-800 pb-1">
                <span className="font-medium text-zinc-200 truncate">
                  {hoveredBucket.dateRangeLabel}
                </span>
                <span className="font-mono tabular-nums text-zinc-100 shrink-0">
                  {hoveredBucket.totalScore.toLocaleString()}
                </span>
              </div>

              {hoveredBucket.scoreDelta !== null && (
                <div className="flex items-center justify-between text-zinc-400 tabular-nums">
                  <span>Net change</span>
                  <span
                    className={`font-mono font-medium ${
                      hoveredBucket.scoreDelta > 0
                        ? 'text-emerald-400'
                        : hoveredBucket.scoreDelta < 0
                        ? 'text-rose-400'
                        : 'text-zinc-400'
                    }`}
                  >
                    {hoveredBucket.scoreDelta > 0 ? '+' : ''}
                    {hoveredBucket.scoreDelta.toLocaleString()}
                  </span>
                </div>
              )}

              {hoveredBucket.hasBreakdown && (
                <div className="space-y-0.5 pt-0.5">
                  {SCORE_CHART_CATEGORIES.map((cat) => {
                    const val = mode === 'gains' ? hoveredBucket.gains[cat.key] : hoveredBucket.totals[cat.key];
                    return (
                      <div key={cat.key} className="flex items-center justify-between gap-2 tabular-nums">
                        <span className="flex items-center gap-1.5 text-zinc-300 truncate">
                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${cat.dotClass}`} />
                          <span className="truncate">{cat.label}</span>
                        </span>
                        <span
                          className={`font-mono shrink-0 ${
                            mode === 'gains'
                              ? val > 0
                                ? 'text-emerald-400'
                                : val < 0
                                ? 'text-rose-400'
                                : 'text-zinc-500'
                              : 'text-zinc-200'
                          }`}
                        >
                          {mode === 'gains' && val > 0 ? '+' : ''}
                          {val.toLocaleString()}
                        </span>
                      </div>
                    );
                  })}
                  {hoveredBucket.reportsAgainst !== 0 && mode !== 'gains' && (
                    <div className="flex items-center justify-between gap-2 text-rose-300/90 tabular-nums pt-0.5">
                      <span>Reports Against</span>
                      <span className="font-mono">{hoveredBucket.reportsAgainst.toLocaleString()}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
