import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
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
import { api } from '../../../api/client.ts';
import type { AppToastMessage, CharacterProfile } from '../../../shared/types.ts';
import type { CivitaiUploadedModelPerformanceItem } from '../../../shared/apiTypes.ts';
import type { CivitaiPromoteModalPreset } from '../../../shared/civitaiPromoteTypes.ts';
import { CharacterPortraitImage } from '../../character/CharacterPortraitImage.tsx';
import { CivitaiModelPerformanceChart } from './CivitaiModelPerformanceChart.tsx';
import { CivitaiAddToShowcaseButton } from '../showcase/CivitaiAddToShowcaseButton.tsx';
import { useCivitaiRedDomain } from '../civitaiDomainPref.ts';
import { useCivitaiTabRefresh } from '../useCivitaiTabRefresh.ts';
import { formatCompactNumber as formatCompact } from '../civitaiFormatters.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

interface CivitaiUploadedModelsPerformanceSectionProps {
  characters: CharacterProfile[];
  isActive?: boolean;
  refreshToken: number;
  silentRefreshToken?: number;
  onOpenCharacter: (characterId: number) => void;
  onOpenPromoteModel?: (preset: CivitaiPromoteModalPreset) => void;
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
}

/**
 * Full-width Model Stats panel for the Civitai right workspace:
 * selected model stats + D/W/M/Y trend chart on top, and a 6-column,
 * 2-row vertically scrollable model grid directly underneath.
 */
export const CivitaiUploadedModelsPerformanceSection: React.FC<
  CivitaiUploadedModelsPerformanceSectionProps
> = ({
  characters,
  isActive = true,
  refreshToken,
  silentRefreshToken = 0,
  onOpenCharacter,
  onOpenPromoteModel,
  onPushToast,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();
  const [items, setItems] = useState<CivitaiUploadedModelPerformanceItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [chartRefreshToken, setChartRefreshToken] = useState<number>(0);
  const [cardRowHeight, setCardRowHeight] = useState<number | null>(null);

  const firstCardRef = useRef<HTMLButtonElement | null>(null);
  const cardRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const charactersById = useMemo(
    () => new Map(characters.map((c) => [c.id, c])),
    [characters]
  );

  const loadPerformance = useCallback(
    async (forceRefresh = false, options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (!silent) {
        if (forceRefresh) setIsRefreshing(true);
        else setIsLoading(true);
        setError(null);
      }
      try {
        const res = await api.getCivitaiUploadedModelsPerformance({ refresh: forceRefresh });
        setItems(res.items);
        setSelectedId((prev) => {
          if (prev && res.items.some((item) => item.civitaiId === prev)) return prev;
          return res.items[0]?.civitaiId ?? null;
        });
        setChartRefreshToken((t) => t + 1);
      } catch (err: unknown) {
        if (!silent) {
          setError(getErrorMessage(err, 'Failed to load uploaded Civitai models.'));
        }
      } finally {
        if (!silent) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    void loadPerformance(false);
  }, [loadPerformance]);

  useCivitaiTabRefresh({
    isActive,
    refreshToken,
    silentRefreshToken,
    onRefresh: () => void loadPerformance(true),
    onSilentRefresh: () => void loadPerformance(false, { silent: true }),
  });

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

  const activeIndex = useMemo(
    () =>
      selectedModel
        ? filteredItems.findIndex((i) => i.civitaiId === selectedModel.civitaiId)
        : -1,
    [filteredItems, selectedModel]
  );

  const selectedBaseModels = useMemo(() => {
    if (!selectedModel) return '';
    const unique = Array.from(
      new Set(
        selectedModel.versions
          .map((v) => v.baseModel?.trim())
          .filter((b): b is string => Boolean(b))
      )
    );
    return unique.join(' / ');
  }, [selectedModel]);

  // Measure a single card's height so the 2-row scroll cap stays exact across viewport widths.
  useEffect(() => {
    const node = firstCardRef.current;
    if (!node) return;
    const measure = () => {
      const h = node.getBoundingClientRect().height;
      if (h > 0) setCardRowHeight(Math.ceil(h));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [filteredItems.length]);

  const selectByOffset = (delta: -1 | 1) => {
    if (filteredItems.length <= 1) return;
    const baseIdx = activeIndex >= 0 ? activeIndex : 0;
    const nextIdx = (baseIdx + delta + filteredItems.length) % filteredItems.length;
    const nextItem = filteredItems[nextIdx];
    if (!nextItem) return;
    setSelectedId(nextItem.civitaiId);
    cardRefs.current.get(nextItem.civitaiId)?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
    });
  };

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
        <Layers className="w-6 h-6" />
      </div>
    );
  };

  if (isLoading && items.length === 0) {
    return (
      <section className="bg-zinc-900 border border-zinc-800 rounded-xl py-14 flex items-center justify-center gap-2.5 text-zinc-400 text-xs">
        <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
        <span>Loading your uploaded Civitai models…</span>
      </section>
    );
  }

  if (error && items.length === 0) {
    return (
      <section className="bg-rose-500/10 border border-rose-500/30 rounded-xl px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 text-rose-200 text-xs">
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
      </section>
    );
  }

  if (items.length === 0) {
    return (
      <section className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-10 text-center text-zinc-400 text-xs">
        No uploaded models were found on your Civitai account yet.
      </section>
    );
  }

  return (
    <section className="space-y-4">
      {/* 1. Top Panel: Selected Model Stats & Full-Width D/W/M/Y Trend Chart */}
      {selectedModel && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl divide-y divide-zinc-800/80">
          {/* Selected Model Header + Prev/Next & Sync Controls */}
          <div className="p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-lg overflow-hidden border border-zinc-800 bg-zinc-950 shrink-0">
                {renderThumbnail(selectedModel, 'w-full h-full object-cover')}
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-display font-semibold text-zinc-100 truncate">
                  {selectedModel.name}
                </h3>
                <div className="text-[11px] text-zinc-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5">
                  <span className="font-mono tabular-nums text-zinc-500">
                    #{selectedModel.civitaiId}
                  </span>
                  <span aria-hidden="true" className="text-zinc-600">·</span>
                  <span>{selectedModel.type}</span>
                  {selectedBaseModels && (
                    <>
                      <span aria-hidden="true" className="text-zinc-600">·</span>
                      <span>{selectedBaseModels}</span>
                    </>
                  )}
                  <span aria-hidden="true" className="text-zinc-600">·</span>
                  <span>
                    {selectedModel.versions.length}{' '}
                    {selectedModel.versions.length === 1 ? 'version' : 'versions'}
                  </span>
                  {selectedModel.linkedCharacter && (
                    <>
                      <span aria-hidden="true" className="text-zinc-600">·</span>
                      <span className="text-zinc-300">{selectedModel.linkedCharacter.name}</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {filteredItems.length > 1 && (
                <div className="inline-flex items-center rounded-lg bg-zinc-950 border border-zinc-800 p-0.5">
                  <button
                    type="button"
                    onClick={() => selectByOffset(-1)}
                    title="Previous model"
                    className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <span className="px-1.5 font-mono tabular-nums text-[10px] text-zinc-400 whitespace-nowrap">
                    {activeIndex >= 0 ? activeIndex + 1 : 1}/{filteredItems.length}
                  </span>
                  <button
                    type="button"
                    onClick={() => selectByOffset(1)}
                    title="Next model"
                    className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <button
                type="button"
                disabled={isRefreshing || isLoading}
                onClick={() => void loadPerformance(true)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 text-[11px] font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                <span>{isRefreshing ? 'Syncing…' : 'Sync Stats'}</span>
              </button>

              {selectedModel.linkedCharacter && (
                <button
                  type="button"
                  onClick={() => onOpenCharacter(selectedModel.linkedCharacter!.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 text-[11px] font-medium cursor-pointer whitespace-nowrap shrink-0"
                >
                  <User className="w-3.5 h-3.5 text-zinc-400" />
                  <span>Character</span>
                </button>
              )}

              {Number.isInteger(Number(selectedModel.civitaiId)) &&
                Number(selectedModel.civitaiId) > 0 && (
                  <CivitaiAddToShowcaseButton
                    entityType="Model"
                    entityId={Number(selectedModel.civitaiId)}
                    onPushToast={onPushToast}
                  />
                )}

              {onOpenPromoteModel && (
                <button
                  type="button"
                  onClick={() => {
                    const latestVer = selectedModel.versions[0];
                    const verNum = latestVer ? Number(latestVer.versionId) : null;
                    onOpenPromoteModel({
                      civitaiModelId: selectedModel.civitaiId,
                      modelVersionId:
                        verNum && Number.isInteger(verNum) && verNum > 0 ? verNum : null,
                      modelName: selectedModel.name,
                    });
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-indigo-500/50 hover:border-indigo-400 text-indigo-200 text-[11px] font-medium cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                >
                  <CalendarPlus className="w-3.5 h-3.5" />
                  <span>Promote Model</span>
                </button>
              )}

              <a
                href={resolveUrl(selectedModel.civitaiUrl)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium whitespace-nowrap shrink-0"
              >
                <span>Civitai</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>

          {/* Separated Metrics Strip (6-column responsive row across full width) */}
          <div className="p-4 grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-x-4 gap-y-3">
            <div>
              <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                <Download className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <span>Downloads</span>
              </div>
              <div className="text-base font-display font-semibold font-mono tabular-nums text-zinc-100 mt-0.5">
                {selectedModel.stats.downloadCount.toLocaleString()}
              </div>
            </div>

            <div>
              <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                <ThumbsUp className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Model Thumbs</span>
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
                <Heart className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>Photo Reactions</span>
              </div>
              <div className="flex items-baseline gap-1.5 mt-0.5">
                <span className="text-base font-display font-semibold font-mono tabular-nums text-amber-300">
                  {selectedModel.stats.photoReactionCount.toLocaleString()}
                </span>
                <span className="text-[10px] text-zinc-500">
                  {selectedModel.stats.publishedPostCount > 0
                    ? `${selectedModel.stats.publishedPostCount}p`
                    : '0p'}
                </span>
              </div>
            </div>

            <div>
              <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                <Bookmark className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span>Collections</span>
              </div>
              <div className="text-sm font-mono font-semibold tabular-nums text-zinc-100 mt-1">
                {selectedModel.stats.collectedCount.toLocaleString()}
              </div>
            </div>

            <div>
              <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                <MessageSquare className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span>Comments</span>
              </div>
              <div className="flex items-baseline gap-1.5 mt-1 font-mono tabular-nums">
                <span className="text-sm font-semibold text-zinc-100">
                  {selectedModel.stats.commentCount.toLocaleString()}
                </span>
                {selectedModel.stats.photoCommentCount > 0 && (
                  <span className="text-[10px] text-zinc-500 font-sans">
                    +{selectedModel.stats.photoCommentCount.toLocaleString()} post
                  </span>
                )}
              </div>
            </div>

            <div title="Generation Buzz earned (compensation + generation tips)">
              <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                {selectedModel.stats.generationCount > 0 ? (
                  <>
                    <Sparkles className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    <span>Gens / Buzz</span>
                  </>
                ) : (
                  <>
                    <Zap className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>Buzz Earned</span>
                  </>
                )}
              </div>
              <div className="flex items-baseline gap-1.5 mt-1 font-mono tabular-nums">
                {selectedModel.stats.generationCount > 0 ? (
                  <>
                    <span className="text-sm font-semibold text-zinc-100">
                      {formatCompact(selectedModel.stats.generationCount)}
                    </span>
                    <span className="text-[11px] text-amber-300">
                      ⚡ {formatCompact(selectedModel.stats.tippedAmountCount)}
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

          {/* Full-Width D/W/M/Y Trend Chart */}
          <div className="p-4">
            <CivitaiModelPerformanceChart
              civitaiModelId={selectedModel.civitaiId}
              refreshToken={chartRefreshToken}
            />
          </div>
        </div>
      )}

      {/* 2. 6-Column, 2-Row Vertically Scrollable Model Grid */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <h4 className="text-xs font-display font-semibold text-zinc-100">
              My Uploaded Models
            </h4>
            <span className="text-[11px] font-mono tabular-nums text-zinc-500">
              ({filteredItems.length}
              {filteredItems.length !== items.length ? ` / ${items.length}` : ''})
            </span>
          </div>

          {items.length > 4 && (
            <div className="relative w-44 sm:w-56">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter models…"
                className="w-full pl-8 pr-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500/60 focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500"
              />
            </div>
          )}
        </div>

        {filteredItems.length === 0 ? (
          <div className="py-8 text-center text-xs text-zinc-500">
            No uploaded models match &ldquo;{searchQuery}&rdquo;.
          </div>
        ) : (
          <div
            style={
              cardRowHeight
                ? {
                    // 2 full rows + 10px gap + 4px ring padding (+ subtle 14px peek when > 2 rows)
                    maxHeight:
                      cardRowHeight * 2 +
                      10 +
                      4 +
                      (filteredItems.length > 12 ? 14 : 0),
                  }
                : undefined
            }
            className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5 overflow-y-auto p-0.5 pr-1 max-h-[560px]"
          >
            {filteredItems.map((item, idx) => {
              const isSelected = selectedModel?.civitaiId === item.civitaiId;
              return (
                <button
                  key={item.civitaiId}
                  ref={(el) => {
                    if (idx === 0) firstCardRef.current = el;
                    if (el) cardRefs.current.set(item.civitaiId, el);
                    else cardRefs.current.delete(item.civitaiId);
                  }}
                  type="button"
                  onClick={() => setSelectedId(item.civitaiId)}
                  className={`group w-full min-w-0 text-left rounded-lg overflow-hidden border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-zinc-950 border-indigo-500 ring-1 ring-indigo-500/40'
                      : 'bg-zinc-950/70 border-zinc-800 hover:border-zinc-600'
                  }`}
                >
                  <div className="relative aspect-[4/5] bg-zinc-950 overflow-hidden">
                    {renderThumbnail(item, 'w-full h-full object-cover')}
                    <div className="absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/90 via-black/45 to-transparent" />
                    <div className="absolute bottom-1.5 inset-x-2 flex items-center justify-between gap-1 text-[10px] font-mono tabular-nums text-zinc-200">
                      <span className="inline-flex items-center gap-0.5">
                        <Download className="w-2.5 h-2.5 text-indigo-400" />
                        {formatCompact(item.stats.downloadCount)}
                      </span>
                      <span className="inline-flex items-center gap-1.5">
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

                  <div className="px-2 py-1.5">
                    <div className="text-xs font-medium text-zinc-100 truncate">{item.name}</div>
                    <div className="text-[10px] text-zinc-500 truncate mt-0.5">
                      {item.type}
                      {item.linkedCharacter ? ` · ${item.linkedCharacter.name}` : ''}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
};
