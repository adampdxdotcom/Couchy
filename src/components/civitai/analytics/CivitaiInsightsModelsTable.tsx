import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Layers } from 'lucide-react';
import type { CivitaiDigestModelRow } from '../../../shared/civitaiAnalyticsDigestTypes.ts';

interface CivitaiInsightsModelsTableProps {
  models: CivitaiDigestModelRow[];
  windowDays: number;
}

function fmtPct(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return '—';
  return `${(ratio * 100).toFixed(1)}%`;
}

function fmtNum(val: number): string {
  return val.toLocaleString();
}

/**
 * Displays per-model conversion ratios (thumbs-up %, collect %, gen/download),
 * window download velocity, Buzz compensation, and expandable per-version splits.
 */
export const CivitaiInsightsModelsTable: React.FC<CivitaiInsightsModelsTableProps> = ({
  models,
  windowDays,
}) => {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/70 overflow-hidden">
      <div className="px-4 py-3 border-b border-zinc-800/80 flex items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-zinc-100">Model Stickiness & Conversion Ratios</h3>
          <p className="text-[11px] text-zinc-400">
            Delta & velocity over last {windowDays}d, plus lifetime conversion efficiency
          </p>
        </div>
        <span className="text-[11px] text-zinc-400 tabular-nums">{models.length} models</span>
      </div>

      {models.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs text-zinc-500">
          No model metric snapshots recorded yet. Run a sync on Model Stats or Growth to populate.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-zinc-800/80 text-[10px] uppercase tracking-wider text-zinc-400 bg-zinc-950/40">
                <th className="py-2 px-3 font-medium">Model</th>
                <th className="py-2 px-2.5 font-medium text-right">Downloads</th>
                <th className="py-2 px-2.5 font-medium text-right">{windowDays}d Δ</th>
                <th className="py-2 px-2.5 font-medium text-right">DL/day</th>
                <th
                  className="py-2 px-2.5 font-medium text-right"
                  title="Model thumbs-up divided by total downloads"
                >
                  Like %
                </th>
                <th
                  className="py-2 px-2.5 font-medium text-right"
                  title="Model collections divided by total downloads"
                >
                  Collect %
                </th>
                <th
                  className="py-2 px-2.5 font-medium text-right"
                  title="On-site generations per download"
                >
                  Gen/DL
                </th>
                <th
                  className="py-2 px-3 font-medium text-right"
                  title={`Generation Buzz earned (compensation + tips) over last ${windowDays}d`}
                >
                  Buzz ({windowDays}d)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/60">
              {models.map((m) => {
                const hasVersions = m.versions.length > 0;
                const isOpen = expandedIds.has(m.civitaiModelId);
                return (
                  <React.Fragment key={m.civitaiModelId}>
                    <tr
                      onClick={() => hasVersions && toggleExpand(m.civitaiModelId)}
                      className={`hover:bg-zinc-800/35 transition-colors ${
                        hasVersions ? 'cursor-pointer' : ''
                      }`}
                    >
                      <td className="py-2 px-3">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {hasVersions ? (
                            isOpen ? (
                              <ChevronDown className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                            )
                          ) : (
                            <span className="w-3.5 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="font-medium text-zinc-100 truncate max-w-[220px]">
                              {m.name}
                            </div>
                            {m.characterName && (
                              <div className="text-[10px] text-zinc-400 truncate">
                                {m.characterName}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-2 px-2.5 text-right tabular-nums text-zinc-200">
                        {fmtNum(m.downloadsTotal)}
                      </td>
                      <td className="py-2 px-2.5 text-right tabular-nums">
                        {m.downloadsDelta > 0 ? (
                          <span className="text-emerald-400">+{fmtNum(m.downloadsDelta)}</span>
                        ) : (
                          <span className="text-zinc-500">0</span>
                        )}
                      </td>
                      <td className="py-2 px-2.5 text-right tabular-nums text-zinc-300">
                        {m.downloadsPerDay.toFixed(1)}
                      </td>
                      <td className="py-2 px-2.5 text-right tabular-nums text-zinc-300">
                        {fmtPct(m.thumbsUpRate)}
                      </td>
                      <td className="py-2 px-2.5 text-right tabular-nums text-zinc-300">
                        {fmtPct(m.collectRate)}
                      </td>
                      <td className="py-2 px-2.5 text-right tabular-nums text-zinc-300">
                        {m.genPerDownload !== null ? `${m.genPerDownload.toFixed(2)}×` : '—'}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums">
                        {m.buzzCompWindow > 0 ? (
                          <span className="text-amber-300">{fmtNum(m.buzzCompWindow)}</span>
                        ) : (
                          <span className="text-zinc-500">—</span>
                        )}
                      </td>
                    </tr>

                    {isOpen &&
                      m.versions.map((v) => (
                        <tr
                          key={v.versionId}
                          className="bg-zinc-950/50 text-[11px] text-zinc-400"
                        >
                          <td className="py-1.5 pl-9 pr-3">
                            <span className="inline-flex items-center gap-1.5">
                              <Layers className="w-3 h-3 text-zinc-500 shrink-0" />
                              <span className="text-zinc-300">{v.versionName}</span>
                              {v.baseModel && (
                                <span className="text-[10px] text-zinc-500">· {v.baseModel}</span>
                              )}
                            </span>
                          </td>
                          <td className="py-1.5 px-2.5 text-right tabular-nums">
                            {fmtNum(v.downloadsTotal)}
                          </td>
                          <td className="py-1.5 px-2.5 text-right tabular-nums text-emerald-400/80">
                            {v.downloadsDelta > 0 ? `+${fmtNum(v.downloadsDelta)}` : '0'}
                          </td>
                          <td className="py-1.5 px-2.5 text-right text-zinc-600">—</td>
                          <td className="py-1.5 px-2.5 text-right tabular-nums">
                            {v.downloadsTotal > 0
                              ? fmtPct(v.thumbsUpTotal / v.downloadsTotal)
                              : '—'}
                          </td>
                          <td className="py-1.5 px-2.5 text-right text-zinc-600">—</td>
                          <td className="py-1.5 px-2.5 text-right text-zinc-600">—</td>
                          <td className="py-1.5 px-3 text-right tabular-nums text-amber-300/80">
                            {v.buzzCompWindow > 0 ? fmtNum(v.buzzCompWindow) : '—'}
                          </td>
                        </tr>
                      ))}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
