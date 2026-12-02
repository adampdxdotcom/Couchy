import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  Download,
  ExternalLink,
  Heart,
  Layers,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  User,
  Zap,
} from 'lucide-react';
import { api } from '../../api/client.ts';
import type { CharacterProfile } from '../../shared/types.ts';
import type { CivitaiUploadedModelPerformanceItem } from '../../shared/apiTypes.ts';
import { CharacterPortraitImage } from '../character/CharacterPortraitImage.tsx';
import { CivitaiModelPerformanceChart } from './CivitaiModelPerformanceChart.tsx';

interface CivitaiUploadedModelsPerformanceSectionProps {
  characters: CharacterProfile[];
  refreshToken: number;
  onOpenCharacter: (characterId: number) => void;
}

function formatCompact(val: number): string {
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toLocaleString();
}

/**
 * Two-column Uploaded Models Performance dashboard on the Civitai tab:
 * left column displays ALL models uploaded to the user's Civitai account;
 * right column displays separated model & photo metrics, D/W/M/Y trend chart, and version stats.
 */
export const CivitaiUploadedModelsPerformanceSection: React.FC<
  CivitaiUploadedModelsPerformanceSectionProps
> = ({ characters, refreshToken, onOpenCharacter }) => {
  const [items, setItems] = useState<CivitaiUploadedModelPerformanceItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [chartRefreshToken, setChartRefreshToken] = useState<number>(0);

  const charactersById = useMemo(
    () => new Map(characters.map((c) => [c.id, c])),
    [characters]
  );

  const loadPerformance = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setIsRefreshing(true);
    else setIsLoading(true);
    setError(null);
    try {
      const res = await api.getCivitaiUploadedModelsPerformance({ refresh: forceRefresh });
      setItems(res.items);
      setSelectedId((prev) => {
        if (prev && res.items.some((item) => item.civitaiId === prev)) return prev;
        return res.items[0]?.civitaiId ?? null;
      });
      setChartRefreshToken((t) => t + 1);
    } catch (err: any) {
      setError(err?.message || 'Failed to load uploaded Civitai models.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadPerformance(refreshToken > 0);
  }, [loadPerformance, refreshToken]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.type.toLowerCase().includes(q) ||
        item.civitaiId.includes(q) ||
        (item.linkedCharacter?.name.toLowerCase().includes(q) ?? false)
    );
  }, [items, searchQuery]);

  const selectedModel = useMemo(
    () =>
      items.find((i) => i.civitaiId === selectedId) ??
      filteredItems[0] ??
      items[0] ??
      null,
    [items, filteredItems, selectedId]
  );

  const renderThumbnail = (item: CivitaiUploadedModelPerformanceItem, className: string) => {
    const linkedChar = item.linkedCharacter
      ? charactersById.get(item.linkedCharacter.id) ?? null
      : null;
    const portraitSrc =
      linkedChar?.portraitThumbnailUrl || item.linkedCharacter?.portraitThumbnailUrl || null;

    if (portraitSrc) {
      return (
        <CharacterPortraitImage
          src={portraitSrc}
          alt={item.name}
          crop={linkedChar?.portraitCrop ?? null}
          className={className}
          loading="lazy"
        />
      );
    }
    if (item.previewUrl) {
      return (
        <img
          src={item.previewUrl}
          alt={item.name}
          referrerPolicy="no-referrer"
          loading="lazy"
          className={className}
        />
      );
    }
    return (
      <div className="w-full h-full flex items-center justify-center bg-zinc-950 text-zinc-600">
        <Layers className="w-7 h-7" />
      </div>
    );
  };

  return (
    <section className="space-y-3">
      {/* Section Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-display font-semibold text-zinc-100 flex items-center gap-2">
            <span>My Uploaded Models</span>
            <span className="text-[11px] font-mono tabular-nums text-zinc-400 font-normal">
              ({items.length})
            </span>
          </h3>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            Select an uploaded Civitai model to inspect downloads, separated model &amp; photo reactions, and historical trends.
          </p>
        </div>

        <button
          type="button"
          disabled={isRefreshing || isLoading}
          onClick={() => void loadPerformance(true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-200 text-[11px] font-medium cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          <span>{isRefreshing ? 'Syncing…' : 'Sync Stats'}</span>
        </button>
      </div>

      {/* Loading / Error / Empty States */}
      {isLoading && items.length === 0 ? (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl py-12 flex items-center justify-center gap-2.5 text-zinc-400 text-xs">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
          <span>Loading your uploaded Civitai models…</span>
        </div>
      ) : error && items.length === 0 ? (
        <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 text-rose-200 text-xs">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadPerformance(true)}
            className="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-zinc-100 font-medium cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-8 text-center text-zinc-400 text-xs">
          No uploaded models were found on your Civitai account yet.
        </div>
      ) : (
        /* Two-Column Performance Layout */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left Column: User's Uploaded Models Gallery */}
          <div className="lg:col-span-5 space-y-2.5">
            {items.length > 6 && (
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter uploaded models…"
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 focus:border-indigo-500/60 focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500"
                />
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5 max-h-[760px] overflow-y-auto pr-1">
              {filteredItems.map((item) => {
                const isSelected = selectedModel?.civitaiId === item.civitaiId;
                return (
                  <button
                    key={item.civitaiId}
                    type="button"
                    onClick={() => setSelectedId(item.civitaiId)}
                    className={`group text-left rounded-xl overflow-hidden border transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-zinc-900 border-indigo-500 ring-1 ring-indigo-500/40'
                        : 'bg-zinc-900/70 border-zinc-800 hover:border-zinc-700'
                    }`}
                  >
                    <div className="relative aspect-[4/5] bg-zinc-950 overflow-hidden">
                      {renderThumbnail(item, 'w-full h-full object-cover')}
                      <div className="absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-zinc-950/90 via-zinc-950/40 to-transparent" />
                      <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-zinc-950/85 border border-zinc-800 text-[10px] font-mono text-zinc-300">
                        {item.type}
                      </span>
                      <div className="absolute bottom-2 inset-x-2 flex items-center justify-between gap-1 text-[10px] font-mono tabular-nums text-zinc-200">
                        <span className="inline-flex items-center gap-1">
                          <Download className="w-3 h-3 text-indigo-400" />
                          {formatCompact(item.stats.downloadCount)}
                        </span>
                        <span className="inline-flex items-center gap-2">
                          <span className="inline-flex items-center gap-0.5 text-emerald-300">
                            <ThumbsUp className="w-2.5 h-2.5" />
                            {formatCompact(item.stats.thumbsUpCount)}
                          </span>
                          {item.stats.photoReactionCount > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-amber-300">
                              <Heart className="w-2.5 h-2.5" />
                              {formatCompact(item.stats.photoReactionCount)}
                            </span>
                          )}
                        </span>
                      </div>
                    </div>

                    <div className="px-2.5 py-2">
                      <div className="text-xs font-medium text-zinc-100 truncate">{item.name}</div>
                      <div className="text-[10px] text-zinc-500 truncate mt-0.5">
                        {item.linkedCharacter
                          ? item.linkedCharacter.name
                          : `${item.versions.length} ${item.versions.length === 1 ? 'version' : 'versions'}`}
                      </div>
                    </div>
                  </button>
                );
              })}

              {filteredItems.length === 0 && (
                <div className="col-span-2 py-8 text-center text-xs text-zinc-500 bg-zinc-900 border border-zinc-800 rounded-xl">
                  No uploaded models match &ldquo;{searchQuery}&rdquo;.
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Selected Model Stats + Trend Chart + Versions */}
          {selectedModel && (
            <div className="lg:col-span-7 bg-zinc-900 border border-zinc-800 rounded-xl divide-y divide-zinc-800/80">
              {/* Selected Model Header */}
              <div className="p-4 flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-12 h-12 rounded-lg overflow-hidden border border-zinc-800 bg-zinc-950 shrink-0">
                    {renderThumbnail(selectedModel, 'w-full h-full object-cover')}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-sm font-display font-semibold text-zinc-100 truncate">
                        {selectedModel.name}
                      </h4>
                      <span className="px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-800 font-mono text-[10px] text-zinc-400">
                        #{selectedModel.civitaiId}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-800 font-mono text-[10px] text-zinc-300">
                        {selectedModel.type}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">
                      {selectedModel.versions.length}{' '}
                      {selectedModel.versions.length === 1 ? 'version' : 'versions'}
                      {selectedModel.linkedCharacter
                        ? ` · Character: ${selectedModel.linkedCharacter.name}`
                        : ' · Not linked to a local character'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {selectedModel.linkedCharacter && (
                    <button
                      type="button"
                      onClick={() => onOpenCharacter(selectedModel.linkedCharacter!.id)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 text-[11px] font-medium cursor-pointer"
                    >
                      <User className="w-3.5 h-3.5 text-zinc-400" />
                      <span>Character</span>
                    </button>
                  )}
                  <a
                    href={selectedModel.civitaiUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium"
                  >
                    <span>Civitai</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>

              {/* Separated Metrics Grid */}
              <div className="p-4 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3.5">
                <div>
                  <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                    <Download className="w-3.5 h-3.5 text-indigo-400" />
                    <span>Downloads</span>
                  </div>
                  <div className="text-base font-display font-semibold font-mono tabular-nums text-zinc-100 mt-0.5">
                    {selectedModel.stats.downloadCount.toLocaleString()}
                  </div>
                </div>

                <div>
                  <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                    <ThumbsUp className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Model Thumbs Up</span>
                  </div>
                  <div className="flex items-baseline gap-2 mt-0.5">
                    <span className="text-base font-display font-semibold font-mono tabular-nums text-emerald-300">
                      {selectedModel.stats.thumbsUpCount.toLocaleString()}
                    </span>
                    {selectedModel.stats.thumbsDownCount > 0 && (
                      <span className="inline-flex items-center gap-0.5 text-[11px] font-mono tabular-nums text-zinc-500">
                        <ThumbsDown className="w-3 h-3" />
                        {selectedModel.stats.thumbsDownCount.toLocaleString()}
                      </span>
                    )}
                  </div>
                </div>

                <div>
                  <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                    <Heart className="w-3.5 h-3.5 text-amber-400" />
                    <span>Photo Reactions</span>
                  </div>
                  <div className="flex items-baseline gap-1.5 mt-0.5">
                    <span className="text-base font-display font-semibold font-mono tabular-nums text-amber-300">
                      {selectedModel.stats.photoReactionCount.toLocaleString()}
                    </span>
                    <span className="text-[10px] text-zinc-500">
                      {selectedModel.stats.publishedPostCount > 0
                        ? `(${selectedModel.stats.publishedPostCount} ${
                            selectedModel.stats.publishedPostCount === 1 ? 'post' : 'posts'
                          })`
                        : '(no linked posts)'}
                    </span>
                  </div>
                </div>

                <div>
                  <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                    <Bookmark className="w-3.5 h-3.5 text-zinc-400" />
                    <span>Collections</span>
                  </div>
                  <div className="text-sm font-mono font-semibold tabular-nums text-zinc-100 mt-0.5">
                    {selectedModel.stats.collectedCount.toLocaleString()}
                  </div>
                </div>

                <div>
                  <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                    <MessageSquare className="w-3.5 h-3.5 text-zinc-400" />
                    <span>Comments</span>
                  </div>
                  <div className="flex items-baseline gap-1.5 mt-0.5 font-mono tabular-nums">
                    <span className="text-sm font-semibold text-zinc-100">
                      {selectedModel.stats.commentCount.toLocaleString()}
                    </span>
                    <span className="text-[10px] text-zinc-500 font-sans">
                      model
                      {selectedModel.stats.photoCommentCount > 0
                        ? ` · ${selectedModel.stats.photoCommentCount.toLocaleString()} post`
                        : ''}
                    </span>
                  </div>
                </div>

                <div>
                  <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                    {selectedModel.stats.generationCount > 0 ? (
                      <>
                        <Sparkles className="w-3.5 h-3.5 text-zinc-400" />
                        <span>Generations / Buzz</span>
                      </>
                    ) : (
                      <>
                        <Zap className="w-3.5 h-3.5 text-amber-400" />
                        <span>Buzz Tipped</span>
                      </>
                    )}
                  </div>
                  <div className="flex items-baseline gap-2 mt-0.5 font-mono tabular-nums">
                    {selectedModel.stats.generationCount > 0 ? (
                      <>
                        <span className="text-sm font-semibold text-zinc-100">
                          {formatCompact(selectedModel.stats.generationCount)}
                        </span>
                        <span className="text-[11px] text-amber-300">
                          ⚡ {selectedModel.stats.tippedAmountCount.toLocaleString()}
                        </span>
                      </>
                    ) : (
                      <span className="text-sm font-semibold text-zinc-100">
                        {selectedModel.stats.tippedAmountCount.toLocaleString()}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* D/W/M/Y Trend Chart */}
              <div className="p-4">
                <CivitaiModelPerformanceChart
                  civitaiModelId={selectedModel.civitaiId}
                  refreshToken={chartRefreshToken}
                />
              </div>

              {/* Version Breakdown Table */}
              {selectedModel.versions.length > 0 && (
                <div className="p-4 space-y-2">
                  <div className="text-[11px] font-medium text-zinc-400 uppercase tracking-wider">
                    Versions ({selectedModel.versions.length})
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead>
                        <tr className="border-b border-zinc-800/80 text-zinc-500">
                          <th className="py-1.5 pr-3 font-medium">Version</th>
                          <th className="py-1.5 pr-3 font-medium">Base Model</th>
                          <th className="py-1.5 pr-3 font-medium text-right">Downloads</th>
                          <th className="py-1.5 pr-2 font-medium text-right">Thumbs Up</th>
                          <th className="py-1.5 w-6" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/60">
                        {selectedModel.versions.map((ver) => (
                          <tr key={ver.versionId} className="text-zinc-200">
                            <td className="py-1.5 pr-3 font-medium truncate max-w-[180px]">
                              {ver.versionName}
                            </td>
                            <td className="py-1.5 pr-3 text-zinc-400">
                              {ver.baseModel || '—'}
                            </td>
                            <td className="py-1.5 pr-3 text-right font-mono tabular-nums">
                              {ver.downloadCount.toLocaleString()}
                            </td>
                            <td className="py-1.5 pr-2 text-right font-mono tabular-nums text-emerald-300">
                              {ver.thumbsUpCount.toLocaleString()}
                            </td>
                            <td className="py-1.5 text-right">
                              <a
                                href={ver.civitaiUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                title="Open version on Civitai"
                                className="inline-flex text-zinc-500 hover:text-zinc-200"
                              >
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
