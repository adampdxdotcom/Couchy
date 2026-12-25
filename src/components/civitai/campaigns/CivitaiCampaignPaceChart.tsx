import React, { useMemo, useState } from 'react';
import type {
  CivitaiCampaignMetricKind,
  CivitaiCampaignPacePoint,
  CivitaiCampaignPaceStatus,
} from '../../../shared/civitaiCampaignTypes.ts';
import { formatCampaignMetricValue, getPaceMeta } from './campaignUiHelpers.ts';

interface CivitaiCampaignPaceChartProps {
  series: CivitaiCampaignPacePoint[];
  metricKind: CivitaiCampaignMetricKind;
  unitLabel: string;
  lowerIsBetter: boolean;
  paceStatus: CivitaiCampaignPaceStatus;
  compact?: boolean;
}

/**
 * Ghost-Pace inline SVG sparkline plotting real telemetry against the linear
 * target pace curve, inverting the vertical axis cleanly for leaderboard ranks.
 */
export const CivitaiCampaignPaceChart: React.FC<CivitaiCampaignPaceChartProps> = ({
  series,
  metricKind,
  unitLabel,
  lowerIsBetter,
  paceStatus,
  compact = false,
}) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const paceMeta = getPaceMeta(paceStatus);

  const width = 560;
  const height = compact ? 104 : 136;
  const padX = 14;
  const padTop = 14;
  const padBottom = 22;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;

  const geometry = useMemo(() => {
    if (series.length === 0) return null;
    const allValues: number[] = [];
    for (const pt of series) {
      allValues.push(pt.targetPaceValue);
      if (pt.actualValue !== null && Number.isFinite(pt.actualValue)) {
        allValues.push(pt.actualValue);
      }
    }
    const rawMin = Math.min(...allValues);
    const rawMax = Math.max(...allValues);
    const span = rawMax - rawMin || Math.max(1, Math.abs(rawMax) * 0.1 || 10);
    const minVal = rawMin - span * 0.12;
    const maxVal = rawMax + span * 0.12;

    const xFor = (idx: number) =>
      series.length === 1 ? padX + plotW / 2 : padX + (idx / (series.length - 1)) * plotW;

    const yFor = (val: number) => {
      const ratio = (val - minVal) / (maxVal - minVal || 1);
      // Lower rank numbers (e.g. #10) sit higher on the chart than #50
      return lowerIsBetter ? padTop + ratio * plotH : padTop + (1 - ratio) * plotH;
    };

    const ghostPath = series
      .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yFor(pt.targetPaceValue).toFixed(1)}`)
      .join(' ');

    const actualCoords: Array<{ idx: number; x: number; y: number; val: number }> = [];
    series.forEach((pt, i) => {
      if (pt.actualValue !== null && Number.isFinite(pt.actualValue)) {
        actualCoords.push({ idx: i, x: xFor(i), y: yFor(pt.actualValue), val: pt.actualValue });
      }
    });

    const actualPath = actualCoords
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');

    const baselineY = padTop + plotH;
    const areaPath =
      actualCoords.length >= 2
        ? `${actualPath} L ${actualCoords[actualCoords.length - 1].x.toFixed(1)} ${baselineY.toFixed(
            1
          )} L ${actualCoords[0].x.toFixed(1)} ${baselineY.toFixed(1)} Z`
        : '';

    return { xFor, yFor, ghostPath, actualPath, areaPath, actualCoords };
  }, [series, lowerIsBetter, plotH, plotW]);

  if (!geometry || series.length === 0) {
    return (
      <div className="rounded-lg bg-zinc-950/60 border border-zinc-800/80 px-3 py-4 text-[11px] text-zinc-500">
        Pace data will populate after your first telemetry snapshot in this campaign window.
      </div>
    );
  }

  const activeIndex = hoveredIdx ?? (geometry.actualCoords[geometry.actualCoords.length - 1]?.idx ?? 0);
  const activePoint = series[activeIndex] ?? series[0];
  const strokeHex =
    paceStatus === 'overdrive'
      ? '#fbbf24'
      : paceStatus === 'ahead'
        ? '#34d399'
        : paceStatus === 'behind'
          ? '#fb7185'
          : '#818cf8';

  const gap =
    activePoint.actualValue !== null
      ? lowerIsBetter
        ? activePoint.targetPaceValue - activePoint.actualValue
        : activePoint.actualValue - activePoint.targetPaceValue
      : null;

  return (
    <div className="rounded-lg bg-zinc-950/70 border border-zinc-800/80 px-3 pt-2.5 pb-2">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 text-[11px]">
        <div className="flex items-center gap-3 text-zinc-400">
          <span className="font-medium text-zinc-200">Ghost-Pace Curve</span>
          <span className="inline-flex items-center gap-1.5 text-zinc-400">
            <span className={`w-2 h-2 rounded-full ${paceMeta.dotClass}`} />
            Actual
          </span>
          <span className="inline-flex items-center gap-1.5 text-zinc-500">
            <span className="w-3 border-t border-dashed border-zinc-500" />
            Target pace
          </span>
        </div>

        <div className="font-mono tabular-nums text-zinc-300 flex items-center gap-2">
          <span className="text-zinc-500">{activePoint.label}</span>
          <span>
            {activePoint.actualValue !== null
              ? formatCampaignMetricValue(activePoint.actualValue, metricKind, unitLabel)
              : 'Future'}
          </span>
          <span className="text-zinc-600">·</span>
          <span className="text-zinc-400">
            Pace {formatCampaignMetricValue(activePoint.targetPaceValue, metricKind)}
          </span>
          {gap !== null && (
            <>
              <span className="text-zinc-600">·</span>
              <span className={gap >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {gap >= 0 ? '+' : ''}
                {Math.round(gap).toLocaleString()}
              </span>
            </>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto block select-none"
        role="img"
        aria-label="Campaign actual progress versus target pace"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        <defs>
          <linearGradient id={`paceFill-${paceStatus}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeHex} stopOpacity="0.22" />
            <stop offset="100%" stopColor={strokeHex} stopOpacity="0.0" />
          </linearGradient>
        </defs>

        {/* Subtle horizontal guide lines */}
        {[0, 0.5, 1].map((frac) => {
          const y = padTop + frac * plotH;
          return (
            <line
              key={frac}
              x1={padX}
              x2={width - padX}
              y1={y}
              y2={y}
              stroke="#27272a"
              strokeWidth="1"
            />
          );
        })}

        {/* Dashed target ghost-pace reference */}
        <path
          d={geometry.ghostPath}
          fill="none"
          stroke="#71717a"
          strokeWidth="1.5"
          strokeDasharray="4 4"
        />

        {/* Soft area fill under actual curve */}
        {geometry.areaPath && (
          <path d={geometry.areaPath} fill={`url(#paceFill-${paceStatus})`} />
        )}

        {/* Solid actual progress curve */}
        {geometry.actualPath && (
          <path
            d={geometry.actualPath}
            fill="none"
            stroke={strokeHex}
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {/* Active hover vertical marker & dot */}
        <line
          x1={geometry.xFor(activeIndex)}
          x2={geometry.xFor(activeIndex)}
          y1={padTop}
          y2={padTop + plotH}
          stroke="#3f3f46"
          strokeWidth="1"
          strokeDasharray="2 2"
        />
        <circle
          cx={geometry.xFor(activeIndex)}
          cy={geometry.yFor(activePoint.targetPaceValue)}
          r="3"
          fill="#71717a"
        />
        {activePoint.actualValue !== null && (
          <circle
            cx={geometry.xFor(activeIndex)}
            cy={geometry.yFor(activePoint.actualValue)}
            r="4"
            fill={strokeHex}
            stroke="#09090b"
            strokeWidth="1.5"
          />
        )}

        {/* Start / midpoint / end date labels */}
        {[0, Math.floor((series.length - 1) / 2), series.length - 1]
          .filter((idx, i, arr) => arr.indexOf(idx) === i)
          .map((idx) => (
            <text
              key={idx}
              x={geometry.xFor(idx)}
              y={height - 5}
              textAnchor={idx === 0 ? 'start' : idx === series.length - 1 ? 'end' : 'middle'}
              fill="#71717a"
              fontSize="10"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            >
              {series[idx].label}
            </text>
          ))}

        {/* Invisible hover hit targets per day */}
        {series.map((pt, idx) => {
          const sliceW = plotW / Math.max(1, series.length);
          const x = Math.max(0, geometry.xFor(idx) - sliceW / 2);
          return (
            <rect
              key={pt.date}
              x={x}
              y={0}
              width={sliceW}
              height={height}
              fill="transparent"
              onMouseEnter={() => setHoveredIdx(idx)}
            />
          );
        })}
      </svg>
    </div>
  );
};
