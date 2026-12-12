import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Box,
  CalendarClock,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Pencil,
  Send,
  X,
} from 'lucide-react';
import type {
  CivitaiDraftModelItem,
  CivitaiScheduledImagePostItem,
} from '../../shared/civitaiUploadTypes.ts';
import type { ScheduledReleaseEntry } from './civitaiScheduleCalendarUtils.ts';
import { CivitaiScheduleCalendarPicker } from './CivitaiScheduleCalendarPicker.tsx';
import {
  formatDateTimeLabel,
  getDefaultScheduleLocalValue,
  localDateTimeToIso,
  toDateTimeLocalValue,
} from './civitaiUploadHelpers.ts';
import { useCivitaiRedDomain } from './civitaiDomainPref.ts';

interface CivitaiCalendarSidePanelProps {
  selectedEntry: ScheduledReleaseEntry | null;
  upcomingEntries: ScheduledReleaseEntry[];
  drafts: CivitaiDraftModelItem[];
  scheduledImages: CivitaiScheduledImagePostItem[];
  isBusy: boolean;
  actionError: string | null;
  onSelectEntry: (entry: ScheduledReleaseEntry) => void;
  onCloseSelection: () => void;
  onReschedule: (entry: ScheduledReleaseEntry, nextIso: string) => Promise<void>;
  onPublishNow: (entry: ScheduledReleaseEntry) => Promise<void>;
  onEditModel?: (modelId: number, versionId?: number | null) => void;
}

const IMAGE_MIN_LEAD_MS = 10 * 60 * 1000;

/**
 * Side panel rendered beside the full Civitai Schedule calendar.
 * Shows an upcoming release queue when idle, and switches to an inline Reschedule,
 * Publish Now, and Edit/Open panel when any scheduled model or image post is clicked.
 */
export const CivitaiCalendarSidePanel: React.FC<CivitaiCalendarSidePanelProps> = ({
  selectedEntry,
  upcomingEntries,
  drafts,
  scheduledImages,
  isBusy,
  actionError,
  onSelectEntry,
  onCloseSelection,
  onReschedule,
  onPublishNow,
  onEditModel,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();
  const [scheduleValue, setScheduleValue] = useState<string>(getDefaultScheduleLocalValue);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setLocalError(null);
    if (!selectedEntry) return;
    const parsed = new Date(selectedEntry.iso);
    if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > Date.now()) {
      setScheduleValue(toDateTimeLocalValue(parsed));
    } else {
      setScheduleValue(getDefaultScheduleLocalValue());
    }
  }, [selectedEntry?.key, selectedEntry?.iso]);

  if (!selectedEntry) {
    return (
      <aside className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 space-y-3">
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
            <CalendarClock className="w-3.5 h-3.5 text-indigo-400" />
            <span>Schedule Inspector</span>
          </div>
          <p className="text-[11px] text-zinc-400 leading-relaxed">
            Click any scheduled model or image on the calendar to reschedule or publish it, or drag
            a row onto another date to move it while keeping the same time.
          </p>
        </div>

        <div className="pt-2 border-t border-zinc-800/80 space-y-2">
          <div className="text-[11px] font-medium text-zinc-400">
            Next Upcoming ({upcomingEntries.length})
          </div>
          {upcomingEntries.length === 0 ? (
            <p className="text-[11px] text-zinc-500">No upcoming items scheduled.</p>
          ) : (
            <div className="space-y-1.5 max-h-[420px] overflow-y-auto pr-0.5">
              {upcomingEntries.slice(0, 10).map((entry) => {
                const isImage = entry.kind === 'image';
                return (
                  <button
                    key={entry.key}
                    type="button"
                    onClick={() => onSelectEntry(entry)}
                    className="w-full flex items-center gap-2.5 p-2 rounded-lg bg-zinc-900/75 hover:bg-zinc-900 border border-zinc-800/80 hover:border-zinc-700 text-left cursor-pointer transition-colors"
                  >
                    {isImage && entry.thumbnailUrl ? (
                      <img
                        src={entry.thumbnailUrl}
                        alt=""
                        className="w-8 h-8 rounded object-cover border border-sky-500/40 bg-zinc-950 shrink-0"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded bg-amber-500/10 border border-amber-500/35 flex items-center justify-center shrink-0">
                        <Box className="w-3.5 h-3.5 text-amber-300" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-medium text-zinc-100 truncate">
                        {entry.label}
                      </div>
                      <div
                        className={`text-[10px] font-mono tabular-nums ${
                          isImage ? 'text-sky-300/90' : 'text-amber-300/90'
                        }`}
                      >
                        {formatDateTimeLabel(entry.iso) ?? entry.timeLabel}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </aside>
    );
  }

  const isImage = selectedEntry.kind === 'image';
  const canSubmitModel = isImage || selectedEntry.hasFiles !== false;
  const openUrl = isImage
    ? selectedEntry.draftUrl
      ? resolveUrl(selectedEntry.draftUrl)
      : selectedEntry.civitaiPostId
      ? resolveUrl(`https://civitai.com/posts/${selectedEntry.civitaiPostId}/edit`)
      : null
    : selectedEntry.url
    ? resolveUrl(selectedEntry.url)
    : null;
  const wizardUrl = !isImage && selectedEntry.wizardUrl ? resolveUrl(selectedEntry.wizardUrl) : null;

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
                <ImageIcon className="w-3 h-3 text-sky-400" />
                <span className="text-sky-300">
                  Scheduled Image{selectedEntry.imageCount && selectedEntry.imageCount > 1 ? ` Stack (${selectedEntry.imageCount})` : ' Post'}
                </span>
              </>
            ) : (
              <>
                <Box className="w-3 h-3 text-amber-400" />
                <span className="text-amber-300">
                  Scheduled {selectedEntry.targetType === 'version' ? 'Version' : selectedEntry.modelType || 'Model'}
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

        <button
          type="button"
          onClick={onCloseSelection}
          aria-label="Close item panel"
          className="p-1 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-zinc-900 cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Image preview or model metadata summary */}
      {isImage && selectedEntry.thumbnailUrl ? (
        <div className="space-y-1.5">
          <div className="relative rounded-lg overflow-hidden border border-sky-500/35 bg-zinc-900 flex items-center justify-center max-h-44">
            <img
              src={selectedEntry.thumbnailUrl}
              alt={selectedEntry.label}
              className="w-full max-h-44 object-contain"
            />
            {selectedEntry.imageCount && selectedEntry.imageCount > 1 && (
              <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-zinc-950/85 border border-sky-500/40 text-[10px] font-mono text-sky-200">
                {selectedEntry.imageCount} images
              </span>
            )}
          </div>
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
      ) : (
        <div className="text-[11px] text-zinc-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
          {selectedEntry.modelId && (
            <span className="font-mono text-zinc-500">Model #{selectedEntry.modelId}</span>
          )}
          {selectedEntry.baseModel && <span>Base: {selectedEntry.baseModel}</span>}
        </div>
      )}

      {/* Quick external / edit links */}
      <div className="flex flex-wrap items-center gap-1.5">
        {!isImage && selectedEntry.modelId && onEditModel && (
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
            <span>{isImage ? 'Post Editor' : 'Open'}</span>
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

      {/* Reschedule calendar picker */}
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
            <span>Publish Now</span>
          </button>
        </div>
      </div>
    </aside>
  );
};
