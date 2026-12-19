import React from 'react';
import {
  CalendarClock,
  CheckSquare,
  Dices,
  Download,
  Heart,
  Layers,
  MessageSquare,
  RotateCcw,
  Sparkles,
  Square,
  Star,
  Trash2,
} from 'lucide-react';
import type {
  ImageRecord,
  LoraExplorerItem,
  ModelInventoryItem,
  PillTypeSettings,
  QueuedGhostCardItem,
} from '../../shared/types.ts';
import { formatImageAspectRatio } from '../../shared/utils.ts';
import type { GalleryViewLayout } from '../GalleryFilterBar.tsx';
import { PendingGhostOverlay } from './PendingGhostOverlay.tsx';
import { handleThumbnailError } from '../../utils/thumbnailRetry.ts';
import { GalleryModelLoraPills } from './GalleryModelLoraPills.tsx';
import { useCivitaiRedDomain } from '../civitai/civitaiDomainPref.ts';

export interface GalleryImageCardProps {
  img: ImageRecord;
  layout: GalleryViewLayout;
  isSelected: boolean;
  attachedGhost: QueuedGhostCardItem | null;
  loraLookup: Map<string, LoraExplorerItem>;
  models: ModelInventoryItem[];
  galleryPillColorsEnabled: boolean;
  civitaiActivityNotificationsEnabled: boolean;
  pillTypeSettings: PillTypeSettings;
  onToggleSelect: (id: number, shiftKey?: boolean) => void;
  onOpenInspector: (image: ImageRecord) => void;
  onOpenCharacterGallery?: (characterId: number) => void;
  onReusePrompt?: (image: ImageRecord) => void;
  onOpenConversation?: (image: ImageRecord) => void;
  onQuickRate: (id: number, rating: number) => void;
  onQuickFavorite: (id: number, nextFav: boolean, seriesId?: number | null) => void;
  onQuickReject?: (id: number, nextRejected: boolean) => void;
  onCancelGhost?: (ghost: QueuedGhostCardItem) => Promise<void> | void;
}

/**
 * Memoized gallery image card with hover/mobile action overlays, optional attached ghost
 * progress overlay, Civitai reaction counters, and shared Base Model/LoRA pills.
 */
export const GalleryImageCard: React.FC<GalleryImageCardProps> = React.memo(
  ({
    img,
    layout,
    isSelected,
    attachedGhost,
    loraLookup,
    models,
    galleryPillColorsEnabled,
    civitaiActivityNotificationsEnabled,
    pillTypeSettings,
    onToggleSelect,
    onOpenInspector,
    onOpenCharacterGallery,
    onReusePrompt,
    onOpenConversation,
    onQuickRate,
    onQuickFavorite,
    onQuickReject,
    onCancelGhost,
  }) => {
    const { resolveUrl } = useCivitaiRedDomain();
    const confirmedChars = img.characters.filter((c) => c.status === 'confirmed');
    const suggestedChars = img.characters.filter((c) => c.status === 'suggested');
    const shareSummary = img.civitaiShareSummary ?? null;
    const showCivitaiScheduled = Boolean(shareSummary && shareSummary.status === 'scheduled');
    const showCivitaiReactions = Boolean(
      civitaiActivityNotificationsEnabled &&
        shareSummary &&
        shareSummary.status === 'published' &&
        (shareSummary.reactionCount > 0 || shareSummary.commentCount > 0)
    );
    const showCivitaiIndicator = showCivitaiReactions || showCivitaiScheduled;

    const renderCivitaiCounters = () => {
      if (!shareSummary) return null;
      if (showCivitaiScheduled) {
        const when = shareSummary.scheduledAt
          ? new Date(shareSummary.scheduledAt).toLocaleString(undefined, {
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
            })
          : '';
        const titleText = when ? `Scheduled on Civitai for ${when}` : 'Scheduled on Civitai';
        const badgeClass =
          'inline-flex items-center gap-1 text-[11px] text-violet-400 hover:text-violet-300 transition-colors';
        return shareSummary.primaryUrl ? (
          <a
            href={resolveUrl(shareSummary.primaryUrl)}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            title={titleText}
            aria-label={titleText}
            className={badgeClass}
          >
            <CalendarClock className="w-3.5 h-3.5" />
          </a>
        ) : (
          <span title={titleText} aria-label={titleText} className={badgeClass}>
            <CalendarClock className="w-3.5 h-3.5" />
          </span>
        );
      }
      if (!showCivitaiReactions) return null;
      const titleText = `${
        shareSummary.hasUnseenActivity ? 'New Civitai activity' : 'Civitai post activity'
      }: ${shareSummary.reactionCount} reactions · ${shareSummary.commentCount} comments`;
      const className = `inline-flex items-center gap-1.5 text-[11px] font-mono tabular-nums transition-colors ${
        shareSummary.hasUnseenActivity
          ? 'text-amber-300 hover:text-amber-200'
          : 'text-emerald-400/90 hover:text-emerald-300'
      }`;
      const content = (
        <>
          {shareSummary.reactionCount > 0 && (
            <span className="inline-flex items-center gap-0.5">
              <Heart className="w-3 h-3" />
              {shareSummary.reactionCount}
            </span>
          )}
          {shareSummary.commentCount > 0 && (
            <span className="inline-flex items-center gap-0.5">
              <MessageSquare className="w-3 h-3" />
              {shareSummary.commentCount}
            </span>
          )}
        </>
      );
      return shareSummary.primaryUrl ? (
        <a
          href={resolveUrl(shareSummary.primaryUrl)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          title={titleText}
          className={className}
        >
          {content}
        </a>
      ) : (
        <span title={titleText} className={className}>
          {content}
        </span>
      );
    };

    const isMultiShotSet = img.seriesKind === 'multi_shot' && (img.seriesCount || 1) > 1;
    const hasStackBadge = (img.seriesCount || 1) > 1 || Boolean(attachedGhost);
    const showFooterRatings =
      confirmedChars.length === 0 &&
      suggestedChars.length === 0 &&
      (showCivitaiIndicator || img.rating > 0);

    return (
      <article
        className={`group relative bg-zinc-900 border rounded-xl overflow-hidden transition-all duration-300 break-inside-avoid ${
          isSelected
            ? 'border-indigo-500 ring-1 ring-indigo-500'
            : 'border-zinc-800/80 hover:border-zinc-700'
        }`}
      >
        {/* Image Container */}
        <div
          onClick={() => onOpenInspector(img)}
          className={`relative bg-zinc-950 overflow-hidden cursor-pointer ${
            layout === 'masonry' ? 'w-full' : 'aspect-square w-full'
          }`}
        >
          <img
            src={img.thumbnailUrl}
            alt={img.filename}
            width={img.width || undefined}
            height={img.height || undefined}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={(e) => handleThumbnailError(e, img.originalUrl)}
            className={`w-full ${
              layout === 'masonry' ? 'h-auto object-contain' : 'h-full object-cover'
            } transition-transform duration-200 group-hover:scale-[1.02]`}
          />

          {/* Translucent Pending / Progress Overlay when appending or upscaling this series */}
          {attachedGhost && (
            <PendingGhostOverlay
              ghost={attachedGhost}
              compact={layout === 'compact'}
              onCancelGhost={onCancelGhost}
            />
          )}

          {/* Top Overlay Controls (Select, Series Badge & Favorite) */}
          <div
            className="absolute top-2 left-2 right-2 flex items-center justify-between pointer-events-none z-30"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={(e) => onToggleSelect(img.id, e.shiftKey)}
                aria-label={`Select ${img.filename}`}
                title="Select image (Shift+Click for range)"
                className={`pointer-events-auto p-1.5 rounded-md bg-black/65 backdrop-blur-xs text-zinc-100 hover:bg-black/85 transition-opacity cursor-pointer select-none mobile-show-actions ${
                  isSelected
                    ? 'opacity-100 text-indigo-400'
                    : 'opacity-100 sm:opacity-0 sm:group-hover:opacity-100'
                }`}
              >
                {isSelected ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
              </button>

              {layout === 'compact' && hasStackBadge && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md bg-black/75 backdrop-blur-xs border text-[11px] font-mono font-semibold text-indigo-200 shadow-sm pointer-events-none ${
                    attachedGhost ? 'border-indigo-400/70' : 'border-indigo-500/40'
                  }`}
                  title={
                    attachedGhost
                      ? 'Generating new iteration onto this series stack'
                      : `${img.seriesCount} images stacked in this series`
                  }
                >
                  <Layers
                    className={`w-3 h-3 text-indigo-400 ${attachedGhost ? 'animate-pulse' : ''}`}
                  />
                  <span>{attachedGhost ? `${img.seriesCount || 1} +1` : img.seriesCount}</span>
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => onQuickFavorite(img.id, !img.isFavorite, img.seriesId ?? null)}
              aria-label="Toggle Favorite"
              className={`pointer-events-auto p-1.5 rounded-md bg-black/65 backdrop-blur-xs transition-opacity cursor-pointer mobile-show-actions ${
                img.isFavorite
                  ? 'opacity-100 text-rose-400'
                  : 'opacity-100 sm:opacity-0 sm:group-hover:opacity-100 text-zinc-300 hover:text-rose-400'
              }`}
            >
              <Heart className={`w-4 h-4 ${img.isFavorite ? 'fill-rose-400' : ''}`} />
            </button>
          </div>

          {/* Bottom Gradient Scrim: Always visible on mobile, hover on desktop */}
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent p-1.5 sm:p-2.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity flex items-center justify-between text-xs mobile-show-actions z-10">
            <div
              className="flex items-center gap-0.5 shrink-0"
              onClick={(e) => e.stopPropagation()}
            >
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  onClick={() => onQuickRate(img.id, img.rating === star ? 0 : star)}
                  className="p-0.5 cursor-pointer"
                >
                  <Star
                    className={`w-3.5 h-3.5 ${
                      star <= img.rating
                        ? 'fill-amber-400 text-amber-400'
                        : 'text-zinc-400 hover:text-amber-300'
                    }`}
                  />
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1">
              {onOpenConversation && (
                <button
                  type="button"
                  disabled={isMultiShotSet}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isMultiShotSet) return;
                    onOpenConversation(img);
                  }}
                  className={`p-1 rounded transition-colors ${
                    isMultiShotSet
                      ? 'text-amber-300/35 cursor-not-allowed'
                      : 'text-amber-300 hover:text-amber-200 hover:bg-zinc-800/80 cursor-pointer'
                  }`}
                  title={
                    isMultiShotSet
                      ? 'Multi-shot set — open the Inspector & Series Mini Gallery to iterate on a specific shot'
                      : img.hasChat || (img.chatSnapshot && img.chatSnapshot.length > 0)
                        ? 'Continue Conversation in Quick Gen'
                        : 'Iterate on this image in Quick Gen Conversation mode'
                  }
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                </button>
              )}
              {onReusePrompt && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onReusePrompt(img);
                  }}
                  className="p-1 text-zinc-300 hover:text-white hover:bg-zinc-800/80 rounded transition-colors cursor-pointer"
                  title="Reuse prompt & settings in Quick Gen"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
              <a
                href={`/api/images/${img.id}/file?download=1`}
                onClick={(e) => e.stopPropagation()}
                className="p-1 text-zinc-200 hover:text-white hover:bg-zinc-800/80 rounded transition-colors"
                title="Download Unchanged Original File"
              >
                <Download className="w-3.5 h-3.5" />
              </a>
              {onQuickReject && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onQuickReject(img.id, !img.isRejected);
                  }}
                  className={`p-1 rounded transition-colors cursor-pointer ${
                    img.isRejected
                      ? 'text-rose-400 hover:text-rose-300 hover:bg-rose-950/60'
                      : 'text-zinc-300 hover:text-rose-400 hover:bg-zinc-800/80'
                  }`}
                  title={
                    img.isRejected ? 'Restore from rejected' : 'Reject image (hide from library)'
                  }
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Card Footer */}
        {layout !== 'compact' && (
          <div onClick={() => onOpenInspector(img)} className="p-3 space-y-1.5 cursor-pointer">
            {/* Top Row: Character Name (if present) */}
            {(confirmedChars.length > 0 || suggestedChars.length > 0) && (
              <div className="flex items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0 truncate">
                  {confirmedChars.length > 0 ? (
                    confirmedChars.map((c, idx) => (
                      <React.Fragment key={c.characterId}>
                        {idx > 0 && (
                          <span className="text-zinc-500 text-xs" aria-hidden="true">
                            ·
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenCharacterGallery?.(c.characterId);
                          }}
                          className="text-sm font-semibold text-zinc-100 hover:text-indigo-400 transition-colors truncate cursor-pointer text-left"
                          title={`Open ${c.characterName}'s gallery`}
                        >
                          {c.characterName}
                        </button>
                      </React.Fragment>
                    ))
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenCharacterGallery?.(suggestedChars[0].characterId);
                      }}
                      className="inline-flex items-center gap-1 text-sm font-semibold text-amber-300 hover:text-amber-200 transition-colors truncate cursor-pointer text-left"
                      title={`Open ${suggestedChars[0].characterName}'s gallery`}
                    >
                      <Sparkles className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">
                        Suggested: {suggestedChars[0].characterName}
                      </span>
                    </button>
                  )}
                </div>
                {(showCivitaiIndicator || img.rating > 0) && (
                  <div className="flex items-center gap-2 shrink-0">
                    {renderCivitaiCounters()}
                    {img.rating > 0 && (
                      <span className="text-xs font-mono tabular-nums text-amber-400 shrink-0">
                        ★ {img.rating}
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Base Model & LoRA Pills */}
            <GalleryModelLoraPills
              checkpointName={img.checkpointName}
              imageLoras={img.loras}
              loraLookup={loraLookup}
              models={models}
              galleryPillColorsEnabled={galleryPillColorsEnabled}
              pillTypeSettings={pillTypeSettings}
            />

            {/* Image Details: Resolution, Ratio & Random Roll */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400 font-mono tabular-nums min-w-0">
                <span>
                  {img.width}×{img.height}
                </span>
                {img.width > 0 && img.height > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{formatImageAspectRatio(img.width, img.height)}</span>
                  </>
                )}
                {img.isRandomRoll && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span
                      title="Generated via Random Roll"
                      aria-label="Generated via Random Roll"
                      className="inline-flex items-center text-indigo-400"
                    >
                      <Dices className="w-3.5 h-3.5" />
                    </span>
                  </>
                )}
              </div>

              {(hasStackBadge || showFooterRatings) && (
                <div className="flex items-center gap-2 shrink-0">
                  {showFooterRatings && (
                    <>
                      {renderCivitaiCounters()}
                      {img.rating > 0 && (
                        <span className="text-xs font-mono tabular-nums text-amber-400 shrink-0">
                          ★ {img.rating}
                        </span>
                      )}
                    </>
                  )}
                  {hasStackBadge && (
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-mono tabular-nums font-semibold ${
                        attachedGhost ? 'text-indigo-300' : 'text-indigo-400'
                      }`}
                      title={
                        attachedGhost
                          ? 'Generating new iteration onto this series stack'
                          : `${img.seriesCount} images stacked in this series`
                      }
                    >
                      <Layers
                        className={`w-3.5 h-3.5 ${attachedGhost ? 'animate-pulse' : ''}`}
                      />
                      <span>
                        {attachedGhost ? `${img.seriesCount || 1} +1` : img.seriesCount}
                      </span>
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </article>
    );
  }
);
