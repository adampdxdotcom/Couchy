import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Layers,
  Loader2,
  Lock,
  Search,
  Star,
} from 'lucide-react';
import { api } from '../../api/client.ts';
import { INITIAL_FILTERS } from '../../hooks/useWorkspaceData.ts';
import {
  CivitaiCustomSetSelectedTray,
  type CivitaiCustomSetItem,
} from './CivitaiCustomSetSelectedTray.tsx';
import type {
  CivitaiShareBatchCheckItem,
  CivitaiShareStackEligibility,
} from '../../shared/apiTypes.ts';
import type { CharacterProfile, ImageRecord } from '../../shared/types.ts';
import { getErrorMessage, isAbortError } from '../../shared/errorUtils.ts';

const MAX_CUSTOM_IMAGES = 20;
const PAGE_SIZE = 24;

interface CivitaiCustomSetPickerProps {
  selectedItems: CivitaiCustomSetItem[];
  defaultCharacterId: number | null;
  disabled?: boolean;
  /** Optional override for remaining capacity (defaults to 20). */
  maxItems?: number;
  /** Hide the built-in Selected Set tray when a parent component renders a unified photo list. */
  hideSelectedTray?: boolean;
  /** Local image IDs already attached to the remote post (shown as "In post" and non-selectable). */
  alreadyIncludedIds?: number[];
  onToggleItem: (item: CivitaiCustomSetItem) => void;
  onAddItems: (items: CivitaiCustomSetItem[]) => void;
  onRemoveIds: (imageIds: number[]) => void;
  onMoveItem: (imageId: number, direction: -1 | 1) => void;
  onClearAll: () => void;
}

interface ActiveStackState {
  seriesId: number;
  anchorImageId: number;
  loading: boolean;
  error: string | null;
  data: CivitaiShareStackEligibility | null;
}

function stackItemToCustomItem(
  step: CivitaiShareStackEligibility['eligibleItems'][number],
  seriesId: number
): CivitaiCustomSetItem {
  return {
    imageId: step.imageId,
    filename: step.filename,
    thumbnailUrl: step.thumbnailUrl,
    width: step.width,
    height: step.height,
    eligible: true,
    reason: null,
    prefilledTitle: step.prefilledTitle,
    prefilledDescription: step.prefilledDescription,
    tags: step.tags,
    recommendedModelVersionId: step.recommendedModelVersionId,
    recommendedDomain: step.recommendedDomain,
    candidateModelVersions: step.candidateModelVersions,
    embeddedResourceNames: step.embeddedResourceNames,
    existingPostStatus: null,
    seriesId,
  };
}

function getSharedStatusBadge(status: 'published' | 'scheduled' | 'draft' | null | undefined): {
  label: string;
  cls: string;
} | null {
  if (status === 'published') return { label: 'Shared', cls: 'bg-emerald-950/90 text-emerald-300 border-emerald-500/40' };
  if (status === 'scheduled') return { label: 'Sched', cls: 'bg-violet-950/90 text-violet-300 border-violet-500/40' };
  if (status === 'draft') return { label: 'Draft', cls: 'bg-sky-950/90 text-sky-300 border-sky-500/40' };
  return null;
}

/**
 * Interactive mini-gallery picker for assembling a custom cross-stack Civitai post (up to 20 images).
 * Clicking any stack drills into its eligible frames with a Back-to-Gallery breadcrumb while keeping
 * the Selected Set persistently visible and reviewable apart from the gallery.
 */
export const CivitaiCustomSetPicker: React.FC<CivitaiCustomSetPickerProps> = ({
  selectedItems,
  defaultCharacterId,
  disabled = false,
  maxItems = MAX_CUSTOM_IMAGES,
  hideSelectedTray = false,
  alreadyIncludedIds,
  onToggleItem,
  onAddItems,
  onRemoveIds,
  onMoveItem,
  onClearAll,
}) => {
  const [viewMode, setViewMode] = useState<'browse' | 'selected'>('browse');
  const alreadyIncludedSet = useMemo(
    () => new Set(alreadyIncludedIds || []),
    [alreadyIncludedIds]
  );
  const [characters, setCharacters] = useState<CharacterProfile[]>([]);
  const [characterFilterId, setCharacterFilterId] = useState<number | 'all'>(
    defaultCharacterId ?? 'all'
  );
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [galleryItems, setGalleryItems] = useState<ImageRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [isLoadingGallery, setIsLoadingGallery] = useState(false);
  const [galleryError, setGalleryError] = useState<string | null>(null);

  // Cache per-image batch eligibility checks and inspected stacks across drill-downs
  const [eligibilityById, setEligibilityById] = useState<Record<number, CivitaiShareBatchCheckItem>>({});
  const stackCacheRef = useRef<Map<number, CivitaiShareStackEligibility>>(new Map());
  const [activeStack, setActiveStack] = useState<ActiveStackState | null>(null);

  const selectedIndexById = useMemo(() => {
    const map = new Map<number, number>();
    selectedItems.forEach((item, idx) => map.set(item.imageId, idx));
    return map;
  }, [selectedItems]);

  // Count how many selected frames belong to each stack seriesId (from stack cache or item.seriesId)
  const selectedCountBySeriesId = useMemo(() => {
    const counts = new Map<number, number>();
    for (const item of selectedItems) {
      if (item.seriesId) {
        counts.set(item.seriesId, (counts.get(item.seriesId) || 0) + 1);
      }
    }
    return counts;
  }, [selectedItems]);

  // Load character roster once for quick filtering
  useEffect(() => {
    let active = true;
    api
      .listCharacters()
      .then((res) => {
        if (active) setCharacters(res.items || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Debounce search text
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(searchInput.trim()), 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const fetchGalleryPage = useCallback(
    async (targetPage: number, append: boolean, signal?: AbortSignal) => {
      setIsLoadingGallery(true);
      setGalleryError(null);
      try {
        const res = await api.queryImages(
          {
            ...INITIAL_FILTERS,
            characterIds: characterFilterId === 'all' ? [] : [characterFilterId],
            favoritesOnly,
            query: debouncedSearch,
            page: targetPage,
            pageSize: PAGE_SIZE,
          },
          { signal }
        );
        const items = res.items || [];
        setGalleryItems((prev) => (append ? [...prev, ...items] : items));
        setTotal(res.total || 0);
        setPage(targetPage);

        // Batch-check Civitai eligibility for standalone images on this page
        const standaloneIds = items
          .filter((img) => !(img.seriesId && (img.seriesCount ?? 1) > 1))
          .map((img) => img.id);

        if (standaloneIds.length > 0) {
          api
            .checkCivitaiShareBatch(standaloneIds, { signal })
            .then((batch) => {
              setEligibilityById((prev) => {
                const next = { ...prev };
                for (const entry of batch.items || []) {
                  next[entry.imageId] = entry;
                }
                return next;
              });
            })
            .catch(() => {});
        }
      } catch (err: unknown) {
        if (isAbortError(err)) return;
        setGalleryError(getErrorMessage(err, 'Failed to load gallery images.'));
      } finally {
        setIsLoadingGallery(false);
      }
    },
    [characterFilterId, favoritesOnly, debouncedSearch]
  );

  useEffect(() => {
    const controller = new AbortController();
    setActiveStack(null);
    void fetchGalleryPage(1, false, controller.signal);
    return () => controller.abort();
  }, [fetchGalleryPage]);

  const handleOpenStack = async (card: ImageRecord) => {
    if (!card.seriesId) return;
    const cached = stackCacheRef.current.get(card.seriesId);
    if (cached) {
      setActiveStack({
        seriesId: card.seriesId,
        anchorImageId: card.id,
        loading: false,
        error: null,
        data: cached,
      });
      return;
    }

    setActiveStack({
      seriesId: card.seriesId,
      anchorImageId: card.id,
      loading: true,
      error: null,
      data: null,
    });
    try {
      const res = await api.getImageCivitaiShareStatus(card.id, card.seriesId, false);
      if (res.stack) {
        stackCacheRef.current.set(card.seriesId, res.stack);
      }
      setActiveStack({
        seriesId: card.seriesId,
        anchorImageId: card.id,
        loading: false,
        error: res.stack ? null : 'Could not inspect images in this stack.',
        data: res.stack ?? null,
      });
    } catch (err: unknown) {
      setActiveStack({
        seriesId: card.seriesId,
        anchorImageId: card.id,
        loading: false,
        error: getErrorMessage(err, 'Failed to inspect stack.'),
        data: null,
      });
    }
  };

  const effectiveMax = Math.max(0, maxItems);
  const atLimit = selectedItems.length >= effectiveMax;

  return (
    <div className={hideSelectedTray ? 'space-y-2.5' : 'space-y-3 pb-4 border-b border-zinc-800/80'}>
      {/* Persistent Selected Set Tray (or Dedicated Selected-Only Review Grid) */}
      {!hideSelectedTray && (
        <CivitaiCustomSetSelectedTray
          items={selectedItems}
          maxItems={effectiveMax}
          viewMode={viewMode}
          disabled={disabled}
          onChangeViewMode={setViewMode}
          onMoveItem={onMoveItem}
          onRemoveItem={(id) => onRemoveIds([id])}
          onClearAll={onClearAll}
        />
      )}

      {(hideSelectedTray || viewMode === 'browse') && (
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 space-y-2.5">
          {activeStack ? (
            /* Inline Stack Drill-Down View */
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-zinc-800/80">
                <button
                  type="button"
                  onClick={() => setActiveStack(null)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Gallery</span>
                </button>

                {activeStack.data && (
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="text-zinc-400 font-mono tabular-nums">
                      {activeStack.data.eligibleItems.length} eligible of {activeStack.data.totalMembers}
                    </span>
                    {activeStack.data.eligibleItems.length > 0 && (
                      <>
                        <button
                          type="button"
                          disabled={disabled || atLimit}
                          onClick={() =>
                            onAddItems(
                              activeStack.data!.eligibleItems
                                .filter((s) => !alreadyIncludedSet.has(s.imageId))
                                .map((s) => stackItemToCustomItem(s, activeStack.seriesId))
                            )
                          }
                          className="text-indigo-400 hover:text-indigo-300 font-medium cursor-pointer disabled:opacity-40"
                        >
                          Select all eligible
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() =>
                            onRemoveIds(activeStack.data!.eligibleItems.map((s) => s.imageId))
                          }
                          className="text-zinc-400 hover:text-zinc-200 cursor-pointer disabled:opacity-40"
                        >
                          Clear stack
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              {activeStack.loading ? (
                <div className="py-8 flex items-center justify-center gap-2 text-zinc-400 text-xs">
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                  <span>Checking stack eligibility…</span>
                </div>
              ) : activeStack.error ? (
                <div className="py-4 text-center text-xs text-rose-300">{activeStack.error}</div>
              ) : activeStack.data && activeStack.data.eligibleItems.length === 0 ? (
                <div className="py-6 text-center text-xs text-zinc-400">
                  No Civitai-eligible frames in this stack
                  {activeStack.data.excludedItems.length > 0
                    ? ` (${activeStack.data.excludedItems.length} excluded).`
                    : '.'}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="grid grid-cols-4 sm:grid-cols-5 gap-2 max-h-64 overflow-y-auto pr-0.5">
                    {activeStack.data?.eligibleItems.map((step) => {
                      const selIdx = selectedIndexById.get(step.imageId);
                      const isPicked = selIdx !== undefined;
                      const isAlreadyInPost = alreadyIncludedSet.has(step.imageId);
                      const blockedByLimit = !isPicked && (atLimit || isAlreadyInPost);
                      return (
                        <button
                          key={step.imageId}
                          type="button"
                          disabled={disabled || blockedByLimit}
                          onClick={() =>
                            onToggleItem(stackItemToCustomItem(step, activeStack.seriesId))
                          }
                          title={
                            isAlreadyInPost
                              ? `${step.filename} is already in this Civitai post`
                              : `${step.filename} (${step.width}×${step.height})`
                          }
                          className={`relative rounded-lg overflow-hidden border text-left transition-all cursor-pointer disabled:cursor-not-allowed ${
                            isPicked
                              ? 'border-indigo-500 ring-1 ring-indigo-500/40 bg-zinc-900'
                              : 'border-zinc-800 bg-zinc-900 hover:border-zinc-600'
                          } ${blockedByLimit ? 'opacity-40' : ''}`}
                        >
                          <div className="aspect-square w-full bg-zinc-950 overflow-hidden">
                            <img
                              src={step.thumbnailUrl}
                              alt={step.filename}
                              loading="lazy"
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <span
                            className={`absolute top-1.5 right-1.5 w-4 h-4 rounded flex items-center justify-center border ${
                              isPicked
                                ? 'bg-indigo-600 border-indigo-400 text-white'
                                : 'bg-zinc-950/85 border-zinc-600 text-transparent'
                            }`}
                          >
                            <Check className="w-3 h-3 stroke-[2.5]" />
                          </span>
                          {isPicked && (
                            <span className="absolute top-1.5 left-1.5 px-1 py-0.5 rounded bg-indigo-600/95 text-white text-[9px] font-mono tabular-nums font-semibold">
                              #{selIdx + 1}
                            </span>
                          )}
                          <div className="px-1.5 py-1 bg-zinc-950/95 border-t border-zinc-800/80 text-[10px] font-mono tabular-nums text-zinc-400 truncate">
                            {step.width}×{step.height}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  {activeStack.data && activeStack.data.excludedItems.length > 0 && (
                    <p className="text-[11px] text-zinc-500">
                      Excluded {activeStack.data.excludedItems.length} ineligible frame
                      {activeStack.data.excludedItems.length === 1 ? '' : 's'} (e.g. upscales or restricted characters).
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : (
            /* Mini-Gallery Browse View */
            <div className="space-y-2.5">
              {/* Filter Bar */}
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={characterFilterId === 'all' ? 'all' : String(characterFilterId)}
                  onChange={(e) =>
                    setCharacterFilterId(e.target.value === 'all' ? 'all' : Number(e.target.value))
                  }
                  aria-label="Filter gallery by character"
                  className="rounded-md bg-zinc-900 border border-zinc-800 px-2.5 py-1.5 text-[11px] text-zinc-200 focus:outline-none focus:border-indigo-500 max-w-[180px]"
                >
                  <option value="all">All Characters</option>
                  {characters.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.name}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => setFavoritesOnly((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-[11px] transition-colors cursor-pointer ${
                    favoritesOnly
                      ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Star className={`w-3 h-3 ${favoritesOnly ? 'fill-amber-400' : ''}`} />
                  <span>Favorites</span>
                </button>

                <div className="relative flex-1 min-w-[150px]">
                  <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Search filename, prompt, tags…"
                    className="w-full rounded-md bg-zinc-900 border border-zinc-800 pl-8 pr-2.5 py-1.5 text-[11px] text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              {galleryError && (
                <p className="text-[11px] text-rose-300 py-2">{galleryError}</p>
              )}

              {isLoadingGallery && galleryItems.length === 0 ? (
                <div className="py-10 flex items-center justify-center gap-2 text-zinc-400 text-xs">
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                  <span>Loading gallery…</span>
                </div>
              ) : galleryItems.length === 0 ? (
                <div className="py-8 text-center text-xs text-zinc-500">
                  No gallery images match these filters.
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-4 sm:grid-cols-6 gap-2 max-h-64 overflow-y-auto pr-0.5">
                    {galleryItems.map((card) => {
                      const isStack = Boolean(card.seriesId && (card.seriesCount ?? 1) > 1);
                      const batchCheck = eligibilityById[card.id];
                      const selIdx = selectedIndexById.get(card.id);
                      const isPicked = selIdx !== undefined;
                      const stackPickedCount = isStack && card.seriesId
                        ? selectedCountBySeriesId.get(card.seriesId) || 0
                        : 0;

                      const isStandaloneIneligible = !isStack && batchCheck && !batchCheck.eligible;
                      const isCheckingStandalone = !isStack && !batchCheck;
                      const isAlreadyInPost = !isStack && alreadyIncludedSet.has(card.id);
                      const blockedByLimit = !isStack && !isPicked && (atLimit || isAlreadyInPost);
                      const sharedBadge = !isStack
                        ? isAlreadyInPost
                          ? {
                              label: 'In Post',
                              cls: 'bg-indigo-950/95 text-indigo-200 border-indigo-500/50',
                            }
                          : getSharedStatusBadge(
                              batchCheck?.existingPostStatus ??
                                card.civitaiShareSummary?.status ??
                                null
                            )
                        : null;

                      return (
                        <button
                          key={`${isStack ? 'stack' : 'img'}-${card.seriesId ?? ''}-${card.id}`}
                          type="button"
                          disabled={
                            disabled ||
                            isStandaloneIneligible ||
                            isCheckingStandalone ||
                            blockedByLimit
                          }
                          onClick={() => {
                            if (isStack) {
                              void handleOpenStack(card);
                            } else if (batchCheck?.eligible && !isAlreadyInPost) {
                              onToggleItem({ ...batchCheck, seriesId: card.seriesId ?? null });
                            }
                          }}
                          title={
                            isStack
                              ? `Open stack (${card.seriesCount} images) to choose frames`
                              : isAlreadyInPost
                              ? `${card.filename} is already in this Civitai post`
                              : isStandaloneIneligible
                              ? `Not eligible: ${batchCheck.reason || 'ineligible'}`
                              : `${card.filename} (${card.width}×${card.height})`
                          }
                          className={`group relative rounded-lg overflow-hidden border text-left transition-all ${
                            isStack
                              ? stackPickedCount > 0
                                ? 'border-indigo-500/80 ring-1 ring-indigo-500/30 bg-zinc-900 cursor-pointer'
                                : 'border-zinc-700/80 hover:border-indigo-400/70 bg-zinc-900 cursor-pointer'
                              : isPicked
                              ? 'border-indigo-500 ring-1 ring-indigo-500/40 bg-zinc-900 cursor-pointer'
                              : isStandaloneIneligible
                              ? 'border-zinc-800 bg-zinc-950 opacity-40 cursor-not-allowed'
                              : blockedByLimit
                              ? 'border-zinc-800 bg-zinc-900 opacity-45 cursor-not-allowed'
                              : 'border-zinc-800 hover:border-zinc-600 bg-zinc-900 cursor-pointer'
                          }`}
                        >
                          <div className="aspect-square w-full bg-zinc-950 overflow-hidden">
                            <img
                              src={card.thumbnailUrl}
                              alt={card.filename}
                              loading="lazy"
                              className="w-full h-full object-cover"
                            />
                          </div>

                          {/* Top-left indicator: Stack count OR Selected #order OR Ineligible Lock */}
                          {isStack ? (
                            <span className="absolute top-1 left-1 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-zinc-950/90 border border-zinc-700/80 text-[9px] font-mono tabular-nums text-zinc-100">
                              <Layers className="w-2.5 h-2.5 text-indigo-400" />
                              <span>{card.seriesCount}</span>
                            </span>
                          ) : isPicked ? (
                            <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-indigo-600/95 text-white text-[9px] font-mono tabular-nums font-semibold">
                              #{selIdx + 1}
                            </span>
                          ) : isStandaloneIneligible ? (
                            <span className="absolute top-1 left-1 p-0.5 rounded bg-zinc-950/90 text-zinc-400">
                              <Lock className="w-2.5 h-2.5" />
                            </span>
                          ) : null}

                          {/* Top-right indicator: Stack picked count OR standalone checkmark */}
                          {isStack && stackPickedCount > 0 ? (
                            <span className="absolute top-1 right-1 px-1.5 py-0.5 rounded bg-indigo-600/95 text-white text-[9px] font-mono tabular-nums font-semibold">
                              {stackPickedCount}
                            </span>
                          ) : !isStack && isPicked ? (
                            <span className="absolute top-1 right-1 w-4 h-4 rounded bg-indigo-600 border border-indigo-400 text-white flex items-center justify-center">
                              <Check className="w-2.5 h-2.5 stroke-[2.5]" />
                            </span>
                          ) : null}

                          {/* Bottom badge for already-shared standalone photos */}
                          {sharedBadge && (
                            <span
                              className={`absolute bottom-1 left-1 px-1 py-0.5 rounded border text-[9px] font-medium ${sharedBadge.cls}`}
                            >
                              {sharedBadge.label}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {galleryItems.length < total && (
                    <div className="flex justify-center pt-1">
                      <button
                        type="button"
                        disabled={isLoadingGallery}
                        onClick={() => void fetchGalleryPage(page + 1, true)}
                        className="px-3 py-1 rounded-md bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-[11px] text-zinc-300 cursor-pointer disabled:opacity-50"
                      >
                        {isLoadingGallery ? 'Loading…' : `Load More (${galleryItems.length} of ${total})`}
                      </button>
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
