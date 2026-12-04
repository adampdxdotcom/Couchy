import React from 'react';
import { Columns, Grid, Heart, LayoutGrid } from 'lucide-react';
import type { GalleryFilterState } from '../../shared/types.ts';

export type GalleryViewLayout = 'masonry' | 'standard' | 'compact';

interface GalleryQuickFiltersRowProps {
  filters: GalleryFilterState;
  onChange: (next: GalleryFilterState) => void;
  layout: GalleryViewLayout;
  onLayoutChange: (layout: GalleryViewLayout) => void;
  thumbScale: 'sm' | 'md' | 'lg';
  onThumbScaleChange: (scale: 'sm' | 'md' | 'lg') => void;
}

/**
 * Top row of the expandable gallery filter drawer: favorites toggle,
 * minimum star rating, sort order, grid layout switcher, and thumbnail scale.
 */
export const GalleryQuickFiltersRow: React.FC<GalleryQuickFiltersRowProps> = ({
  filters,
  onChange,
  layout,
  onLayoutChange,
  thumbScale,
  onThumbScaleChange,
}) => {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 pb-2 border-b border-zinc-800/60">
      <div className="flex flex-wrap items-center gap-2">
        {/* Favorites Button */}
        <button
          type="button"
          onClick={() => onChange({ ...filters, favoritesOnly: !filters.favoritesOnly })}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
            filters.favoritesOnly
              ? 'bg-rose-500/15 border-rose-500/50 text-rose-300'
              : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:border-zinc-700'
          }`}
        >
          <Heart className={`w-3.5 h-3.5 ${filters.favoritesOnly ? 'fill-rose-400 text-rose-400' : ''}`} />
          <span>Favorites Only</span>
        </button>

        {/* Min Rating */}
        <select
          value={filters.minRating}
          onChange={(e) => onChange({ ...filters, minRating: Number(e.target.value) })}
          aria-label="Minimum Rating"
          className="px-3 py-1.5 text-xs font-medium bg-zinc-900 border border-zinc-800 rounded-lg text-zinc-200 focus:outline-none focus:border-indigo-500"
        >
          <option value={0}>Any Rating</option>
          <option value={5}>5 Stars Only</option>
          <option value={4}>4+ Stars</option>
          <option value={3}>3+ Stars</option>
          <option value={2}>2+ Stars</option>
          <option value={1}>1+ Stars</option>
        </select>

        {/* Sorting Mode */}
        <select
          value={filters.sortBy}
          onChange={(e) => onChange({ ...filters, sortBy: e.target.value as any })}
          aria-label="Sort Images By"
          className="px-3 py-1.5 text-xs font-medium bg-zinc-900 border border-zinc-800 rounded-lg text-zinc-200 focus:outline-none focus:border-indigo-500"
        >
          <option value="newest">Sort: Newest First</option>
          <option value="oldest">Sort: Oldest First</option>
          <option value="rating_desc">Sort: Highest Rated</option>
          <option value="rating_asc">Sort: Lowest Rated</option>
          <option value="filename">Sort: Filename</option>
          <option value="filesize">Sort: File Size</option>
          <option value="checkpoint">Sort: Checkpoint</option>
          <option value="most_used_lora">Sort: Most-Used LoRA</option>
          <option value="recently_favorited">Sort: Recently Favorited</option>
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {/* View Mode Selector */}
        <div className="flex items-center p-0.5 bg-zinc-900 border border-zinc-800 rounded-lg">
          <button
            type="button"
            onClick={() => onLayoutChange('standard')}
            title="Standard Grid"
            className={`px-2.5 py-1 text-xs font-medium rounded-md inline-flex items-center gap-1 transition-colors whitespace-nowrap cursor-pointer ${
              layout === 'standard' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span>Grid</span>
          </button>
          <button
            type="button"
            onClick={() => onLayoutChange('masonry')}
            title="Masonry Gallery"
            className={`px-2.5 py-1 text-xs font-medium rounded-md inline-flex items-center gap-1 transition-colors whitespace-nowrap cursor-pointer ${
              layout === 'masonry' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Columns className="w-3.5 h-3.5" />
            <span>Masonry</span>
          </button>
          <button
            type="button"
            onClick={() => onLayoutChange('compact')}
            title="Compact Grid"
            className={`px-2.5 py-1 text-xs font-medium rounded-md inline-flex items-center gap-1 transition-colors whitespace-nowrap cursor-pointer ${
              layout === 'compact' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Grid className="w-3.5 h-3.5" />
            <span>Compact</span>
          </button>
        </div>

        {/* Thumb Size Scale */}
        <div className="flex items-center p-0.5 bg-zinc-900 border border-zinc-800 rounded-lg">
          {(['sm', 'md', 'lg'] as const).map((sz) => (
            <button
              key={sz}
              type="button"
              onClick={() => onThumbScaleChange(sz)}
              className={`px-2 py-1 text-xs font-mono uppercase rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                thumbScale === sz ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {sz}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
