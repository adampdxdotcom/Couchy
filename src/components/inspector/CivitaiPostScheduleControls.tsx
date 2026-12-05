import React, { useEffect, useState } from 'react';
import { CalendarClock, FileEdit, Loader2, Send } from 'lucide-react';
import type { CivitaiPostPublishMode } from '../../shared/apiTypes.ts';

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
  const minLocal = formatDefaultLocalSchedule(10);

  return (
    <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-zinc-300">Publish Action</span>
        <div className="inline-flex bg-zinc-900 p-0.5 rounded-lg border border-zinc-800 gap-0.5">
          {(
            [
              { id: 'draft', label: 'Save Draft', icon: FileEdit },
              { id: 'publish', label: 'Publish Now', icon: Send },
              { id: 'schedule', label: 'Schedule', icon: CalendarClock },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = publishMode === id;
            const activeClass =
              id === 'publish'
                ? 'bg-emerald-600 text-white'
                : id === 'schedule'
                ? 'bg-violet-600 text-white'
                : 'bg-zinc-800 text-zinc-100';
            return (
              <button
                key={id}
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
            );
          })}
        </div>
      </div>

      {publishMode === 'schedule' && (
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-0.5">
          <label
            htmlFor="civitai-post-schedule-at"
            className="text-[11px] text-zinc-400 whitespace-nowrap"
          >
            Publish at (local time):
          </label>
          <input
            id="civitai-post-schedule-at"
            type="datetime-local"
            value={scheduledAtLocal}
            min={minLocal}
            disabled={disabled}
            onChange={(e) => onChangeScheduledAtLocal(e.target.value)}
            className="flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-zinc-100 text-[11px] font-mono tabular-nums focus:outline-none focus:border-violet-500 disabled:opacity-60"
          />
        </div>
      )}

      <p className="text-[11px] text-zinc-500 leading-relaxed">
        {publishMode === 'draft' &&
          'Saves a private draft on Civitai so you can inspect mature ratings, tags, or crop before going live.'}
        {publishMode === 'publish' &&
          'Uploads the image, waits briefly for Civitai scanning, then publishes publicly using Civitai’s auto-detected rating. If scanning delays or flags an image, it stays safely saved as a draft.'}
        {publishMode === 'schedule' &&
          'Uploads the image, waits briefly for Civitai scanning, then schedules publication at the chosen future time (at least 10 minutes ahead).'}
      </p>
    </div>
  );
};

interface CivitaiExistingPostPublishBarProps {
  status: 'draft' | 'scheduled';
  scheduledAt?: string | null;
  isBusy: boolean;
  errorMsg?: string | null;
  onPublishNow: () => Promise<void> | void;
  onSchedule: (scheduledAtIso: string) => Promise<void> | void;
}

/**
 * Compact inline Publish Now / Schedule (or Reschedule) control bar for existing Civitai Draft
 * or Scheduled posts — reused in the Inspector panel and the Share modal's publish-failure fallback.
 */
export const CivitaiExistingPostPublishBar: React.FC<CivitaiExistingPostPublishBarProps> = ({
  status,
  scheduledAt,
  isBusy,
  errorMsg,
  onPublishNow,
  onSchedule,
}) => {
  const [showSchedulePicker, setShowSchedulePicker] = useState(false);
  const [localInput, setLocalInput] = useState(() => isoToLocalScheduleInput(scheduledAt));
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setLocalInput(isoToLocalScheduleInput(scheduledAt));
    setLocalError(null);
  }, [scheduledAt]);

  const handleApplySchedule = () => {
    const validated = validateLocalScheduleInput(localInput);
    if (!validated.ok) {
      setLocalError(validated.error);
      return;
    }
    setLocalError(null);
    void onSchedule(validated.iso);
  };

  const displayError = localError || errorMsg;

  return (
    <div className="space-y-2 pt-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={isBusy}
          onClick={() => {
            setLocalError(null);
            void onPublishNow();
          }}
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
      </div>

      {showSchedulePicker && (
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="datetime-local"
            value={localInput}
            min={formatDefaultLocalSchedule(10)}
            disabled={isBusy}
            onChange={(e) => {
              setLocalError(null);
              setLocalInput(e.target.value);
            }}
            className="flex-1 min-w-[175px] px-2 py-1 rounded-md bg-zinc-900 border border-zinc-700 text-zinc-100 text-[11px] font-mono tabular-nums focus:outline-none focus:border-violet-500 disabled:opacity-50"
          />
          <button
            type="button"
            disabled={isBusy}
            onClick={handleApplySchedule}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap transition-colors"
          >
            {isBusy && <Loader2 className="w-3 h-3 animate-spin" />}
            <span>{status === 'scheduled' ? 'Save Time' : 'Confirm Schedule'}</span>
          </button>
        </div>
      )}

      {displayError && <p className="text-[11px] text-amber-300 leading-snug">{displayError}</p>}
    </div>
  );
};
