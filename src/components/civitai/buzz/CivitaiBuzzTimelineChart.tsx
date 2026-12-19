import React, { useMemo, useState } from 'react';
import type {
  CivitaiBuzzIncomeCategory,
  CivitaiBuzzTimelineBucket,
} from '../../../shared/civitaiBuzzTypes.ts';
import {
  BUZZ_CATEGORY_COLORS,
  formatBuzzCompact,
  INCOME_CATEGORY_SHORT_LABELS,
  INCOME_STACK_ORDER,
} from './civitaiBuzzVisuals.ts';

interface CivitaiBuzzTimelineChartProps {
  timeline: CivitaiBuzzTimelineBucket[];
  granularity: 'day' | 'week';
  isLoading: boolean;
  fromFallbackReport: boolean;
  selectedCategory: string | null;
  onSelectCategory: (category: string | null) => void;
}

const CHART_WIDTH = 720;
const CHART_HEIGHT = 248;
const PAD_TOP = 16;
const PAD_RIGHT = 16;
const PAD_BOTTOM = 30;
const PAD_LEFT = 48;

/**
 * Stacked SVG bar chart showing daily or weekly Buzz income segmented by category,
 * with an optional spending overlay bar and hover tooltip.
 */
export const CivitaiBuzzTimelineChart: React.FC<CivitaiBuzzTimelineChartProps> = ({
  timeline,
  granularity,
  isLoading,
  fromFallbackReport,
  selectedCategory,
  onSelectCategory,
}) => {
  const [showSpend, setShowSpend] = useState<boolean>(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const activeCategories = useMemo(() => {
    const seen = new Set<CivitaiBuzzIncomeCategory>();
    for (const b of timeline) {
      for (const cat of INCOME_STACK_ORDER) {
        if ((b.byCategory[cat] ?? 0) > 0) seen.add(cat);
      }
    }
    return INCOME_STACK_ORDER.filter((cat) => seen.has(cat));
  }, [timeline]);

  const maxVal = useMemo(() => {
    let m = 0;
    for (const b of timeline) {
      if (b.earned > m) m = b.earned;
      if (showSpend && b.spent > m) m = b.spent;
    }
    return Math.max(10, m);
  }, [timeline, showSpend]);

  const plotW = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotH = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;

  const yTicks = useMemo(() => {
    const rawStep = maxVal / 4;
    const mag = Math.pow(10, Math.floor(Math.log10(Math.max(1, rawStep))));
    const niceStep = Math.ceil(rawStep / mag) * mag;
    const top = Math.max(niceStep * 4, maxVal);
    return {
      top,
      ticks: [0, 1, 2, 3, 4].map((i) => Math.round((top / 4) * i)),
    };
  }, [maxVal]);

  const hoveredBucket =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < timeline.length
      ? timeline[hoveredIdx]
      : null;

  const xLabelStride = Math.max(1, Math.ceil(timeline.length / 8));

  return (
    <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 flex flex-col justify-between">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h3 className="text-xs font-semibold text-zinc-100">
            {granularity === 'week' ? 'Weekly' : 'Daily'} Buzz Income by Category
          </h3>
          <p className="text-[11px] text-zinc-500">
            {fromFallbackReport
              ? 'Showing summary Buzz totals until ledger sync completes'
              : 'Hover bars for breakdown · click a legend item to filter ledger'}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowSpend((v) => !v)}
          className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            showSpend
              ? 'bg-rose-500/20 text-rose-200 border border-rose-500/40'
              : 'bg-zinc-800/80 text-zinc-400 hover:text-zinc-200 border border-zinc-700/70'
          }`}
        >
          {showSpend ? 'Spending Shown' : 'Overlay Spending'}
        </button>
      </div>

      {isLoading && timeline.length === 0 ? (
        <div className="h-[248px] rounded-lg bg-zinc-950/60 border border-zinc-800/70 animate-pulse" />
      ) : timeline.length === 0 ? (
        <div className="h-[248px] rounded-lg bg-zinc-950/40 border border-zinc-800/60 flex items-center justify-center text-zinc-500 text-xs">
          No Buzz activity recorded in this window yet.
        </div>
      ) : (
        <div className="relative">
          <svg
            viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
            className="w-full h-[248px] select-none overflow-visible"
            role="img"
            aria-label="Buzz income timeline chart"
            onMouseLeave={() => setHoveredIdx(null)}
          >
            {/* Horizontal gridlines + Y labels */}
            {yTicks.ticks.map((tick) => {
              const y = PAD_TOP + plotH - (tick / yTicks.top) * plotH;
              return (
                <g key={tick}>
                  <line
                    x1={PAD_LEFT}
                    x2={CHART_WIDTH - PAD_RIGHT}
                    y1={y}
                    y2={y}
                    stroke="#27272a"
                    strokeDasharray={tick === 0 ? undefined : '2 3'}
                  />
                  <text
                    x={PAD_LEFT - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    className="fill-zinc-500 text-[10px] font-mono"
                  >
                    {formatBuzzCompact(tick)}
                  </text>
                </g>
              );
            })}

            {/* Stacked bars */}
            {timeline.map((bucket, idx) => {
              const slotW = plotW / Math.max(1, timeline.length);
              const barW = Math.max(3, Math.min(28, slotW * (showSpend ? 0.56 : 0.68)));
              const spendBarW = showSpend ? Math.max(2, Math.min(10, slotW * 0.22)) : 0;
              const groupW = barW + (showSpend ? spendBarW + 2 : 0);
              const x = PAD_LEFT + idx * slotW + (slotW - groupW) / 2;

              let cumY = 0;
              const segments = activeCategories
                .map((cat) => {
                  const val = bucket.byCategory[cat] ?? 0;
                  if (val <= 0) return null;
                  const segH = (val / yTicks.top) * plotH;
                  const y = PAD_TOP + plotH - cumY - segH;
                  cumY += segH;
                  const dimmed =
                    selectedCategory &&
                    selectedCategory !== 'all' &&
                    selectedCategory !== cat;
                  return (
                    <rect
                      key={cat}
                      x={x}
                      y={y}
                      width={barW}
                      height={Math.max(1, segH)}
                      rx={1.5}
                      fill={BUZZ_CATEGORY_COLORS[cat].hex}
                      opacity={dimmed ? 0.22 : hoveredIdx === idx ? 1 : 0.88}
                    />
                  );
                })
                .filter(Boolean);

              const spendH = showSpend && bucket.spent > 0 ? (bucket.spent / yTicks.top) * plotH : 0;

              return (
                <g
                  key={bucket.date}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  className="cursor-pointer"
                >
                  {/* Full-slot invisible hit target for easy hover */}
                  <rect
                    x={PAD_LEFT + idx * slotW}
                    y={PAD_TOP}
                    width={slotW}
                    height={plotH}
                    fill={hoveredIdx === idx ? 'rgba(255,255,255,0.03)' : 'transparent'}
                  />
                  {segments}
                  {showSpend && spendH > 0 && (
                    <rect
                      x={x + barW + 2}
                      y={PAD_TOP + plotH - spendH}
                      width={spendBarW}
                      height={Math.max(1, spendH)}
                      rx={1.5}
                      fill="#fb7185"
                      opacity={hoveredIdx === idx ? 0.95 : 0.72}
                    />
                  )}
                  {idx % xLabelStride === 0 && (
                    <text
                      x={PAD_LEFT + idx * slotW + slotW / 2}
                      y={CHART_HEIGHT - 8}
                      textAnchor="middle"
                      className="fill-zinc-500 text-[10px]"
                    >
                      {bucket.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {/* Floating tooltip */}
          {hoveredBucket && hoveredIdx !== null && (
            <div
              className="pointer-events-none absolute top-2 z-10 w-56 rounded-lg bg-zinc-950/95 border border-zinc-700/90 p-2.5 shadow-xl text-[11px]"
              style={{
                left: hoveredIdx > timeline.length / 2 ? '12px' : undefined,
                right: hoveredIdx <= timeline.length / 2 ? '12px' : undefined,
              }}
            >
              <div className="flex items-center justify-between border-b border-zinc-800 pb-1.5 mb-1.5">
                <span className="font-medium text-zinc-100">
                  {granularity === 'week' ? `Week of ${hoveredBucket.label}` : hoveredBucket.label}
                </span>
                <span className="font-mono tabular-nums text-amber-300 font-semibold">
                  +{hoveredBucket.earned.toLocaleString()}
                </span>
              </div>

              <div className="space-y-1">
                {activeCategories
                  .filter((cat) => (hoveredBucket.byCategory[cat] ?? 0) > 0)
                  .sort((a, b) => (hoveredBucket.byCategory[b] ?? 0) - (hoveredBucket.byCategory[a] ?? 0))
                  .map((cat) => (
                    <div key={cat} className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-zinc-300 truncate">
                        <span
                          className="w-2 h-2 rounded-xs shrink-0"
                          style={{ backgroundColor: BUZZ_CATEGORY_COLORS[cat].hex }}
                        />
                        <span className="truncate">{INCOME_CATEGORY_SHORT_LABELS[cat]}</span>
                      </span>
                      <span className="font-mono tabular-nums text-zinc-200">
                        +{(hoveredBucket.byCategory[cat] ?? 0).toLocaleString()}
                      </span>
                    </div>
                  ))}
              </div>

              {(hoveredBucket.spent > 0 || showSpend) && (
                <div className="mt-1.5 pt-1.5 border-t border-zinc-800 flex items-center justify-between text-zinc-400">
                  <span>Spent / Net</span>
                  <span className="font-mono tabular-nums">
                    <span className="text-rose-300">-{hoveredBucket.spent.toLocaleString()}</span>
                    <span className="mx-1 text-zinc-600">·</span>
                    <span className={hoveredBucket.net >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                      {hoveredBucket.net >= 0 ? '+' : ''}
                      {hoveredBucket.net.toLocaleString()}
                    </span>
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Interactive category legend */}
      {activeCategories.length > 0 && (
        <div className="mt-3 pt-2.5 border-t border-zinc-800/80 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {activeCategories.map((cat) => {
            const isSelected = selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => onSelectCategory(isSelected ? null : cat)}
                className={`inline-flex items-center gap-1.5 text-[11px] transition-opacity cursor-pointer whitespace-nowrap ${
                  selectedCategory && !isSelected
                    ? 'opacity-45 hover:opacity-85 text-zinc-400'
                    : 'text-zinc-300 hover:text-zinc-100'
                }`}
              >
                <span
                  className="w-2.5 h-2.5 rounded-xs shrink-0"
                  style={{ backgroundColor: BUZZ_CATEGORY_COLORS[cat].hex }}
                />
                <span>{INCOME_CATEGORY_SHORT_LABELS[cat]}</span>
              </button>
            );
          })}
          {showSpend && (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-rose-300/90 whitespace-nowrap">
              <span className="w-2.5 h-2.5 rounded-xs shrink-0 bg-rose-400" />
              <span>Spending</span>
            </span>
          )}
        </div>
      )}
    </section>
  );
};
