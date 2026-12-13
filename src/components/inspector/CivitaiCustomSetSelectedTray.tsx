import React from 'react';
import { ArrowLeft, ArrowRight, Images, LayoutGrid, X } from 'lucide-react';
import type { CivitaiShareBatchCheckItem } from '../../shared/apiTypes.ts';

export interface CivitaiCustomSetItem extends CivitaiShareBatchCheckItem {
  /** Optional originating seriesId so gallery stack cards can show how many frames are picked */
  seriesId?: number | null;
}

interface CivitaiCustomSetSelectedTrayProps {
  items: CivitaiCustomSetItem[];
  maxItems: number;
  viewMode: 'browse' | 'selected';
  disabled?: boolean;
  onChangeViewMode: (mode: 'browse' | 'selected') => void;
  onMoveItem: (imageId: number, direction: -1 | 1) => void;
  onRemoveItem: (imageId: number) => void;
  onClearAll: () => void;
}

/**
 * Displays the user's curated Custom Set separately from the mini-gallery, with a compact
 * pinned filmstrip while browsing and a dedicated Selected-Only grid for final review/reordering.
 */
export const CivitaiCustomSetSelectedTray: React.FC<CivitaiCustomSetSelectedTrayProps> = ({
  items,
  maxItems,
  viewMode,
  disabled = false,
  onChangeViewMode,
  onMoveItem,
  onRemoveItem,
  onClearAll,
}) => {
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-950/90 p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-semibold text-zinc-200 font-mono tabular-nums">
            Selected Set ({items.length}/{maxItems})
          </span>
          <span className="text-[11px] text-zinc-500 hidden sm:inline">
            · #1 is the Civitai cover image
          </span>
        </div>

        <div className="flex items-center gap-2">
          {/* Toggle between Browse Mini-Gallery and Selected-Only Review Grid */}
          <div className="inline-flex rounded-md bg-zinc-900 border border-zinc-800 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => onChangeViewMode('browse')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded transition-colors cursor-pointer ${
                viewMode === 'browse'
                  ? 'bg-indigo-600 text-white font-medium'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <LayoutGrid className="w-3 h-3" />
              <span>Browse Gallery</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeViewMode('selected')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded transition-colors cursor-pointer font-mono tabular-nums ${
                viewMode === 'selected'
                  ? 'bg-indigo-600 text-white font-medium'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Images className="w-3 h-3" />
              <span>Selected ({items.length})</span>
            </button>
          </div>

          {items.length > 0 && (
            <button
              type="button"
              disabled={disabled}
              onClick={onClearAll}
              className="text-[11px] text-zinc-400 hover:text-rose-300 transition-colors cursor-pointer disabled:opacity-40"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <p className="text-[11px] text-zinc-500 py-2">
          No images selected yet. Click standalone photos or open any stack below to build your set.
        </p>
      ) : viewMode === 'browse' ? (
        /* Compact horizontal filmstrip kept separate above the gallery while picking */
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {items.map((item, idx) => (
            <div
              key={item.imageId}
              className="relative shrink-0 w-20 rounded-md overflow-hidden border border-indigo-500/60 bg-zinc-900"
              title={`${item.filename} (${item.width}×${item.height})`}
            >
              <div className="aspect-square w-full bg-zinc-950 overflow-hidden">
                <img
                  src={item.thumbnailUrl}
                  alt={item.filename}
                  className="w-full h-full object-cover"
                />
              </div>

              <span
                className={`absolute top-1 left-1 px-1 py-0.5 rounded text-[9px] font-mono tabular-nums font-semibold ${
                  idx === 0
                    ? 'bg-rose-600/90 text-white'
                    : 'bg-zinc-950/85 text-zinc-200'
                }`}
              >
                {idx === 0 ? '#1 Cover' : `#${idx + 1}`}
              </span>

              <button
                type="button"
                disabled={disabled}
                onClick={() => onRemoveItem(item.imageId)}
                aria-label={`Remove ${item.filename}`}
                className="absolute top-1 right-1 w-4 h-4 rounded bg-zinc-950/85 text-zinc-300 hover:text-white hover:bg-rose-600 flex items-center justify-center cursor-pointer disabled:opacity-40"
              >
                <X className="w-2.5 h-2.5" />
              </button>

              <div className="flex items-center justify-between bg-zinc-950 border-t border-zinc-800/80 px-1 py-0.5">
                <button
                  type="button"
                  disabled={disabled || idx === 0}
                  onClick={() => onMoveItem(item.imageId, -1)}
                  aria-label="Move left"
                  className="p-0.5 text-zinc-400 hover:text-zinc-100 disabled:opacity-25 cursor-pointer disabled:cursor-default"
                >
                  <ArrowLeft className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  disabled={disabled || idx === items.length - 1}
                  onClick={() => onMoveItem(item.imageId, 1)}
                  aria-label="Move right"
                  className="p-0.5 text-zinc-400 hover:text-zinc-100 disabled:opacity-25 cursor-pointer disabled:cursor-default"
                >
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        /* Dedicated Selected-Only review grid apart from the mini-gallery */
        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2.5 max-h-72 overflow-y-auto pr-0.5">
          {items.map((item, idx) => (
            <div
              key={item.imageId}
              className="rounded-lg overflow-hidden border border-indigo-500/60 bg-zinc-900 flex flex-col"
            >
              <div className="relative aspect-square w-full bg-zinc-950 overflow-hidden">
                <img
                  src={item.thumbnailUrl}
                  alt={item.filename}
                  className="w-full h-full object-cover"
                />
                <span
                  className={`absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums font-semibold ${
                    idx === 0
                      ? 'bg-rose-600/90 text-white'
                      : 'bg-zinc-950/85 text-zinc-200'
                  }`}
                >
                  {idx === 0 ? '#1 Cover' : `#${idx + 1}`}
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onRemoveItem(item.imageId)}
                  aria-label={`Remove ${item.filename}`}
                  className="absolute top-1.5 right-1.5 w-5 h-5 rounded bg-zinc-950/85 text-zinc-300 hover:text-white hover:bg-rose-600 flex items-center justify-center cursor-pointer disabled:opacity-40"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
              <div className="px-2 py-1.5 bg-zinc-950 border-t border-zinc-800/80 space-y-1">
                <div className="text-[10px] font-mono text-zinc-300 truncate" title={item.filename}>
                  {item.filename}
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-mono tabular-nums text-zinc-500">
                    {item.width}×{item.height}
                  </span>
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      disabled={disabled || idx === 0}
                      onClick={() => onMoveItem(item.imageId, -1)}
                      aria-label="Move earlier"
                      className="p-0.5 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 disabled:opacity-25 cursor-pointer disabled:cursor-default"
                    >
                      <ArrowLeft className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled || idx === items.length - 1}
                      onClick={() => onMoveItem(item.imageId, 1)}
                      aria-label="Move later"
                      className="p-0.5 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 disabled:opacity-25 cursor-pointer disabled:cursor-default"
                    >
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
