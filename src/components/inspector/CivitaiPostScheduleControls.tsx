import React, { useEffect, useState } from 'react';
import { CalendarClock, CalendarDays, FileEdit, Loader2, Pencil, Send, Trash2 } from 'lucide-react';
import type { CivitaiPostPublishMode } from '../../shared/apiTypes.ts';
import { CivitaiScheduleCalendarPicker } from '../civitai/schedule/CivitaiScheduleCalendarPicker.tsx';
import {
  invalidateCivitaiScheduleCache,
  useCivitaiScheduleData,
} from '../civitai/schedule/useCivitaiScheduleData.ts';

const MIN_SCHEDULE_LEAD_MS = 10 * 60 * 1000;

/** Formats a Date as local `YYYY-MM-DDTHH:mm` for `<input type="datetime-local">`. */
export function dateToLocalScheduleInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

/** Returns a default local datetime string N minutes in the future (rounded to 5-min increments). */
export function formatDefaultLocalSchedule(offsetMinutes = 60): string {
  const target = new Date(Date.now() + offsetMinutes * 60_000);
  target.setSeconds(0, 0);
  const mins = target.getMinutes();
  const rounded = Math.ceil(mins / 5) * 5;
  target.setMinutes(rounded);
  return dateToLocalScheduleInput(target);
}

/** Converts an ISO timestamp to local `datetime-local` input format, falling back to +60m. */
export function isoToLocalScheduleInput(iso?: string | null): string {
  if (!iso) return formatDefaultLocalSchedule(60);
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return formatDefaultLocalSchedule(60);
  return dateToLocalScheduleInput(new Date(ms));
}

/** Formats an ISO timestamp into a concise local date/time label. */
export function formatScheduledLabel(iso?: string | null): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Validates a local `datetime-local` input string and returns a UTC ISO string (>= 10 min ahead). */
export function validateLocalScheduleInput(
  localValue: string
): { ok: true; iso: string } | { ok: false; error: string } {
  const trimmed = localValue.trim();
  if (!trimmed) {
    return { ok: false, error: 'Choose a future date and time to schedule this post.' };
  }
  const parsed = new Date(trimmed);
  const ms = parsed.getTime();
  if (!Number.isFinite(ms)) {
    return { ok: false, error: 'Scheduled date/time is not valid.' };
  }
  if (ms < Date.now() + MIN_SCHEDULE_LEAD_MS - 30_000) {
    return { ok: false, error: 'Scheduled time must be at least 10 minutes in the future.' };
  }
  return { ok: true, iso: parsed.toISOString() };
}

interface CivitaiPublishModeSelectorProps {
  publishMode: CivitaiPostPublishMode;
  scheduledAtLocal: string;
  disabled: boolean;
  onChangePublishMode: (mode: CivitaiPostPublishMode) => void;
  onChangeScheduledAtLocal: (value: string) => void;
}

/**
 * 3-way Publish Mode selector (Save Draft [default] / Publish Now / Schedule)
 * with local date/time picker when scheduling.
 */
export const CivitaiPublishModeSelector: React.FC<CivitaiPublishModeSelectorProps> = ({
  publishMode,
  scheduledAtLocal,
  disabled,
  onChangePublishMode,
  onChangeScheduledAtLocal,
}) => {
  const { drafts, scheduledImages } = useCivitaiScheduleData(publishMode === 'schedule');

  return (
    <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-zinc-300">Publish Action</span>
        <div className="inline-flex bg-zinc-900 p-0.5 rounded-lg border border-zinc-800 gap-0.5">
          {(
            [
              {
                id: 'draft',
                label: 'Save Draft',
                icon: FileEdit,
                tooltip:
                  'Saves a private draft on Civitai so you can inspect mature ratings, tags, or crop before going live.',
                tooltipAlign: 'right-0 sm:left-1/2 sm:right-auto sm:-translate-x-1/2',
              },
              {
                id: 'publish',
                label: 'Publish Now',
                icon: Send,
                tooltip:
                  'Uploads the image, waits briefly for Civitai scanning, then publishes publicly using Civitai’s auto-detected rating. Stays safely saved as a draft if flagged or delayed.',
                tooltipAlign: 'right-0 sm:left-1/2 sm:right-auto sm:-translate-x-1/2',
              },
              {
                id: 'schedule',
                label: 'Schedule',
                icon: CalendarClock,
                tooltip:
                  'Uploads the image, waits briefly for Civitai scanning, then schedules publication at the chosen future time (at least 10 minutes ahead).',
                tooltipAlign: 'right-0',
              },
            ] as const
          ).map(({ id, label, icon: Icon, tooltip, tooltipAlign }) => {
            const active = publishMode === id;
            const activeClass =
              id === 'publish'
                ? 'bg-emerald-600 text-white'
                : id === 'schedule'
                ? 'bg-violet-600 text-white'
                : 'bg-zinc-800 text-zinc-100';
            return (
              <div key={id} className="relative group">
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onChangePublishMode(id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer disabled:opacity-50 ${
                    active ? activeClass : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Icon className="w-3 h-3 shrink-0" />
                  <span>{label}</span>
                </button>
                <div
                  role="tooltip"
                  className={`pointer-events-none opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 absolute z-40 bottom-full mb-2 ${tooltipAlign} w-60 rounded-lg border border-zinc-700 bg-zinc-900/98 px-2.5 py-2 text-[11px] leading-snug text-zinc-200 shadow-xl`}
                >
                  {tooltip}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {publishMode === 'schedule' && (
        <div className="pt-1">
          <CivitaiScheduleCalendarPicker
            value={scheduledAtLocal}
            onChange={onChangeScheduledAtLocal}
            drafts={drafts}
            scheduledImages={scheduledImages}
            showScheduleListBeside
            disabled={disabled}
          />
        </div>
      )}
    </div>
  );
};

interface CivitaiExistingPostPublishBarProps {
  status: 'draft' | 'scheduled';
  scheduledAt?: string | null;
  /** Excludes the current post from same-day calendar warnings while rescheduling. */
  excludePostId?: number | null;
  isBusy: boolean;
  errorMsg?: string | null;
  onPublishNow: () => Promise<void> | void;
  onSchedule: (scheduledAtIso: string) => Promise<void> | void;
  onOpenSchedule?: () => void;
  onEditPost?: () => void;
  onDeletePost?: () => Promise<void> | void;
}

/**
 * Compact inline Publish Now / Schedule (or Reschedule) / Edit Post / Delete control bar for existing Civitai
 * Draft or Scheduled posts — reused in the Inspector panel and the Share modal's publish-failure fallback.
 */
export const CivitaiExistingPostPublishBar: React.FC<CivitaiExistingPostPublishBarProps> = ({
  status,
  scheduledAt,
  excludePostId = null,
  isBusy,
  errorMsg,
  onPublishNow,
  onSchedule,
  onOpenSchedule,
  onEditPost,
  onDeletePost,
}) => {
  const [showSchedulePicker, setShowSchedulePicker] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [localInput, setLocalInput] = useState(() => isoToLocalScheduleInput(scheduledAt));
  const [localError, setLocalError] = useState<string | null>(null);
  const { drafts, scheduledImages } = useCivitaiScheduleData(showSchedulePicker);

  useEffect(() => {
    setLocalInput(isoToLocalScheduleInput(scheduledAt));
    setLocalError(null);
    setShowSchedulePicker(false);
    setConfirmDelete(false);
  }, [scheduledAt, excludePostId]);

  const handlePublishClick = async () => {
    setLocalError(null);
    await onPublishNow();
    invalidateCivitaiScheduleCache();
  };

  const handleApplySchedule = async () => {
    const validated = validateLocalScheduleInput(localInput);
    if (!validated.ok) {
      setLocalError(validated.error);
      return;
    }
    setLocalError(null);
    await onSchedule(validated.iso);
    invalidateCivitaiScheduleCache();
  };

  const displayError = localError || errorMsg;

  return (
    <div className="space-y-2 pt-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void handlePublishClick()}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-600/90 hover:bg-emerald-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap transition-colors"
        >
          {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
          <span>Publish Now</span>
        </button>

        <button
          type="button"
          disabled={isBusy}
          onClick={() => {
            setLocalError(null);
            setConfirmDelete(false);
            setShowSchedulePicker((prev) => !prev);
          }}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap transition-colors ${
            showSchedulePicker
              ? 'bg-violet-600/25 border-violet-500/60 text-violet-200'
              : 'bg-zinc-900 border-zinc-800 hover:border-violet-500/50 text-zinc-300 hover:text-violet-200'
          }`}
        >
          <CalendarClock className="w-3 h-3" />
          <span>{status === 'scheduled' ? 'Reschedule' : 'Schedule'}</span>
        </button>

        {onEditPost && (
          <button
            type="button"
            disabled={isBusy}
            onClick={onEditPost}
            title="Edit post photos, order, title, tags, and description"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-indigo-600/20 border border-indigo-500/45 hover:border-indigo-400 text-indigo-200 hover:text-white text-[11px] font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap transition-colors"
          >
            <Pencil className="w-3 h-3" />
            <span>Edit Post</span>
          </button>
        )}

        {status === 'scheduled' && onOpenSchedule && (
          <button
            type="button"
            disabled={isBusy}
            onClick={onOpenSchedule}
            title="View this post on the Civitai Release Schedule calendar"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-zinc-900 border border-zinc-800 hover:border-sky-500/50 text-zinc-300 hover:text-sky-200 text-[11px] font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap transition-colors"
          >
            <CalendarDays className="w-3 h-3" />
            <span>Release Schedule</span>
          </button>
        )}

        {onDeletePost && (
          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              setLocalError(null);
              setShowSchedulePicker(false);
              setConfirmDelete((prev) => !prev);
            }}
            title="Delete this post on Civitai"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap transition-colors ${
              confirmDelete
                ? 'bg-rose-600/25 border-rose-500/60 text-rose-200'
                : 'bg-zinc-900 border-zinc-800 hover:border-rose-500/50 text-zinc-300 hover:text-rose-200'
            }`}
          >
            <Trash2 className="w-3 h-3" />
            <span>Delete</span>
          </button>
        )}
      </div>

      {confirmDelete && onDeletePost && (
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
                void onDeletePost();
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

      {showSchedulePicker && (
        <div className="space-y-2 pt-1">
          <CivitaiScheduleCalendarPicker
            value={localInput}
            onChange={(nextVal) => {
              setLocalError(null);
              setLocalInput(nextVal);
            }}
            drafts={drafts}
            scheduledImages={scheduledImages}
            excludeKey={excludePostId ? `post-${excludePostId}` : null}
            disabled={isBusy}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleApplySchedule()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap transition-colors"
            >
              {isBusy && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>{status === 'scheduled' ? 'Save Time' : 'Confirm Schedule'}</span>
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                setLocalError(null);
                setShowSchedulePicker(false);
              }}
              className="px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {displayError && <p className="text-[11px] text-amber-300 leading-snug">{displayError}</p>}
    </div>
  );
};
