import React, { useEffect, useMemo, useRef } from 'react';
import { DEFAULT_PILL_TYPE_SETTINGS } from '../shared/pillSettings.ts';
import type {
  CharacterProfile,
  GalleryFilterState,
  ImageRecord,
  LoraExplorerItem,
  ModelInventoryItem,
  PillTypeSettings,
  QueuedGhostCardItem,
} from '../shared/types.ts';
import {
  filterAndSortGhostItems,
  findAttachedGhostsForImage,
  getGalleryCardKey,
  isGhostOutputInImages,
} from '../shared/utils.ts';
import type { GalleryViewLayout } from './GalleryFilterBar.tsx';
import { GalleryBulkActionsBar } from './gallery/GalleryBulkActionsBar.tsx';
import {
  GalleryEmptyState,
  GalleryLoadingSkeleton,
} from './gallery/GalleryEmptyAndLoadingState.tsx';
import { GalleryGhostCard } from './gallery/GalleryGhostCard.tsx';
import { GalleryImageCard } from './gallery/GalleryImageCard.tsx';
import { buildGalleryLoraLookupMap } from './gallery/GalleryModelLoraPills.tsx';

interface GalleryGridViewProps {
  images: ImageRecord[];
  loras?: LoraExplorerItem[];
  models?: ModelInventoryItem[];
  galleryPillColorsEnabled?: boolean;
  civitaiActivityNotificationsEnabled?: boolean;
  pillTypeSettings?: PillTypeSettings;
  ghostItems?: QueuedGhostCardItem[];
  filters?: GalleryFilterState;
  page: number;
  pageSize?: number;
  totalImages?: number;
  hasMore?: boolean;
  isLoadingMore?: boolean;
  onLoadMore?: () => void;
  infiniteScroll: boolean;
  layout: GalleryViewLayout;
  thumbScale: 'sm' | 'md' | 'lg';
  selectedIds: Set<number>;
  onToggleSelect: (id: number, shiftKey?: boolean) => void;
  onSelectAll?: () => void;
  onClearSelection: () => void;
  onOpenInspector: (image: ImageRecord) => void;
  onOpenCharacterGallery?: (characterId: number) => void;
  onReusePrompt?: (image: ImageRecord) => void;
  onOpenConversation?: (image: ImageRecord) => void;
  onQuickRate: (id: number, rating: number) => void;
  onQuickFavorite: (id: number, nextFav: boolean, seriesId?: number | null) => void;
  onQuickReject?: (id: number, nextRejected: boolean) => void;
  onBulkAction: (payload: any) => Promise<void>;
  onExportSelectedZip: () => void;
  characters: CharacterProfile[];
  collections: { id: number; name: string }[];
  onCollectionsChanged?: () => Promise<void> | void;
  mountedOutputDir: string;
  onTriggerScan: () => void;
  onOpenSystemSettings: () => void;
  onCancelGhost?: (ghost: QueuedGhostCardItem) => Promise<void> | void;
  isLoading?: boolean;
}

/** Computes responsive Tailwind grid/column classes for the selected layout and thumbnail scale. */
function getGalleryGridClasses(layout: GalleryViewLayout, thumbScale: 'sm' | 'md' | 'lg'): string {
  if (layout === 'masonry') {
    if (thumbScale === 'sm') return 'columns-2 sm:columns-4 lg:columns-6 xl:columns-7 gap-3 space-y-3';
    if (thumbScale === 'lg') return 'columns-1 sm:columns-2 lg:columns-3 xl:columns-4 gap-4 space-y-4';
    return 'columns-2 sm:columns-3 lg:columns-4 xl:columns-5 gap-4 space-y-4';
  }
  if (layout === 'compact') {
    if (thumbScale === 'sm') return 'grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10 gap-2';
    if (thumbScale === 'lg') return 'grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3';
    return 'grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8 gap-2.5';
  }
  if (thumbScale === 'sm') return 'grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-3.5';
  if (thumbScale === 'lg') return 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5';
  return 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4';
}

/**
 * Gallery Grid & Masonry Viewport with Infinite Scroll, Multi-Select Dock, and Ghost Bucketing.
 */
export const GalleryGridView: React.FC<GalleryGridViewProps> = ({
  images,
  loras = [],
  models = [],
  galleryPillColorsEnabled = false,
  civitaiActivityNotificationsEnabled = true,
  pillTypeSettings = DEFAULT_PILL_TYPE_SETTINGS,
  ghostItems = [],
  filters,
  page,
  pageSize = 48,
  totalImages,
  hasMore = false,
  isLoadingMore = false,
  onLoadMore,
  infiniteScroll,
  layout,
  thumbScale,
  selectedIds,
  onToggleSelect,
  onClearSelection,
  onOpenInspector,
  onOpenCharacterGallery,
  onReusePrompt,
  onOpenConversation,
  onQuickRate,
  onQuickFavorite,
  onQuickReject,
  onBulkAction,
  onExportSelectedZip,
  characters,
  collections,
  onCollectionsChanged,
  mountedOutputDir,
  onTriggerScan,
  onOpenSystemSettings,
  onCancelGhost,
  isLoading = false,
}) => {
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const effectiveTotal = typeof totalImages === 'number' ? totalImages : images.length;
  const currentPage = Math.max(1, page);
  const gridClasses = getGalleryGridClasses(layout, thumbScale);

  // Pre-index explorer LoRAs once so card pill lookups stay O(1)
  const loraLookup = useMemo(() => buildGalleryLoraLookupMap(loras), [loras]);

  // Single-pass bucketing of active ComfyUI ghosts into series-attached vs standalone preview cards
  const { visibleGhostCount, attachedGhostsByCardKey, standaloneGhostItems } = useMemo(() => {
    const visibleGhosts = ghostItems.filter((g) => !isGhostOutputInImages(g, images));
    const attachedByKey = new Map<string, QueuedGhostCardItem>();
    const attachedIds = new Set<number>();

    if (visibleGhosts.length > 0) {
      for (const img of images) {
        const matches = findAttachedGhostsForImage(img, visibleGhosts);
        if (matches.length > 0) {
          attachedByKey.set(getGalleryCardKey(img), matches[0]);
          for (const m of matches) {
            attachedIds.add(m.itemId);
          }
        }
      }
    }

    const standalone = filterAndSortGhostItems(
      visibleGhosts.filter((g) => !attachedIds.has(g.itemId)),
      filters
    );

    return {
      visibleGhostCount: visibleGhosts.length,
      attachedGhostsByCardKey: attachedByKey,
      standaloneGhostItems: standalone,
    };
  }, [ghostItems, images, filters]);

  // IntersectionObserver requests the next server page (+48 images) when Infinite Scroll nears the bottom
  useEffect(() => {
    if (!infiniteScroll || !hasMore || isLoadingMore || isLoading || !onLoadMore) return;
    const node = sentinelRef.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          onLoadMore();
        }
      },
      { rootMargin: '400px' }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [infiniteScroll, hasMore, isLoadingMore, isLoading, onLoadMore]);

  if (isLoading) {
    return <GalleryLoadingSkeleton layout={layout} gridClasses={gridClasses} />;
  }

  if (images.length === 0 && visibleGhostCount === 0) {
    return (
      <GalleryEmptyState
        mountedOutputDir={mountedOutputDir}
        onTriggerScan={onTriggerScan}
        onOpenSystemSettings={onOpenSystemSettings}
      />
    );
  }

  const activeCollection =
    filters?.collectionId != null
      ? collections.find((c) => c.id === filters.collectionId) ?? null
      : null;

  return (
    <div className="px-6 py-5 space-y-6">
      <GalleryBulkActionsBar
        selectedCount={selectedIds.size}
        characters={characters}
        collections={collections}
        activeCollection={activeCollection}
        onCollectionsChanged={onCollectionsChanged}
        onBulkAction={onBulkAction}
        onExportSelectedZip={onExportSelectedZip}
        onClearSelection={onClearSelection}
      />

      {/* Main Gallery Viewport */}
      <div className={gridClasses}>
        {(currentPage === 1 || infiniteScroll) &&
          standaloneGhostItems.map((ghost) => (
            <GalleryGhostCard
              key={`ghost-${ghost.itemId}`}
              ghost={ghost}
              layout={layout}
              loraLookup={loraLookup}
              models={models}
              galleryPillColorsEnabled={galleryPillColorsEnabled}
              pillTypeSettings={pillTypeSettings}
              onCancelGhost={onCancelGhost}
            />
          ))}

        {images.map((img) => {
          const cardKey = getGalleryCardKey(img);
          return (
            <GalleryImageCard
              key={cardKey}
              img={img}
              layout={layout}
              isSelected={selectedIds.has(img.id)}
              attachedGhost={attachedGhostsByCardKey.get(cardKey) || null}
              loraLookup={loraLookup}
              models={models}
              galleryPillColorsEnabled={galleryPillColorsEnabled}
              civitaiActivityNotificationsEnabled={civitaiActivityNotificationsEnabled}
              pillTypeSettings={pillTypeSettings}
              onToggleSelect={onToggleSelect}
              onOpenInspector={onOpenInspector}
              onOpenCharacterGallery={onOpenCharacterGallery}
              onReusePrompt={onReusePrompt}
              onOpenConversation={onOpenConversation}
              onQuickRate={onQuickRate}
              onQuickFavorite={onQuickFavorite}
              onQuickReject={onQuickReject}
              onCancelGhost={onCancelGhost}
            />
          );
        })}
      </div>

      {/* Infinite Scroll Bottom Sentinel (+48 server-paginated images per batch) */}
      {infiniteScroll && hasMore && (
        <div
          ref={sentinelRef}
          className="py-6 flex flex-col items-center justify-center gap-2 text-xs text-zinc-400 font-mono tabular-nums"
        >
          <button
            type="button"
            disabled={isLoadingMore}
            onClick={() => onLoadMore?.()}
            className="px-3.5 py-1.5 bg-zinc-900 border border-zinc-800 hover:border-zinc-700 disabled:opacity-60 text-zinc-300 rounded-lg transition-colors cursor-pointer"
          >
            {isLoadingMore
              ? `Loading next batch… (${images.length} of ${effectiveTotal})`
              : `Showing ${images.length} of ${effectiveTotal} · Load next ${Math.min(
                  pageSize,
                  Math.max(0, effectiveTotal - images.length)
                )}`}
          </button>
        </div>
      )}
    </div>
  );
};
