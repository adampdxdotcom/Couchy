import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Box,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Image as ImageIcon,
  LayoutGrid,
  Loader2,
  PanelRightClose,
  Pencil,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CivitaiDraftModelItem,
  CivitaiScheduledImagePostItem,
} from '../../../shared/civitaiUploadTypes.ts';
import type { ScheduledReleaseEntry } from './civitaiScheduleCalendarUtils.ts';
import { CivitaiScheduleCalendarPicker } from './CivitaiScheduleCalendarPicker.tsx';
import { ScheduledImageThumb } from './CivitaiScheduleDayTooltip.tsx';
import { useCivitaiModelPreviewImage } from './useCivitaiModelPreviewImage.ts';
import {
  formatDateTimeLabel,
  getDefaultScheduleLocalValue,
  localDateTimeToIso,
  toDateTimeLocalValue,
} from '../upload/civitaiUploadHelpers.ts';
import { useCivitaiRedDomain } from '../civitaiDomainPref.ts';

interface CivitaiCalendarSidePanelProps {
  selectedEntry: ScheduledReleaseEntry | null;
  focusedDayKey: string | null;
  focusedDayEntries: ScheduledReleaseEntry[];
  upcomingEntries: ScheduledReleaseEntry[];
  drafts: CivitaiDraftModelItem[];
  scheduledImages: CivitaiScheduledImagePostItem[];
  isBusy: boolean;
  actionError: string | null;
  onSelectEntry: (entry: ScheduledReleaseEntry) => void;
  onClearFocusedDay: () => void;
  onCloseSelection: () => void;
  onCollapse: () => void;
  onReschedule: (entry: ScheduledReleaseEntry, nextIso: string) => Promise<void>;
  onPublishNow: (entry: ScheduledReleaseEntry) => Promise<void>;
  onEditModel?: (modelId: number, versionId?: number | null) => void;
  onEditPost?: (postId: number) => void;
  onDeletePost?: (entry: ScheduledReleaseEntry) => Promise<void>;
  onDeleteShowcase?: (entry: ScheduledReleaseEntry) => Promise<void>;
  onOpenShowcaseTab?: () => void;
}

function formatDayKeyHeading(dayKey: string): string {
  const m = dayKey.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return dayKey;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return dayKey;
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

const IMAGE_MIN_LEAD_MS = 10 * 60 * 1000;

/**
 * Side panel rendered beside the full Civitai Schedule calendar.
 * Shows an upcoming release queue when idle, and switches to an inline Reschedule,
 * Publish Now, and Edit/Open panel when any scheduled model or image post is clicked.
 */
export const CivitaiCalendarSidePanel: React.FC<CivitaiCalendarSidePanelProps> = ({
  selectedEntry,
  focusedDayKey,
  focusedDayEntries,
  upcomingEntries,
  drafts,
  scheduledImages,
  isBusy,
  actionError,
  onSelectEntry,
  onClearFocusedDay,
  onCloseSelection,
  onCollapse,
  onReschedule,
  onPublishNow,
  onEditModel,
  onEditPost,
  onDeletePost,
  onDeleteShowcase,
  onOpenShowcaseTab,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();
  const [scheduleValue, setScheduleValue] = useState<string>(getDefaultScheduleLocalValue);
  const [localError, setLocalError] = useState<string | null>(null);
  const [upcomingExpanded, setUpcomingExpanded] = useState<boolean>(false);
  const [confirmDelete, setConfirmDelete] = useState<boolean>(false);
  const modelPreview = useCivitaiModelPreviewImage(
    selectedEntry?.modelId,
    selectedEntry?.versionId ?? selectedEntry?.versionIds?.[0] ?? null,
    Boolean(selectedEntry && selectedEntry.kind === 'model')
  );

  useEffect(() => {
    setLocalError(null);
    setConfirmDelete(false);
    if (!selectedEntry) return;
    const parsed = new Date(selectedEntry.iso);
    if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > Date.now()) {
      setScheduleValue(toDateTimeLocalValue(parsed));
    } else {
      setScheduleValue(getDefaultScheduleLocalValue());
    }
  }, [selectedEntry?.key, selectedEntry?.iso]);

  const renderQueueButton = (entry: ScheduledReleaseEntry, showDate: boolean) => {
    const isImage = entry.kind === 'image';
    const isShowcase = entry.kind === 'showcase';
    const isPastEntry = Boolean(entry.isPast);
    return (
      <button
        key={entry.key}
        type="button"
        onClick={() => onSelectEntry(entry)}
        className={`w-full flex items-center gap-2.5 p-2 rounded-lg bg-zinc-900/75 hover:bg-zinc-900 border border-zinc-800/80 hover:border-zinc-700 text-left cursor-pointer transition-colors ${
          isPastEntry ? 'opacity-70 saturate-50' : ''
        }`}
      >
        {isImage ? (
          <ScheduledImageThumb
            src={entry.thumbnailUrl}
            className={`w-8 h-8 rounded border bg-zinc-950 ${
              isPastEntry ? 'border-sky-500/25' : 'border-sky-500/40'
            }`}
            iconClassName={`w-3.5 h-3.5 ${isPastEntry ? 'text-sky-400/50' : 'text-sky-400/80'}`}
            badgeText={entry.imageCount && entry.imageCount > 1 ? `+${entry.imageCount - 1}` : null}
          />
        ) : isShowcase ? (
          <div
            className={`w-8 h-8 rounded border flex items-center justify-center shrink-0 ${
              isPastEntry
                ? 'bg-violet-500/[0.06] border-violet-500/20'
                : 'bg-violet-500/10 border-violet-500/35'
            }`}
          >
            <LayoutGrid
              className={`w-3.5 h-3.5 ${isPastEntry ? 'text-violet-300/60' : 'text-violet-300'}`}
            />
          </div>
        ) : (
          <div
            className={`w-8 h-8 rounded border flex items-center justify-center shrink-0 ${
              isPastEntry
                ? 'bg-amber-500/[0.06] border-amber-500/20'
                : 'bg-amber-500/10 border-amber-500/35'
            }`}
          >
            <Box className={`w-3.5 h-3.5 ${isPastEntry ? 'text-amber-300/60' : 'text-amber-300'}`} />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-medium text-zinc-100 truncate">{entry.label}</div>
          <div className="flex items-center gap-1.5 text-[10px] font-mono tabular-nums">
            <span
              className={
                isImage
                  ? isPastEntry
                    ? 'text-sky-300/65'
                    : 'text-sky-300/90'
                  : isShowcase
                  ? isPastEntry
                    ? 'text-violet-300/65'
                    : 'text-violet-300/90'
                  : isPastEntry
                  ? 'text-amber-300/65'
                  : 'text-amber-300/90'
              }
            >
              {showDate ? formatDateTimeLabel(entry.iso) ?? entry.timeLabel : entry.timeLabel}
            </span>
            {isPastEntry && (
              <span className="text-zinc-500">· {isShowcase ? 'Executed' : 'Published'}</span>
            )}
          </div>
        </div>
      </button>
    );
  };

  if (!selectedEntry) {
    const focusedHeading = focusedDayKey ? formatDayKeyHeading(focusedDayKey) : null;

    return (
      <aside className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
              <CalendarClock className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span>Schedule Inspector</span>
            </div>
            <p className="text-[11px] text-zinc-400 leading-relaxed">
              Click any scheduled model or image to reschedule or publish it, or drag a row onto
              another date to move it while keeping the same time.
            </p>
          </div>
          <button
            type="button"
            onClick={onCollapse}
            title="Collapse Schedule Inspector"
            aria-label="Collapse Schedule Inspector"
            className="p-1 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-zinc-900 cursor-pointer shrink-0"
          >
            <PanelRightClose className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Focused day section when the user clicked a day cell */}
        {focusedHeading && (
          <div className="pt-2.5 border-t border-zinc-800/80 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-indigo-300">
                {focusedHeading}{' '}
                <span className="font-mono text-zinc-500">({focusedDayEntries.length})</span>
              </span>
              <button
                type="button"
                onClick={onClearFocusedDay}
                className="text-[10px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
              >
                Show all
              </button>
            </div>
            {focusedDayEntries.length === 0 ? (
              <p className="text-[11px] text-zinc-500">
                Nothing scheduled on {focusedHeading}.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-64 overflow-y-auto pr-0.5">
                {focusedDayEntries.map((entry) => renderQueueButton(entry, false))}
              </div>
            )}
          </div>
        )}

        <div className="pt-2.5 border-t border-zinc-800/80 space-y-2">
          <button
            type="button"
            aria-expanded={upcomingExpanded}
            onClick={() => setUpcomingExpanded((prev) => !prev)}
            className="w-full flex items-center justify-between gap-2 text-[11px] font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer transition-colors"
          >
            <span>
              Next Upcoming{' '}
              <span className="font-mono tabular-nums text-zinc-500">
                ({upcomingEntries.length})
              </span>
            </span>
            {upcomingExpanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
            )}
          </button>
          {upcomingExpanded &&
            (upcomingEntries.length === 0 ? (
              <p className="text-[11px] text-zinc-500">No upcoming items scheduled.</p>
            ) : (
              <div className="space-y-1.5 max-h-[360px] overflow-y-auto pr-0.5">
                {upcomingEntries.slice(0, 10).map((entry) => renderQueueButton(entry, true))}
              </div>
            ))}
        </div>
      </aside>
    );
  }

  const isImage = selectedEntry.kind === 'image';
  const isShowcase = selectedEntry.kind === 'showcase';
  const isPastEntry = Boolean(selectedEntry.isPast);
  const canSubmitModel = isImage || isShowcase || selectedEntry.hasFiles !== false;
  const openUrl = isShowcase
    ? null
    : isImage
    ? isPastEntry
      ? selectedEntry.publishedUrl
        ? resolveUrl(selectedEntry.publishedUrl)
        : selectedEntry.civitaiPostId
        ? resolveUrl(`https://civitai.com/posts/${selectedEntry.civitaiPostId}`)
        : null
      : selectedEntry.draftUrl
      ? resolveUrl(selectedEntry.draftUrl)
      : selectedEntry.civitaiPostId
      ? resolveUrl(`https://civitai.com/posts/${selectedEntry.civitaiPostId}/edit`)
      : null
    : selectedEntry.publishedUrl || selectedEntry.url
    ? resolveUrl((selectedEntry.publishedUrl || selectedEntry.url)!)
    : null;
  const wizardUrl =
    !isImage && !isShowcase && !isPastEntry && selectedEntry.wizardUrl
      ? resolveUrl(selectedEntry.wizardUrl)
      : null;

  const handleSaveSchedule = () => {
    const iso = localDateTimeToIso(scheduleValue);
    const minLeadMs = isImage ? IMAGE_MIN_LEAD_MS - 30_000 : 0;
    if (!iso || new Date(iso).getTime() <= Date.now() + minLeadMs) {
      setLocalError(
        isImage
          ? 'Scheduled image time must be at least 10 minutes in the future.'
          : 'Choose a future date and time.'
      );
      return;
    }
    setLocalError(null);
    void onReschedule(selectedEntry, iso);
  };

  const displayError = localError || actionError;

  return (
    <aside className="rounded-xl border border-zinc-800 bg-zinc-950/85 p-4 space-y-3.5">
      {/* Selected item header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider">
            {isImage ? (
              <>
                <ImageIcon className={`w-3 h-3 ${isPastEntry ? 'text-sky-400/60' : 'text-sky-400'}`} />
                <span className={isPastEntry ? 'text-sky-300/70' : 'text-sky-300'}>
                  {isPastEntry ? 'Published' : 'Scheduled'} Image
                  {selectedEntry.imageCount && selectedEntry.imageCount > 1
                    ? ` Stack (${selectedEntry.imageCount})`
                    : ' Post'}
                </span>
              </>
            ) : isShowcase ? (
              <>
                <LayoutGrid
                  className={`w-3 h-3 ${isPastEntry ? 'text-violet-400/60' : 'text-violet-400'}`}
                />
                <span className={isPastEntry ? 'text-violet-300/70' : 'text-violet-300'}>
                  {isPastEntry ? 'Executed' : 'Scheduled'} Showcase
                </span>
              </>
            ) : (
              <>
                <Box className={`w-3 h-3 ${isPastEntry ? 'text-amber-400/60' : 'text-amber-400'}`} />
                <span className={isPastEntry ? 'text-amber-300/70' : 'text-amber-300'}>
                  {isPastEntry ? 'Published' : 'Scheduled'}{' '}
                  {selectedEntry.targetType === 'version' ? 'Version' : selectedEntry.modelType || 'Model'}
                </span>
              </>
            )}
          </div>
          <h4 className="text-xs font-semibold text-zinc-100 break-words leading-snug">
            {selectedEntry.label}
          </h4>
          <div className="text-[11px] font-mono tabular-nums text-zinc-400">
            {formatDateTimeLabel(selectedEntry.iso)}
          </div>
        </div>

        <div className="inline-flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={onCloseSelection}
            title="Back to queue"
            aria-label="Back to queue"
            className="p-1 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-zinc-900 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onCollapse}
            title="Collapse Schedule Inspector"
            aria-label="Collapse Schedule Inspector"
            className="p-1 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-zinc-900 cursor-pointer"
          >
            <PanelRightClose className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Image preview or model/showcase metadata summary */}
      {isImage ? (
        <div className="space-y-1.5">
          <ScheduledImageThumb
            src={selectedEntry.thumbnailUrl}
            alt={selectedEntry.label}
            className="w-full min-h-[96px] max-h-44 rounded-lg border border-sky-500/35 bg-zinc-900"
            imgClassName="w-full max-h-44 object-contain"
            iconClassName="w-7 h-7 text-sky-400/70"
            badgeText={
              selectedEntry.imageCount && selectedEntry.imageCount > 1
                ? `${selectedEntry.imageCount} images`
                : null
            }
          />
          <div className="text-[11px] text-zinc-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            {selectedEntry.civitaiPostId && (
              <span className="font-mono text-zinc-500">Post #{selectedEntry.civitaiPostId}</span>
            )}
            {selectedEntry.characterName && <span>Character: {selectedEntry.characterName}</span>}
            {selectedEntry.filename && (
              <span className="font-mono text-[10px] text-zinc-500 truncate max-w-full">
                {selectedEntry.filename}
              </span>
            )}
          </div>
        </div>
      ) : isShowcase ? (
        <div className="space-y-1.5 text-[11px] text-zinc-400">
          <div>
            Orchestrated by Couchy — runs automatically while Couchy is online (or on next startup).
          </div>
          {selectedEntry.showcaseStatus === 'failed' && selectedEntry.showcaseError && (
            <div className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-md bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-200">
              <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
              <span>{selectedEntry.showcaseError}</span>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-1.5">
          {modelPreview.isLoading ? (
            <div className="w-full h-24 rounded-lg border border-amber-500/25 bg-zinc-900/80 flex items-center justify-center gap-1.5 text-[11px] text-zinc-500">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400/70" />
              <span>Loading preview…</span>
            </div>
          ) : modelPreview.url ? (
            <ScheduledImageThumb
              src={modelPreview.url}
              alt={selectedEntry.label}
              className={`w-full min-h-[96px] max-h-44 rounded-lg border bg-zinc-900 ${
                isPastEntry ? 'border-amber-500/25' : 'border-amber-500/35'
              }`}
              imgClassName="w-full max-h-44 object-contain"
              iconClassName="w-7 h-7 text-amber-400/70"
              badgeClassName="text-amber-200"
              badgeText={
                modelPreview.imageCount > 1 ? `${modelPreview.imageCount} images` : null
              }
            />
          ) : null}
          <div className="text-[11px] text-zinc-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            {selectedEntry.modelId && (
              <span className="font-mono text-zinc-500">Model #{selectedEntry.modelId}</span>
            )}
            {selectedEntry.baseModel && <span>Base: {selectedEntry.baseModel}</span>}
          </div>
        </div>
      )}

      {/* Quick external / edit / delete links */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {isShowcase && onOpenShowcaseTab && (
            <button
              type="button"
              disabled={isBusy}
              onClick={onOpenShowcaseTab}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-violet-600/20 border border-violet-500/45 hover:border-violet-400 text-violet-200 text-[11px] font-medium cursor-pointer disabled:opacity-50"
            >
              <LayoutGrid className="w-3 h-3" />
              <span>Showcase Manager</span>
            </button>
          )}
          {isShowcase && onDeleteShowcase && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void onDeleteShowcase(selectedEntry)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-rose-500/50 text-zinc-300 hover:text-rose-200 text-[11px] font-medium cursor-pointer disabled:opacity-50 transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              <span>{isPastEntry ? 'Remove' : 'Cancel'}</span>
            </button>
          )}
          {isImage && selectedEntry.civitaiPostId && onEditPost && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onEditPost(selectedEntry.civitaiPostId!)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600/20 border border-indigo-500/45 hover:border-indigo-400 text-indigo-200 text-[11px] font-medium cursor-pointer disabled:opacity-50"
            >
              <Pencil className="w-3 h-3" />
              <span>Edit Post</span>
            </button>
          )}
          {isImage && selectedEntry.civitaiPostId && onDeletePost && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => setConfirmDelete((prev) => !prev)}
              title="Delete this scheduled post from Civitai"
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer disabled:opacity-50 transition-colors ${
                confirmDelete
                  ? 'bg-rose-600/25 border-rose-500/60 text-rose-200'
                  : 'bg-zinc-900 border-zinc-800 hover:border-rose-500/50 text-zinc-300 hover:text-rose-200'
              }`}
            >
              <Trash2 className="w-3 h-3" />
              <span>Delete</span>
            </button>
          )}
          {!isImage && !isShowcase && selectedEntry.modelId && onEditModel && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onEditModel(selectedEntry.modelId!, selectedEntry.versionId ?? null)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600/20 border border-indigo-500/45 hover:border-indigo-400 text-indigo-200 text-[11px] font-medium cursor-pointer disabled:opacity-50"
            >
              <Pencil className="w-3 h-3" />
              <span>Edit Model</span>
            </button>
          )}
          {openUrl && (
            <a
              href={openUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-zinc-100 text-[11px]"
            >
              <span>{isPastEntry ? 'View on Civitai' : isImage ? 'Post Editor' : 'Open'}</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
          {wizardUrl && (
            <a
              href={wizardUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-zinc-100 text-[11px]"
            >
              <span>Wizard</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>

        {confirmDelete && isImage && onDeletePost && (
          <div className="rounded-lg border border-rose-500/35 bg-rose-950/30 p-2.5 space-y-2">
            <p className="text-[11px] text-rose-200 leading-snug">
              Permanently delete this post on Civitai? Your local photos stay in Couchy.
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  setConfirmDelete(false);
                  void onDeletePost(selectedEntry);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
              >
                {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                <span>Delete Post</span>
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => setConfirmDelete(false)}
                className="px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Reschedule calendar picker (active scheduled items only) */}
      {isPastEntry ? (
        <div className="pt-2.5 border-t border-zinc-800/80 text-[11px] text-zinc-400 leading-relaxed">
          {isShowcase ? 'Executed on Civitai via Couchy.' : 'Published on Civitai via Couchy.'}
        </div>
      ) : (
        <div className="pt-2.5 border-t border-zinc-800/80 space-y-2.5">
          <div className="text-[11px] font-medium text-zinc-300">Reschedule Date &amp; Time</div>
          <CivitaiScheduleCalendarPicker
            value={scheduleValue}
            onChange={(nextVal) => {
              setLocalError(null);
              setScheduleValue(nextVal);
            }}
            drafts={drafts}
            scheduledImages={scheduledImages}
            excludeKey={selectedEntry.key}
            disabled={isBusy || !canSubmitModel}
          />

          {displayError && (
            <div className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-md bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-200">
              <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
              <span>{displayError}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isBusy || !canSubmitModel}
              onClick={handleSaveSchedule}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
            >
              {isBusy && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>Save Schedule</span>
            </button>

            <button
              type="button"
              disabled={isBusy || !canSubmitModel}
              onClick={() => void onPublishNow(selectedEntry)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600/90 hover:bg-emerald-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Send className="w-3 h-3" />
              <span>{isShowcase ? 'Run Now' : 'Publish Now'}</span>
            </button>
          </div>
        </div>
      )}
    </aside>
  );
};
