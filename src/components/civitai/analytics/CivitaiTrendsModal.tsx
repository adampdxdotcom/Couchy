import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Flame,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Tag,
  X,
} from 'lucide-react';
import { api } from '../../../api/client.ts';
import type {
  CivitaiTrendsDomain,
  CivitaiTrendsModelType,
  CivitaiTrendsPeriod,
  CivitaiTrendsSummaryResponse,
} from '../../../shared/civitaiTrendsTypes.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';
import { useCivitaiRedDomain } from '../civitaiDomainPref.ts';
import { formatCompactNumber as fmtCompact } from '../civitaiFormatters.ts';

interface CivitaiTrendsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const PERIOD_OPTIONS: ReadonlyArray<{ value: CivitaiTrendsPeriod; label: string }> = [
  { value: 'Day', label: 'Day' },
  { value: 'Week', label: 'Week' },
  { value: 'Month', label: 'Month' },
];

const MODEL_TYPE_OPTIONS: ReadonlyArray<{ value: CivitaiTrendsModelType; label: string }> = [
  { value: 'All', label: 'All' },
  { value: 'LORA', label: 'LoRAs' },
  { value: 'Checkpoint', label: 'Checkpoints' },
];

/**
 * Compact text-only modal showing hot Civitai base models and trending tags
 * aggregated from Civitai's top trending models for the chosen timeframe.
 */
export const CivitaiTrendsModal: React.FC<CivitaiTrendsModalProps> = ({ isOpen, onClose }) => {
  const { useRedDomain } = useCivitaiRedDomain();
  const [period, setPeriod] = useState<CivitaiTrendsPeriod>('Week');
  const [modelType, setModelType] = useState<CivitaiTrendsModelType>('All');
  const [domain, setDomain] = useState<CivitaiTrendsDomain>(() =>
    useRedDomain ? 'civitai.red' : 'civitai.com'
  );
  const [tagFilter, setTagFilter] = useState('');
  const [data, setData] = useState<CivitaiTrendsSummaryResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadTrends = useCallback(
    async (forceRefresh = false) => {
      setIsLoading(true);
      setError(null);
      try {
        const res = await api.getCivitaiTrends({
          period,
          modelType,
          domain,
          refresh: forceRefresh,
        });
        setData(res);
      } catch (err: unknown) {
        setError(getErrorMessage(err, 'Failed to load Civitai trends.'));
      } finally {
        setIsLoading(false);
      }
    },
    [period, modelType, domain]
  );

  useEffect(() => {
    if (!isOpen) return;
    void loadTrends(false);
  }, [isOpen, loadTrends]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const filteredTags = useMemo(() => {
    const tags = data?.tags || [];
    const q = tagFilter.trim().toLowerCase();
    if (!q) return tags;
    return tags.filter(
      (t) =>
        t.tag.toLowerCase().includes(q) ||
        t.sampleModels.some((m) => m.toLowerCase().includes(q))
    );
  }, [data?.tags, tagFilter]);

  if (!isOpen) return null;

  const activeDomain = data?.domain ?? domain;
  const maxBaseCount = Math.max(1, ...(data?.baseModels || []).map((b) => b.count));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="civitai-trends-modal-title"
    >
      <div
        className="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-4 py-3 border-b border-zinc-800/80 flex items-center justify-between gap-3 bg-zinc-900/50">
          <div className="flex items-center gap-2 min-w-0">
            <Flame className="w-4 h-4 text-amber-400 shrink-0" />
            <div className="min-w-0">
              <h3
                id="civitai-trends-modal-title"
                className="text-sm font-semibold text-zinc-100 truncate"
              >
                Trending on Civitai
              </h3>
              <p className="text-[11px] text-zinc-400 truncate">
                Hot base models &amp; tags across top downloaded models
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Trending modal"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/80 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Filter Controls */}
        <div className="px-4 py-2.5 border-b border-zinc-800/70 flex flex-wrap items-center justify-between gap-2 bg-zinc-950">
          <div className="flex flex-wrap items-center gap-2">
            {/* Period Toggle */}
            <div className="inline-flex items-center rounded-lg bg-zinc-900 border border-zinc-800 p-0.5">
              {PERIOD_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setPeriod(opt.value)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    period === opt.value
                      ? 'bg-indigo-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Model Type Toggle */}
            <div className="inline-flex items-center rounded-lg bg-zinc-900 border border-zinc-800 p-0.5">
              {MODEL_TYPE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setModelType(opt.value)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    modelType === opt.value
                      ? 'bg-zinc-800 text-zinc-100'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Domain Toggle */}
            <div className="inline-flex items-center rounded-lg bg-zinc-900 border border-zinc-800 p-0.5">
              {(['civitai.com', 'civitai.red'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDomain(d)}
                  className={`px-2 py-1 rounded-md text-[11px] font-mono transition-colors cursor-pointer ${
                    domain === d
                      ? d === 'civitai.red'
                        ? 'bg-rose-500/20 text-rose-200'
                        : 'bg-zinc-800 text-zinc-100'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {d === 'civitai.red' ? '.red' : '.com'}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadTrends(true)}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-xs font-medium text-zinc-200 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {isLoading && !data ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
              <span>Fetching trending tags &amp; base models…</span>
            </div>
          ) : data && data.sampledModels === 0 ? (
            <div className="py-10 text-center text-xs text-zinc-500">
              No trending models returned for this filter combination.
            </div>
          ) : (
            data && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Column 1: Hot Base Models */}
                <section className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                      <Layers className="w-3.5 h-3.5 text-indigo-400" />
                      <span>Hot Base Models</span>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums text-zinc-500">
                      share of top {data.sampledModels}
                    </span>
                  </div>

                  <div className="space-y-2.5">
                    {data.baseModels.map((bm) => {
                      const barWidth = Math.max(4, Math.round((bm.count / maxBaseCount) * 100));
                      return (
                        <div key={bm.baseModel} className="space-y-1">
                          <div className="flex items-baseline justify-between gap-2 text-xs">
                            <span className="font-medium text-zinc-100 truncate">
                              {bm.baseModel}
                            </span>
                            <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums text-[11px]">
                              <span className="text-zinc-400">{fmtCompact(bm.totalDownloads)} dl</span>
                              <span className="text-indigo-300 font-semibold w-10 text-right">
                                {bm.pct}%
                              </span>
                            </div>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-zinc-800/90 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-indigo-500/85"
                              style={{ width: `${barWidth}%` }}
                            />
                          </div>
                          {bm.topTags.length > 0 && (
                            <div className="text-[10px] text-zinc-500 truncate">
                              {bm.count} {bm.count === 1 ? 'model' : 'models'} ·{' '}
                              {bm.topTags.join(', ')}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>

                {/* Column 2: Hot Tags */}
                <section className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-3.5 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                      <Tag className="w-3.5 h-3.5 text-amber-400" />
                      <span>Hot Tags</span>
                    </div>
                    <div className="relative w-36">
                      <Search className="w-3 h-3 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={tagFilter}
                        onChange={(e) => setTagFilter(e.target.value)}
                        placeholder="Filter tags…"
                        className="w-full pl-6 pr-2 py-1 text-[11px] bg-zinc-950 border border-zinc-800 rounded-md text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  </div>

                  {filteredTags.length === 0 ? (
                    <div className="py-6 text-center text-xs text-zinc-500">
                      No trending tags match &ldquo;{tagFilter}&rdquo;.
                    </div>
                  ) : (
                    <div className="divide-y divide-zinc-800/60 max-h-[360px] overflow-y-auto pr-1">
                      {filteredTags.map((entry, idx) => {
                        const tagUrl = `https://${activeDomain}/models?tag=${encodeURIComponent(entry.tag)}`;
                        const tooltip =
                          entry.sampleModels.length > 0
                            ? `Seen on: ${entry.sampleModels.join(' · ')}`
                            : undefined;
                        return (
                          <a
                            key={entry.tag}
                            href={tagUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={tooltip}
                            className="py-1.5 flex items-center justify-between gap-2 text-xs hover:bg-zinc-800/40 px-1.5 rounded-md transition-colors group"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-[10px] font-mono tabular-nums text-zinc-500 w-4 text-right shrink-0">
                                {idx + 1}
                              </span>
                              <span className="text-zinc-200 group-hover:text-amber-200 truncate">
                                {entry.tag}
                              </span>
                              <ExternalLink className="w-3 h-3 text-zinc-600 group-hover:text-zinc-300 opacity-0 group-hover:opacity-100 shrink-0 transition-opacity" />
                            </div>
                            <div className="flex items-center gap-2.5 shrink-0 font-mono tabular-nums text-[11px]">
                              <span className="text-zinc-500">
                                {fmtCompact(entry.totalDownloads)} dl
                              </span>
                              <span className="text-amber-300/90 w-9 text-right">
                                {entry.count}
                              </span>
                            </div>
                          </a>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>
            )
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2 border-t border-zinc-800/80 bg-zinc-900/40 flex items-center justify-between gap-2 text-[11px] text-zinc-500">
          <span>
            {data
              ? `Sampled top ${data.sampledModels} ${
                  data.modelType === 'All' ? 'models' : data.modelType === 'LORA' ? 'LoRAs' : 'checkpoints'
                } on ${data.domain} (${data.period})`
              : 'Ready'}
          </span>
          {data?.fetchedAt && (
            <span className="font-mono tabular-nums">
              {data.cached ? 'Cached · ' : 'Live · '}
              {new Date(data.fetchedAt).toLocaleTimeString([], {
                hour: 'numeric',
                minute: '2-digit',
              })}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
