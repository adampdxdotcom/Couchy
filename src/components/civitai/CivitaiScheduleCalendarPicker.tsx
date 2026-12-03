import React, { useEffect, useMemo, useState } from 'react';
import { CalendarClock, ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import type { CivitaiDraftModelItem } from '../../shared/civitaiUploadTypes.ts';
import {
  buildMonthGrid,
  extractScheduledReleasesByDay,
  formatSameDayScheduleMessage,
  parseLocalDayKey,
  splitDateTimeLocal,
} from './civitaiScheduleCalendarUtils.ts';

interface CivitaiScheduleCalendarPickerProps {
  value: string;
  onChange: (nextValue: string) => void;
  drafts: CivitaiDraftModelItem[];
  /** Excludes the current item (e.g. `model-123` or `version-456`) when rescheduling. */
  excludeKey?: string | null;
  disabled?: boolean;
}

const WEEKDAY_LABELS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

/** Detects whether the primary input device supports true hover (skips hover popovers on touch/mobile). */
function useSupportsHover(): boolean {
  const [canHover, setCanHover] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(hover: hover) and (pointer: fine)');
    const sync = () => setCanHover(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  return canHover;
}

/**
 * Compact release-date calendar + time picker for scheduling Civitai uploads and drafts.
 * Marks days that already have scheduled releases, shows hover previews on desktop only,
 * and renders a non-blocking inline notice whenever the chosen day already has a release.
 */
export const CivitaiScheduleCalendarPicker: React.FC<CivitaiScheduleCalendarPickerProps> = ({
  value,
  onChange,
  drafts,
  excludeKey = null,
  disabled = false,
}) => {
  const canHover = useSupportsHover();
  const { datePart, timePart } = useMemo(() => splitDateTimeLocal(value), [value]);
  const selectedDate = useMemo(() => parseLocalDayKey(datePart) ?? new Date(), [datePart]);

  const [viewYear, setViewYear] = useState(() => selectedDate.getFullYear());
  const [viewMonth, setViewMonth] = useState(() => selectedDate.getMonth());
  const [hoveredDayKey, setHoveredDayKey] = useState<string | null>(null);

  // Jump the calendar month if the bound date changes externally (e.g. opening Reschedule)
  useEffect(() => {
    setViewYear(selectedDate.getFullYear());
    setViewMonth(selectedDate.getMonth());
  }, [selectedDate]);

  const scheduledByDay = useMemo(
    () => extractScheduledReleasesByDay(drafts, excludeKey),
    [drafts, excludeKey]
  );

  const cells = useMemo(() => buildMonthGrid(viewYear, viewMonth), [viewYear, viewMonth]);

  const monthHeading = useMemo(
    () =>
      new Date(viewYear, viewMonth, 1).toLocaleDateString(undefined, {
        month: 'long',
        year: 'numeric',
      }),
    [viewYear, viewMonth]
  );

  const selectedDayLabel = useMemo(
    () =>
      selectedDate.toLocaleDateString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      }),
    [selectedDate]
  );

  const sameDayEntries = scheduledByDay.get(datePart) ?? [];
  const sameDayNotice = formatSameDayScheduleMessage(sameDayEntries);

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
    setHoveredDayKey(null);
  };

  const handleSelectDay = (dayKey: string) => {
    if (disabled) return;
    onChange(`${dayKey}T${timePart}`);
  };

  const handleTimeChange = (nextTime: string) => {
    if (disabled || !nextTime) return;
    onChange(`${datePart}T${nextTime.slice(0, 5)}`);
  };

  return (
    <div className="w-full max-w-[300px] space-y-2">
      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 space-y-2.5">
        {/* Month navigation header */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={disabled}
            onClick={() => shiftMonth(-1)}
            aria-label="Previous month"
            className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 cursor-pointer disabled:opacity-40 transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-xs font-semibold text-zinc-100 tabular-nums select-none">
            {monthHeading}
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => shiftMonth(1)}
            aria-label="Next month"
            className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 cursor-pointer disabled:opacity-40 transition-colors"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        {/* Weekday column labels */}
        <div className="grid grid-cols-7 gap-1 text-center">
          {WEEKDAY_LABELS.map((day) => (
            <div key={day} className="text-[10px] font-medium text-zinc-500 py-0.5 select-none">
              {day}
            </div>
          ))}
        </div>

        {/* Calendar day cells */}
        <div className="grid grid-cols-7 gap-1">
          {cells.map((cell) => {
            const entries = scheduledByDay.get(cell.dayKey) ?? [];
            const hasScheduled = entries.length > 0;
            const isSelected = cell.dayKey === datePart;
            const showDesktopTooltip = canHover && hasScheduled && hoveredDayKey === cell.dayKey;

            return (
              <div
                key={cell.dayKey}
                className="relative"
                onMouseEnter={() => {
                  if (canHover && hasScheduled) setHoveredDayKey(cell.dayKey);
                }}
                onMouseLeave={() => {
                  if (hoveredDayKey === cell.dayKey) setHoveredDayKey(null);
                }}
              >
                <button
                  type="button"
                  disabled={disabled || cell.isPast}
                  onClick={() => handleSelectDay(cell.dayKey)}
                  aria-label={
                    hasScheduled
                      ? `${cell.dayKey}, scheduled: ${entries.map((e) => e.label).join(', ')}`
                      : cell.dayKey
                  }
                  aria-pressed={isSelected}
                  className={`w-full min-h-[34px] sm:min-h-[30px] rounded-md flex flex-col items-center justify-center gap-0.5 text-xs font-mono tabular-nums transition-colors ${
                    cell.isPast
                      ? 'text-zinc-700 cursor-not-allowed'
                      : isSelected
                      ? 'bg-amber-500/20 border border-amber-500/70 text-amber-100 font-semibold cursor-pointer'
                      : cell.inCurrentMonth
                      ? 'text-zinc-200 hover:bg-zinc-800/80 border border-transparent cursor-pointer'
                      : 'text-zinc-500 hover:bg-zinc-900 border border-transparent cursor-pointer'
                  } ${cell.isToday && !isSelected ? 'ring-1 ring-zinc-700' : ''}`}
                >
                  <span className="leading-none">{cell.dayNumber}</span>
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      hasScheduled ? 'bg-amber-400' : 'bg-transparent'
                    }`}
                    aria-hidden="true"
                  />
                </button>

                {/* Desktop-only hover preview (never rendered on touch/mobile devices) */}
                {showDesktopTooltip && (
                  <div
                    role="tooltip"
                    className="pointer-events-none absolute z-30 bottom-full left-1/2 -translate-x-1/2 mb-1.5 w-48 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-2 shadow-lg text-left space-y-1"
                  >
                    <div className="text-[10px] font-medium text-amber-300">
                      Scheduled on this day
                    </div>
                    {entries.slice(0, 4).map((entry) => (
                      <div key={entry.key} className="text-[11px] text-zinc-200 leading-snug">
                        <span className="font-medium break-words">{entry.label}</span>
                        <span className="text-zinc-500"> · </span>
                        <span className="font-mono text-[10px] text-zinc-400 tabular-nums">
                          {entry.timeLabel}
                        </span>
                      </div>
                    ))}
                    {entries.length > 4 && (
                      <div className="text-[10px] text-zinc-400">
                        +{entries.length - 4} more scheduled
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Selected date + time picker footer */}
        <div className="pt-2 border-t border-zinc-800/80 flex items-center justify-between gap-2">
          <div className="text-[11px] text-zinc-300 font-medium truncate">{selectedDayLabel}</div>
          <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 shrink-0">
            <Clock className="w-3.5 h-3.5 text-zinc-500" />
            <input
              type="time"
              disabled={disabled}
              value={timePart}
              onChange={(e) => handleTimeChange(e.target.value)}
              className="px-2 py-1 rounded-md bg-zinc-900 border border-zinc-700 focus:border-amber-500 focus:outline-none text-xs font-mono tabular-nums text-zinc-100 disabled:opacity-50"
            />
          </label>
        </div>
      </div>

      {/* Non-blocking inline notice (shown on both mobile and desktop) */}
      {sameDayNotice && (
        <div
          role="status"
          className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-md bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 leading-snug"
        >
          <CalendarClock className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
          <span>{sameDayNotice}</span>
        </div>
      )}
    </div>
  );
};
