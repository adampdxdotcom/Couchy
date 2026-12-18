import React, { useMemo, useState } from 'react';
import {
  Search,
  SlidersHorizontal,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Folder,
  RotateCcw,
  X,
} from 'lucide-react';
import type {
  CharacterProfile,
  GalleryFilterState,
  LoraExplorerItem,
  SavedSearchPreset,
} from '../shared/types.ts';
import {
  GalleryQuickFiltersRow,
  type GalleryViewLayout,
} from './gallery/GalleryQuickFiltersRow.tsx';
import { GalleryEntityFiltersGrid } from './gallery/GalleryEntityFiltersGrid.tsx';
import { GallerySavedSearchesRow } from './gallery/GallerySavedSearchesRow.tsx';

export type { GalleryViewLayout };

interface GalleryFilterBarProps {
  filters: GalleryFilterState;
  onChange: (next: GalleryFilterState) => void;
  onReset: () => void;
  layout: GalleryViewLayout;
  onLayoutChange: (layout: GalleryViewLayout) => void;
  thumbScale: 'sm' | 'md' | 'lg';
  onThumbScaleChange: (scale: 'sm' | 'md' | 'lg') => void;
  totalMatching: number;
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  infiniteScroll: boolean;
  onInfiniteScrollChange: (enabled: boolean) => void;
  characters: CharacterProfile[];
  loras: LoraExplorerItem[];
  checkpoints: string[];
  collections: { id: number; name: string; imageCount: number }[];
  tags: { id: number; name: string; color: string; imageCount: number }[];
  savedSearches: SavedSearchPreset[];
  onSaveSearch: (name: string) => void;
  onDeleteSavedSearch: (id: number) => void;
  onExportFilteredZip: () => void;
  onCollectionsChanged?: () => Promise<void> | void;
  isHiddenOnMobile?: boolean;
}

/**
 * Universal Search & Advanced Multi-LoRA / Multi-Character Filter Bar.
 */
export const GalleryFilterBar: React.FC<GalleryFilterBarProps> = ({
  filters,
  onChange,
  onReset,
  layout,
  onLayoutChange,
  thumbScale,
  onThumbScaleChange,
  totalMatching,
  page,
  totalPages,
  onPageChange,
  infiniteScroll,
  onInfiniteScrollChange,
  characters,
  loras,
  checkpoints,
  collections,
  tags,
  savedSearches,
  onSaveSearch,
  onDeleteSavedSearch,
  onExportFilteredZip,
  onCollectionsChanged,
  isHiddenOnMobile = false,
}) => {
  const [showFilters, setShowFilters] = useState(false);
  const activeCollection = useMemo(
    () =>
      filters.collectionId
        ? collections.find((c) => c.id === filters.collectionId) ?? null
        : null,
    [filters.collectionId, collections]
  );

  // Count active non-default filters for the accordion badge
  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (filters.favoritesOnly) count++;
    if (filters.minRating > 0) count++;
    if (filters.rejectedMode !== 'exclude') count++;
    if (filters.archivedMode !== 'exclude') count++;
    if (filters.sortBy !== 'newest') count++;
    if (filters.loras.length > 0) count += filters.loras.length;
    if (filters.characterIds.length > 0) count += filters.characterIds.length;
    if (filters.tagIds.length > 0) count += filters.tagIds.length;
    if (filters.collectionId) count++;
    if (filters.checkpoint) count++;
    if (filters.dependencyStatus) count++;
    if (filters.civitaiShareMode) count++;
    return count;
  }, [filters]);

  return (
    <section
      className={`relative z-20 bg-zinc-950/95 backdrop-blur-md border-b border-zinc-800 px-4 sm:px-6 py-2 transition-all shadow-md space-y-2.5 ${
        isHiddenOnMobile ? 'hidden md:block' : 'block'
      }`}
    >
      {/* Row 1: Sticky Universal Search Header + Filter Toggle + Export + Pagination & Infinite Scroll */}
      <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2.5 sm:gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filters.query}
            onChange={(e) => onChange({ ...filters, query: e.target.value })}
            placeholder="Search prompts, tags, loras, @nicknames, characters..."
            className="w-full pl-10 pr-9 py-2 text-sm bg-zinc-900 border border-zinc-800 rounded-lg text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-indigo-500"
          />
          {filters.query && (
            <button
              type="button"
              onClick={() => onChange({ ...filters, query: '' })}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200 p-0.5 rounded cursor-pointer transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Results Counter (Desktop / Tablet) */}
        <span className="text-xs text-zinc-400 font-mono hidden md:inline whitespace-nowrap shrink-0 tabular-nums">
          {totalMatching} {totalMatching === 1 ? 'image' : 'images'}
        </span>

        {/* Action Controls: Active Collection Chip, Filter Accordion Toggle, Reset, Export, Pagination & Infinite Scroll */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0">
          {activeCollection && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-indigo-500/60 bg-indigo-950/50 text-indigo-200 whitespace-nowrap">
              <Folder className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span className="max-w-[140px] truncate">{activeCollection.name}</span>
              <button
                type="button"
                onClick={() => onChange({ ...filters, collectionId: null })}
                aria-label={`Exit "${activeCollection.name}" collection`}
                title={`Exit "${activeCollection.name}" collection`}
                className="text-indigo-300/80 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </span>
          )}

          <button
            type="button"
            onClick={() => setShowFilters((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
              showFilters || activeFiltersCount > 0
                ? 'bg-indigo-600/20 border-indigo-500 text-indigo-200 font-semibold shadow-xs'
                : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:border-zinc-700'
            }`}
            title={showFilters ? 'Hide filter options' : 'Show filter options'}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Filters</span>
            {activeFiltersCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-indigo-600 text-white font-mono text-[10px]">
                {activeFiltersCount}
              </span>
            )}
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform duration-200 ${
                showFilters ? 'rotate-180' : ''
              }`}
            />
          </button>

          {activeFiltersCount > 0 && (
            <button
              type="button"
              onClick={onReset}
              className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-400 hover:text-zinc-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              title="Reset all active filters"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Reset</span>
            </button>
          )}

          <button
            type="button"
            onClick={onExportFilteredZip}
            disabled={totalMatching === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-zinc-900 border border-zinc-800 hover:border-zinc-700 disabled:opacity-40 text-zinc-300 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            title="Export matching images as ZIP archive"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="font-mono tabular-nums hidden xs:inline sm:inline">
              ZIP ({totalMatching})
            </span>
          </button>

          <div className="h-5 w-px bg-zinc-800 hidden sm:block shrink-0" aria-hidden="true" />

          {/* Pagination Controls (Grayed out when Infinite Scroll is active) */}
          <div
            className={`inline-flex items-center gap-1.5 font-mono text-xs tabular-nums transition-opacity ${
              infiniteScroll ? 'opacity-40 pointer-events-none select-none' : ''
            }`}
            title={
              infiniteScroll
                ? 'Pagination disabled while Infinite Scroll is active'
                : `Page ${page} of ${totalPages}`
            }
          >
            <button
              type="button"
              disabled={infiniteScroll || page <= 1}
              onClick={() => onPageChange(Math.max(1, page - 1))}
              aria-label="Previous page"
              className="inline-flex items-center gap-1 px-2.5 py-2 bg-zinc-900 border border-zinc-800 hover:border-zinc-700 disabled:opacity-40 text-zinc-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span className="hidden xl:inline font-sans font-medium">Prev</span>
            </button>

            <span className="px-2 py-2 bg-zinc-900/60 border border-zinc-800/80 rounded-lg text-zinc-300 whitespace-nowrap">
              <span className="hidden sm:inline">Page </span>
              <span className="text-zinc-100 font-semibold">{page}</span>
              <span className="text-zinc-500"> / </span>
              <span>{totalPages}</span>
            </span>

            <button
              type="button"
              disabled={infiniteScroll || page >= totalPages}
              onClick={() => onPageChange(Math.min(totalPages, page + 1))}
              aria-label="Next page"
              className="inline-flex items-center gap-1 px-2.5 py-2 bg-zinc-900 border border-zinc-800 hover:border-zinc-700 disabled:opacity-40 text-zinc-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <span className="hidden xl:inline font-sans font-medium">Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Infinite Scroll Switch */}
          <button
            type="button"
            role="switch"
            aria-checked={infiniteScroll}
            onClick={() => onInfiniteScrollChange(!infiniteScroll)}
            title={
              infiniteScroll
                ? 'Infinite Scroll enabled (click to use pagination)'
                : 'Enable Infinite Scroll'
            }
            className={`inline-flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
              infiniteScroll
                ? 'bg-indigo-600/20 border-indigo-500/80 text-indigo-200'
                : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:border-zinc-700'
            }`}
          >
            <span>Infinite</span>
            <span
              className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                infiniteScroll ? 'bg-indigo-600' : 'bg-zinc-700'
              }`}
            >
              <span
                className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform ${
                  infiniteScroll ? 'translate-x-3.5' : 'translate-x-0.5'
                }`}
              />
            </span>
          </button>
        </div>
      </div>

      {/* Expandable Sliding Filter Window (Hidden by default) */}
      {showFilters && (
        <div className="pt-2.5 border-t border-zinc-800/80 space-y-3 text-xs max-h-[calc(100vh-8rem)] overflow-y-auto animate-in fade-in duration-200">
          <GalleryQuickFiltersRow
            filters={filters}
            onChange={onChange}
            layout={layout}
            onLayoutChange={onLayoutChange}
            thumbScale={thumbScale}
            onThumbScaleChange={onThumbScaleChange}
          />

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <GalleryEntityFiltersGrid
              filters={filters}
              onChange={onChange}
              characters={characters}
              loras={loras}
              checkpoints={checkpoints}
              collections={collections}
              tags={tags}
              onCollectionsChanged={onCollectionsChanged}
            />

            <GallerySavedSearchesRow
              savedSearches={savedSearches}
              onApplyPreset={(preset) =>
                onChange({ ...filters, ...preset.filterJson, query: preset.queryString })
              }
              onSaveSearch={onSaveSearch}
              onDeleteSavedSearch={onDeleteSavedSearch}
            />
          </div>
        </div>
      )}
    </section>
  );
};
