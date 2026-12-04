import React from 'react';
import type {
  LoraExplorerItem,
  ModelInventoryItem,
  PillTypeSettings,
  QueuedGhostCardItem,
} from '../../shared/types.ts';
import { formatImageAspectRatio } from '../../shared/utils.ts';
import type { GalleryViewLayout } from '../GalleryFilterBar.tsx';
import { GhostCancelButton } from './GhostCancelButton.tsx';
import { GalleryModelLoraPills } from './GalleryModelLoraPills.tsx';

export interface GalleryGhostCardProps {
  ghost: QueuedGhostCardItem;
  layout: GalleryViewLayout;
  loraLookup: Map<string, LoraExplorerItem>;
  models: ModelInventoryItem[];
  galleryPillColorsEnabled: boolean;
  pillTypeSettings: PillTypeSettings;
  onCancelGhost?: (ghost: QueuedGhostCardItem) => Promise<void> | void;
}

/**
 * Standalone queued or actively generating placeholder card displayed at the front of the gallery.
 */
export const GalleryGhostCard: React.FC<GalleryGhostCardProps> = React.memo(
  ({
    ghost,
    layout,
    loraLookup,
    models,
    galleryPillColorsEnabled,
    pillTypeSettings,
    onCancelGhost,
  }) => {
    const isQueuedOnly = ghost.state === 'queued' || ghost.progressPercent === null;
    const displayPct = Math.min(100, Math.max(0, ghost.progressPercent ?? 0));
    const totalCount = Number(ghost.batchTotalCount || 0);
    const currentNum = Number(ghost.batchCurrentNumber || ghost.itemIndex || 1);
    const showBatchCount = totalCount > 1;

    return (
      <article
        aria-busy="true"
        className="relative bg-zinc-900 border border-zinc-800/80 rounded-xl overflow-hidden break-inside-avoid select-none pointer-events-none"
      >
        {/* Ghost Image Placeholder Area */}
        <div
          style={
            layout === 'masonry'
              ? { aspectRatio: `${ghost.width} / ${ghost.height}` }
              : undefined
          }
          className={`relative bg-zinc-950/90 overflow-hidden flex flex-col items-center justify-center p-4 text-center ${
            layout === 'masonry' ? 'w-full' : 'aspect-square w-full'
          }`}
        >
          {isQueuedOnly ? (
            <div className="flex flex-col items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-zinc-500 animate-pulse" />
              <span className="text-xs font-medium tracking-wider uppercase text-zinc-400">
                Pending
              </span>
              {showBatchCount && (
                <span className="text-xs font-mono tabular-nums text-zinc-300">
                  {currentNum} of {totalCount}
                </span>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2 w-full max-w-[140px]">
              <span className="text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-indigo-300 tracking-tight">
                {displayPct}%
              </span>
              <div className="w-full h-1.5 bg-zinc-800/90 rounded-full overflow-hidden">
                <div
                  className="h-full bg-indigo-500 transition-all duration-300 ease-out rounded-full"
                  style={{ width: `${displayPct}%` }}
                />
              </div>
              {showBatchCount && (
                <span className="text-xs font-mono tabular-nums text-zinc-300">
                  {currentNum} of {totalCount}
                </span>
              )}
            </div>
          )}
          <GhostCancelButton ghost={ghost} onCancelGhost={onCancelGhost} variant="corner" />
        </div>

        {/* Card Footer matching standard gallery card layout */}
        {layout !== 'compact' && (
          <div className="p-3 space-y-1.5">
            {ghost.characterName && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-zinc-100 truncate">
                  {ghost.characterName}
                </span>
              </div>
            )}

            <GalleryModelLoraPills
              checkpointName={ghost.checkpointName}
              loraNames={ghost.loraNames}
              loraCount={ghost.loraCount}
              loraLookup={loraLookup}
              models={models}
              galleryPillColorsEnabled={galleryPillColorsEnabled}
              pillTypeSettings={pillTypeSettings}
            />

            {/* Resolution & Ratio */}
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400 font-mono tabular-nums">
              <span>
                {ghost.width}×{ghost.height}
              </span>
              {ghost.width > 0 && ghost.height > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{formatImageAspectRatio(ghost.width, ghost.height)}</span>
                </>
              )}
            </div>
          </div>
        )}
      </article>
    );
  }
);
