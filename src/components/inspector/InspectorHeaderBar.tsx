import React from 'react';
import {
  BookmarkPlus,
  CalendarClock,
  Dices,
  ExternalLink,
  Heart,
  Keyboard,
  Loader2,
  MessageSquare,
  Share2,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { CivitaiShareEligibilityResponse } from '../../shared/apiTypes.ts';
import type { ImageRecord } from '../../shared/types.ts';
import { formatScheduledLabel } from './CivitaiPostScheduleControls.tsx';
import type { InspectorCivitaiVisualState } from './useInspectorCivitaiShare.ts';
import { useCivitaiRedDomain } from '../civitai/civitaiDomainPref.ts';

interface InspectorHeaderBarProps {
  activeImage: ImageRecord;
  hasPresetModels: boolean;
  isCreatingPreset: boolean;
  nextUserPresetName: string;
  onRate: (rating: number) => void;
  onToggleFavorite: () => void;
  onCreatePreset: () => void;
  onReusePrompt?: () => void;
  onReject: () => void;
  isLoadingShareStatus: boolean;
  canOpenShareModal: boolean;
  civitaiShareStatus: CivitaiShareEligibilityResponse | null;
  civitaiVisualState: InspectorCivitaiVisualState;
  civitaiActivityNotificationsEnabled: boolean;
  showDesktopFeedbackSection: boolean;
  onOpenCivitaiDraftModal: () => void;
  showShortcutsHelp: boolean;
  onToggleShortcutsHelp: () => void;
  onClose: () => void;
}

/** Computes button styling for the Civitai Share toolbar icon based on status and eligibility. */
function getCivitaiShareButtonClass(
  disabled: boolean,
  visual: InspectorCivitaiVisualState
): string {
  if (disabled) {
    if (!visual.hasShare) {
      return 'bg-zinc-950 border-zinc-800/70 text-zinc-600 cursor-not-allowed opacity-45';
    }
    if (visual.hasUnseenActivity) {
      return 'bg-amber-500/15 border-amber-500/40 text-amber-300/70 cursor-not-allowed';
    }
    if (visual.status === 'published') {
      return 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300/70 cursor-not-allowed';
    }
    if (visual.status === 'scheduled') {
      return 'bg-violet-500/10 border-violet-500/35 text-violet-300/70 cursor-not-allowed';
    }
    return 'bg-sky-500/10 border-sky-500/35 text-sky-300/70 cursor-not-allowed';
  }
  if (visual.hasUnseenActivity) {
    return 'bg-amber-500/20 border-amber-500/55 text-amber-300 hover:bg-amber-500/30 cursor-pointer';
  }
  if (visual.status === 'published') {
    return 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300 hover:bg-emerald-500/25 cursor-pointer';
  }
  if (visual.status === 'scheduled') {
    return 'bg-violet-500/15 border-violet-500/45 text-violet-300 hover:bg-violet-500/25 cursor-pointer';
  }
  if (visual.hasShare) {
    return 'bg-sky-500/15 border-sky-500/45 text-sky-300 hover:bg-sky-500/25 cursor-pointer';
  }
  return 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-indigo-300 hover:border-indigo-500/50 cursor-pointer';
}

/** Builds the descriptive tooltip for the Civitai Share button. */
function getCivitaiShareButtonTitle(
  isLoading: boolean,
  canOpen: boolean,
  status: CivitaiShareEligibilityResponse | null,
  visual: InspectorCivitaiVisualState
): string {
  if (isLoading) return 'Checking Civitai sharing eligibility...';
  if (!status) return 'Unable to verify Civitai sharing status';
  if (!canOpen) {
    return [...status.reasons, status.stack?.disabledReason].filter(Boolean).join(' ');
  }
  if (visual.hasUnseenActivity) {
    return `New Civitai activity (${visual.reactionCount} likes · ${visual.commentCount} comments)`;
  }
  if (visual.status === 'published') {
    return `Published on Civitai (${visual.reactionCount} likes · ${visual.commentCount} comments)`;
  }
  if (visual.status === 'scheduled') {
    const when = formatScheduledLabel(visual.scheduledAt);
    return when ? `Scheduled on Civitai for ${when}` : 'Scheduled on Civitai';
  }
  if (visual.hasShare) {
    return `Share to Civitai (${visual.totalDrafts} draft(s) already created)`;
  }
  if (!status.eligible && status.stack?.eligible) {
    return `Share stack to Civitai (${status.stack.eligibleCount} eligible images)`;
  }
  return 'Share to Civitai (Draft, Publish Now, or Schedule)';
}

/**
 * Sticky top action bar for the Image Inspector right pane:
 * rating stars, favorite, create preset, Quick Gen reuse, reject, Civitai share status,
 * keyboard shortcuts popover, and close button.
 */
export const InspectorHeaderBar: React.FC<InspectorHeaderBarProps> = ({
  activeImage,
  hasPresetModels,
  isCreatingPreset,
  nextUserPresetName,
  onRate,
  onToggleFavorite,
  onCreatePreset,
  onReusePrompt,
  onReject,
  isLoadingShareStatus,
  canOpenShareModal,
  civitaiShareStatus,
  civitaiVisualState,
  civitaiActivityNotificationsEnabled,
  showDesktopFeedbackSection,
  onOpenCivitaiDraftModal,
  showShortcutsHelp,
  onToggleShortcutsHelp,
  onClose,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();
  const shareDisabled = isLoadingShareStatus || !canOpenShareModal;

  return (
    <div className="shrink-0 z-10 bg-zinc-900/95 backdrop-blur-xs border-b border-zinc-800 px-3 sm:px-5 py-3 sm:py-3.5 flex items-center justify-between gap-2 sm:gap-3">
      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2.5 min-w-0">
        {/* 1-5 Star Rating */}
        <div
          className="flex items-center gap-0.5 sm:gap-1 shrink-0"
          title="Rate 1–5 (Keys 1–5, 0 to clear)"
        >
          {[1, 2, 3, 4, 5].map((star) => (
            <button
              key={star}
              type="button"
              onClick={() => onRate(star)}
              className="p-0.5 cursor-pointer"
              title={`Rate ${star} star${star === 1 ? '' : 's'} (Key ${star})`}
            >
              <Star
                className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${
                  star <= activeImage.rating
                    ? 'fill-amber-400 text-amber-400'
                    : 'text-zinc-500 hover:text-amber-300'
                }`}
              />
            </button>
          ))}
        </div>

        {/* Favorite / Series Poster */}
        <button
          type="button"
          onClick={onToggleFavorite}
          className={`p-1.5 rounded-lg border cursor-pointer shrink-0 ${
            activeImage.isFavorite
              ? 'bg-rose-500/15 border-rose-500/40 text-rose-400'
              : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-rose-300'
          }`}
          title={
            (activeImage.seriesItems?.length || 0) > 1
              ? 'Set as Series Poster (F)'
              : 'Toggle Favorite (F)'
          }
        >
          <Heart
            className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${activeImage.isFavorite ? 'fill-rose-400' : ''}`}
          />
        </button>

        {/* Create Preset from Image */}
        <button
          type="button"
          disabled={!hasPresetModels || isCreatingPreset}
          onClick={onCreatePreset}
          className={`p-1.5 rounded-lg border shrink-0 transition-colors ${
            !hasPresetModels
              ? 'bg-zinc-950 border-zinc-800/70 text-zinc-600 cursor-not-allowed opacity-50'
              : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-fuchsia-300 hover:border-fuchsia-500/50 cursor-pointer'
          }`}
          title={
            !hasPresetModels
              ? 'No Base Model or LoRAs found on this image'
              : `Create Preset (${nextUserPresetName}) from this image's Base Model & LoRA(s)`
          }
        >
          {isCreatingPreset ? (
            <Loader2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 animate-spin text-fuchsia-400" />
          ) : (
            <BookmarkPlus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          )}
        </button>

        {/* Send Prompt & Settings to Quick Gen */}
        {onReusePrompt && (
          <button
            type="button"
            onClick={onReusePrompt}
            className="p-1.5 rounded-lg border bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-indigo-300 hover:border-indigo-500/50 cursor-pointer shrink-0 transition-colors"
            title="Send prompt & settings to Quick Gen (adds to stack; cancel stack pill to attach as Inspo)"
            aria-label="Send prompt and settings to Quick Gen"
          >
            <Sparkles className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          </button>
        )}

        {/* Reject / Restore */}
        <button
          type="button"
          onClick={onReject}
          className={`p-1.5 rounded-lg border cursor-pointer shrink-0 ${
            activeImage.isRejected
              ? 'bg-rose-500/20 border-rose-500/50 text-rose-400'
              : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-rose-300'
          }`}
          title={
            activeImage.isRejected
              ? 'Restore from Rejected (X / Delete)'
              : 'Reject Image & Advance (X / Delete)'
          }
        >
          <Trash2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
        </button>

        {/* Civitai Draft Share */}
        <button
          type="button"
          disabled={shareDisabled}
          onClick={() => {
            if (canOpenShareModal) {
              onOpenCivitaiDraftModal();
            }
          }}
          className={`p-1.5 rounded-lg border shrink-0 transition-colors ${getCivitaiShareButtonClass(
            shareDisabled,
            civitaiVisualState
          )}`}
          title={getCivitaiShareButtonTitle(
            isLoadingShareStatus,
            canOpenShareModal,
            civitaiShareStatus,
            civitaiVisualState
          )}
          aria-label="Share on Civitai as Private Draft"
        >
          {isLoadingShareStatus ? (
            <Loader2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 animate-spin text-zinc-500" />
          ) : (
            <Share2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          )}
        </button>

        {/* Civitai Published / Scheduled / Draft External Link Badge */}
        {civitaiVisualState.hasShare && civitaiVisualState.primaryUrl && (
          <a
            href={resolveUrl(civitaiVisualState.primaryUrl)}
            target="_blank"
            rel="noopener noreferrer"
            className={`${
              showDesktopFeedbackSection ? 'inline-flex lg:hidden' : 'inline-flex'
            } items-center gap-1 sm:gap-1.5 px-1.5 sm:px-2 py-1 rounded-md border text-[10px] sm:text-[11px] font-medium shrink-0 transition-colors ${
              civitaiActivityNotificationsEnabled && civitaiVisualState.hasUnseenActivity
                ? 'bg-amber-500/15 border-amber-500/45 text-amber-200 hover:bg-amber-500/25'
                : civitaiVisualState.status === 'published'
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/25'
                  : civitaiVisualState.status === 'scheduled'
                    ? 'bg-violet-500/15 border-violet-500/40 text-violet-200 hover:bg-violet-500/25'
                    : 'bg-sky-500/15 border-sky-500/40 text-sky-200 hover:bg-sky-500/25'
            }`}
            title={
              civitaiVisualState.status === 'published'
                ? 'Open published post on Civitai'
                : civitaiVisualState.status === 'scheduled'
                  ? `Scheduled on Civitai${
                      civitaiVisualState.scheduledAt
                        ? ` for ${formatScheduledLabel(civitaiVisualState.scheduledAt)}`
                        : ''
                    } — click to open editor`
                  : 'Open draft editor on Civitai'
            }
          >
            {civitaiActivityNotificationsEnabled && civitaiVisualState.hasUnseenActivity && (
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
            )}
            {civitaiVisualState.status === 'published' ? (
              <>
                <span>Published</span>
                {civitaiActivityNotificationsEnabled &&
                  (civitaiVisualState.reactionCount > 0 || civitaiVisualState.commentCount > 0) && (
                    <span className="inline-flex items-center gap-1 sm:gap-1.5 font-mono tabular-nums text-[10px] opacity-90">
                      {civitaiVisualState.reactionCount > 0 && (
                        <span className="inline-flex items-center gap-0.5">
                          <Heart className="w-2.5 h-2.5" />
                          {civitaiVisualState.reactionCount}
                        </span>
                      )}
                      {civitaiVisualState.commentCount > 0 && (
                        <span className="inline-flex items-center gap-0.5">
                          <MessageSquare className="w-2.5 h-2.5" />
                          {civitaiVisualState.commentCount}
                        </span>
                      )}
                    </span>
                  )}
              </>
            ) : civitaiVisualState.status === 'scheduled' ? (
              <span className="inline-flex items-center gap-1">
                <CalendarClock className="w-3 h-3 shrink-0" />
                <span>Scheduled</span>
              </span>
            ) : (
              <span>Draft</span>
            )}
            <ExternalLink className="w-2.5 h-2.5 opacity-75" />
          </a>
        )}

        {/* Random Roll Indicator */}
        {activeImage.isRandomRoll && (
          <span
            title="Generated via Random Roll"
            aria-label="Generated via Random Roll"
            className="inline-flex items-center justify-center p-1.5 rounded-lg bg-indigo-500/15 border border-indigo-500/35 text-indigo-300 shrink-0"
          >
            <Dices className="w-3.5 h-3.5" />
          </span>
        )}
      </div>

      {/* Desktop Keyboard Shortcuts & Close Controls */}
      <div className="relative hidden lg:flex items-center gap-1.5 sm:gap-2 shrink-0">
        <button
          type="button"
          onClick={onToggleShortcutsHelp}
          className={`p-1.5 rounded-lg border cursor-pointer shrink-0 transition-colors ${
            showShortcutsHelp
              ? 'bg-indigo-600/20 border-indigo-500/70 text-indigo-300'
              : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
          }`}
          title="Keyboard Shortcuts (?)"
        >
          <Keyboard className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-400 hover:text-zinc-100 cursor-pointer shrink-0"
          title="Close Inspector (Esc)"
        >
          <X className="w-4 h-4" />
        </button>

        {showShortcutsHelp && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute right-0 top-11 w-64 rounded-xl bg-zinc-950 border border-zinc-700/80 shadow-2xl p-3 text-[11px] text-zinc-300 space-y-1.5 z-30"
          >
            <div className="flex items-center justify-between pb-1 border-b border-zinc-800">
              <span className="font-display font-semibold text-zinc-100">Curation Shortcuts</span>
              <span className="text-zinc-500 font-mono">?</span>
            </div>
            <div className="flex justify-between">
              <span>Rate 1–5 / Clear</span>
              <span className="font-mono text-zinc-400">1–5 / 0</span>
            </div>
            <div className="flex justify-between">
              <span>Favorite / Poster</span>
              <span className="font-mono text-zinc-400">F</span>
            </div>
            <div className="flex justify-between">
              <span>Reject & Next</span>
              <span className="font-mono text-zinc-400">X / Del</span>
            </div>
            <div className="flex justify-between">
              <span>Toggle Loupe</span>
              <span className="font-mono text-zinc-400">L</span>
            </div>
            <div className="flex justify-between">
              <span>Stack Mini Gallery</span>
              <span className="font-mono text-zinc-400">S</span>
            </div>
            <div className="flex justify-between">
              <span>Fullscreen</span>
              <span className="font-mono text-zinc-400">Space</span>
            </div>
            <div className="flex justify-between">
              <span>Prev / Next Photo</span>
              <span className="font-mono text-zinc-400">← / →</span>
            </div>
            <div className="flex justify-between">
              <span>Prev / Next Stack</span>
              <span className="font-mono text-zinc-400">[ / ]</span>
            </div>
            <div className="flex justify-between">
              <span>Close / Exit</span>
              <span className="font-mono text-zinc-400">Esc</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
