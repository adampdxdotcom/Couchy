import React, { useState } from 'react';
import { BarChart3, Download, Loader2, TrendingUp } from 'lucide-react';
import type {
  CivitaiAdvisorBarChartData,
  CivitaiAdvisorChartSpec,
  CivitaiAdvisorLineChartData,
} from '../../../shared/civitaiAdvisorChartTypes.ts';
import { downloadAdvisorChartPng, fmtAdvisorChartVal } from './civitaiAdvisorChartSvg.ts';

interface CivitaiAdvisorInlineChartProps {
  chart: CivitaiAdvisorChartSpec;
}

const FALLBACK_COLORS = ['#818cf8', '#34d399', '#fbbf24', '#f472b6', '#38bdf8', '#a78bfa'];

function pickColor(color: string | undefined, idx: number): string {
  return color && /^#[0-9a-fA-F]{3,8}$/.test(color)
    ? color
    : FALLBACK_COLORS[idx % FALLBACK_COLORS.length];
}

const InlineLineChart: React.FC<{ data: CivitaiAdvisorLineChartData }> = ({ data }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const w = 440;
  const h = 172;
  const padL = 44;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const allVals = data.series.flatMap((s) => s.values.filter((v) => Number.isFinite(v)));
  const rawMin = allVals.length > 0 ? Math.min(...allVals) : 0;
  const rawMax = allVals.length > 0 ? Math.max(...allVals) : 1;
  const minVal = rawMin === rawMax ? Math.max(0, rawMin - 1) : rawMin;
  const maxVal = rawMin === rawMax ? rawMax + 1 : rawMax;
  const range = Math.max(1e-6, maxVal - minVal);
  const count = Math.max(1, data.labels.length);

  const xFor = (i: number) => (count <= 1 ? padL + plotW / 2 : padL + (i / (count - 1)) * plotW);
  const yFor = (v: number) => padT + plotH - ((v - minVal) / range) * plotH;

  const tickFracs = [0, 0.5, 1];
  const labelIndices =
    count <= 4
      ? Array.from({ length: count }, (_, i) => i)
      : [0, Math.round((count - 1) * 0.5), count - 1];

  return (
    <div className="space-y-1.5">
      {data.series.length > 1 && (
        <div className="flex flex-wrap items-center gap-3 text-[10px] text-zinc-400">
          {data.series.map((s, idx) => (
            <span key={s.key} className="inline-flex items-center gap-1.5">
              <svg width="8" height="8" viewBox="0 0 8 8" className="shrink-0" aria-hidden="true">
                <rect width="8" height="8" rx="2" fill={pickColor(s.color, idx)} />
              </svg>
              <span>{s.label}</span>
            </span>
          ))}
        </div>
      )}

      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="w-full h-auto block select-none"
        role="img"
        aria-label="Trend chart"
        onMouseLeave={() => setHoverIdx(null)}
      >
        {tickFracs.map((frac) => {
          const y = padT + plotH - frac * plotH;
          const val = minVal + frac * range;
          return (
            <g key={frac}>
              <line
                x1={padL}
                y1={y}
                x2={w - padR}
                y2={y}
                stroke="#27272a"
                strokeDasharray="3 3"
                strokeWidth={1}
              />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-zinc-500 text-[9px] font-mono"
              >
                {fmtAdvisorChartVal(val)}
              </text>
            </g>
          );
        })}

        {data.series.map((s, sIdx) => {
          const color = pickColor(s.color, sIdx);
          const pts = s.values.map((v, i) => ({ x: xFor(i), y: yFor(v) }));
          if (pts.length === 0) return null;
          const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
          const baseY = padT + plotH;
          const areaD =
            data.series.length === 1 && pts.length > 1
              ? `M ${pts[0].x.toFixed(1)},${baseY} L ${pts
                  .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                  .join(' L ')} L ${pts[pts.length - 1].x.toFixed(1)},${baseY} Z`
              : null;

          return (
            <g key={s.key}>
              {areaD && <path d={areaD} fill={color} fillOpacity={0.14} />}
              {pts.length > 1 && (
                <polyline
                  fill="none"
                  stroke={color}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  points={poly}
                />
              )}
              {pts.length <= 24 &&
                pts.map((p, idx) => (
                  <circle
                    key={idx}
                    cx={p.x}
                    cy={p.y}
                    r={hoverIdx === idx ? 4 : 2.5}
                    fill={color}
                    stroke="#09090b"
                    strokeWidth={1}
                  />
                ))}
            </g>
          );
        })}

        {hoverIdx !== null && hoverIdx < count && (
          <line
            x1={xFor(hoverIdx)}
            y1={padT}
            x2={xFor(hoverIdx)}
            y2={padT + plotH}
            stroke="#52525b"
            strokeDasharray="2 2"
            strokeWidth={1}
          />
        )}

        {/* Invisible hover columns for clean pointer inspection */}
        {data.labels.map((label, idx) => {
          const colW = plotW / count;
          const x = count <= 1 ? padL : xFor(idx) - colW / 2;
          return (
            <rect
              key={`${label}-${idx}`}
              x={Math.max(padL, x)}
              y={padT}
              width={Math.max(6, colW)}
              height={plotH}
              fill="transparent"
              onMouseEnter={() => setHoverIdx(idx)}
            />
          );
        })}

        {Array.from(new Set(labelIndices)).map((idx) => (
          <text
            key={idx}
            x={xFor(idx)}
            y={h - 6}
            textAnchor={idx === 0 ? 'start' : idx === count - 1 ? 'end' : 'middle'}
            className="fill-zinc-400 text-[9px]"
          >
            {data.labels[idx]}
          </text>
        ))}
      </svg>

      {hoverIdx !== null && hoverIdx < count && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-zinc-300 bg-zinc-900/90 border border-zinc-800 rounded-md px-2 py-1">
          <span className="font-mono text-zinc-400">{data.labels[hoverIdx]}</span>
          {data.series.map((s, idx) => (
            <span key={s.key} className="inline-flex items-center gap-1 tabular-nums">
              <svg width="6" height="6" viewBox="0 0 6 6" className="shrink-0" aria-hidden="true">
                <circle cx="3" cy="3" r="3" fill={pickColor(s.color, idx)} />
              </svg>
              <span className="text-zinc-400">{s.label}:</span>
              <span className="font-mono font-medium text-zinc-100">
                {fmtAdvisorChartVal(s.values[hoverIdx] ?? 0)}
                {data.unit ? ` ${data.unit}` : ''}
              </span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

const InlineBarChart: React.FC<{ data: CivitaiAdvisorBarChartData }> = ({ data }) => {
  const items = data.items.slice(0, 8);
  const maxVal = Math.max(1e-6, ...items.map((i) => Math.max(0, Number(i.value) || 0)));

  return (
    <div className="space-y-1.5">
      {items.map((item, idx) => {
        const val = Math.max(0, Number(item.value) || 0);
        const pct = Math.max(3, Math.round((val / maxVal) * 100));
        const color = pickColor(item.color, idx);
        return (
          <div key={`${item.label}-${idx}`} className="space-y-0.5">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-zinc-200 truncate" title={item.label}>
                {item.label}
                {item.sublabel && (
                  <span className="ml-1.5 text-[10px] text-zinc-500">{item.sublabel}</span>
                )}
              </span>
              <span className="font-mono text-[10px] text-zinc-300 shrink-0 tabular-nums">
                {fmtAdvisorChartVal(val)}
                {data.unit ? ` ${data.unit}` : ''}
              </span>
            </div>
            <svg viewBox="0 0 100 6" preserveAspectRatio="none" className="w-full h-1.5 block rounded-full overflow-hidden">
              <rect x="0" y="0" width="100" height="6" rx="3" fill="#18181b" />
              <rect x="0" y="0" width={pct} height="6" rx="3" fill={color} />
            </svg>
          </div>
        );
      })}
    </div>
  );
};

/**
 * Compact inline chart card rendered inside Advisor chat replies with a PNG download action.
 */
export const CivitaiAdvisorInlineChart: React.FC<CivitaiAdvisorInlineChartProps> = ({ chart }) => {
  const [isExporting, setIsExporting] = useState(false);

  const handleDownload = async () => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      await downloadAdvisorChartPng(chart);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="mt-2.5 rounded-lg border border-zinc-800/90 bg-zinc-950/90 p-2.5 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-1.5 min-w-0">
          {chart.data.layout === 'line' ? (
            <TrendingUp className="w-3.5 h-3.5 text-indigo-400 shrink-0 mt-0.5" />
          ) : (
            <BarChart3 className="w-3.5 h-3.5 text-indigo-400 shrink-0 mt-0.5" />
          )}
          <div className="min-w-0">
            <div className="text-[11px] font-semibold text-zinc-100 leading-tight truncate">
              {chart.title}
            </div>
            {chart.subtitle && (
              <div className="text-[10px] text-zinc-400 truncate">{chart.subtitle}</div>
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={isExporting}
          onClick={() => void handleDownload()}
          title="Download high-resolution PNG"
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-300 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
        >
          {isExporting ? (
            <Loader2 className="w-2.5 h-2.5 animate-spin" />
          ) : (
            <Download className="w-2.5 h-2.5" />
          )}
          <span>PNG</span>
        </button>
      </div>

      {chart.data.layout === 'line' ? (
        <InlineLineChart data={chart.data} />
      ) : (
        <InlineBarChart data={chart.data} />
      )}
    </div>
  );
};
