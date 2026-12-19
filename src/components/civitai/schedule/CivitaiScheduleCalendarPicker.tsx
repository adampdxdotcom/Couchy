import React, { useEffect, useMemo, useState } from 'react';
import { CalendarClock, ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import type {
  CivitaiDraftModelItem,
  CivitaiScheduledImagePostItem,
} from '../../../shared/civitaiUploadTypes.ts';
import {
  buildMonthGrid,
  classifyScheduledDay,
  extractScheduledReleasesByDay,
  formatSameDayScheduleMessage,
  parseLocalDayKey,
  splitDateTimeLocal,
  type ScheduledReleaseEntry,
} from './civitaiScheduleCalendarUtils.ts';
import {
  CivitaiScheduleDayTooltip,
  CivitaiScheduleLegend,
  ScheduledImageThumb,
  getScheduledDayStyles,
} from './CivitaiScheduleDayTooltip.tsx';
import { CivitaiScheduleSideList } from './CivitaiScheduleSideList.tsx';

interface CivitaiScheduleCalendarPickerProps {
  value: string;
  onChange: (nextValue: string) => void;
  drafts: CivitaiDraftModelItem[];
  scheduledImages?: CivitaiScheduledImagePostItem[];
  /** Excludes the current item (e.g. `model-123`, `version-456`, or `post-789`) when rescheduling. */
  excludeKey?: string | null;
  /** Renders scheduled items in a companion right-hand panel beside the calendar. */
  showScheduleListBeside?: boolean;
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
 * Compact release-date calendar + time picker for scheduling Civitai models and image posts.
 * Marks days with scheduled models (amber), scheduled images (blue), or both (green),
 * shows desktop hover previews with thumbnails, and displays a non-blocking same-day summary.
 */
export const CivitaiScheduleCalendarPicker: React.FC<CivitaiScheduleCalendarPickerProps> = ({
  value,
  onChange,
  drafts,
  scheduledImages = [],
  excludeKey = null,
  showScheduleListBeside = false,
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
    () => extractScheduledReleasesByDay(drafts, excludeKey, scheduledImages),
    [drafts, excludeKey, scheduledImages]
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
  const sameDayCategory = classifyScheduledDay(sameDayEntries);
  const sameDayNotice = formatSameDayScheduleMessage(sameDayEntries);
  const sameDayImageThumbs = sameDayEntries.filter((e) => e.kind === 'image' && e.thumbnailUrl);

  const { monthEntries, fallbackUpcomingEntries } = useMemo(() => {
    if (!showScheduleListBeside) {
      return { monthEntries: [] as ScheduledReleaseEntry[], fallbackUpcomingEntries: [] as ScheduledReleaseEntry[] };
    }
    const monthPrefix = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-`;
    const inMonth: ScheduledReleaseEntry[] = [];
    const all: ScheduledReleaseEntry[] = [];
    for (const [dayKey, entries] of scheduledByDay.entries()) {
      if (dayKey.startsWith(monthPrefix)) inMonth.push(...entries);
      all.push(...entries);
    }
    const byTime = (a: ScheduledReleaseEntry, b: ScheduledReleaseEntry) =>
      new Date(a.iso).getTime() - new Date(b.iso).getTime();
    inMonth.sort(byTime);
    all.sort(byTime);
    const nowMs = Date.now();
    const upcoming = all.filter((e) => new Date(e.iso).getTime() >= nowMs);
    return {
      monthEntries: inMonth,
      fallbackUpcomingEntries: upcoming.length > 0 ? upcoming : all,
    };
  }, [showScheduleListBeside, scheduledByDay, viewYear, viewMonth]);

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

  const noticeClasses =
    sameDayCategory === 'both'
      ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
      : sameDayCategory === 'image'
      ? 'bg-sky-500/10 border-sky-500/35 text-sky-200'
      : 'bg-amber-500/10 border-amber-500/30 text-amber-200';
  const noticeIconClass =
    sameDayCategory === 'both'
      ? 'text-emerald-400'
      : sameDayCategory === 'image'
      ? 'text-sky-400'
      : 'text-amber-400';

  return (
    <div
      className={
        showScheduleListBeside
          ? 'w-full grid grid-cols-1 sm:grid-cols-[296px_minmax(0,1fr)] gap-3 items-stretch'
          : 'w-full max-w-[300px] space-y-2'
      }
    >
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
          {cells.map((cell, index) => {
            const entries = scheduledByDay.get(cell.dayKey) ?? [];
            const hasScheduled = entries.length > 0;
            const category = classifyScheduledDay(entries);
            const isSelected = cell.dayKey === datePart;
            const showDesktopTooltip = canHover && hasScheduled && hoveredDayKey === cell.dayKey;
            const { cellClass, dotClass } = getScheduledDayStyles(category, {
              isSelected,
              inCurrentMonth: cell.inCurrentMonth,
              isPast: cell.isPast,
            });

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
                  className={`w-full min-h-[34px] sm:min-h-[30px] rounded-md flex flex-col items-center justify-center gap-0.5 text-xs font-mono tabular-nums transition-colors ${cellClass} ${
                    cell.isToday && !isSelected ? 'ring-1 ring-zinc-600' : ''
                  }`}
                >
                  <span className="leading-none">{cell.dayNumber}</span>
                  <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} aria-hidden="true" />
                </button>

                {/* Desktop-only hover preview (never rendered on touch/mobile devices) */}
                {showDesktopTooltip && (
                  <CivitaiScheduleDayTooltip
                    entries={entries}
                    category={category}
                    cellIndex={index}
                  />
                )}
              </div>
            );
          })}
        </div>

        <CivitaiScheduleLegend />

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

      {showScheduleListBeside ? (
        <CivitaiScheduleSideList
          selectedDayKey={datePart}
          selectedDayLabel={selectedDayLabel}
          sameDayEntries={sameDayEntries}
          monthHeading={monthHeading}
          monthEntries={monthEntries}
          fallbackUpcomingEntries={fallbackUpcomingEntries}
        />
      ) : (
        /* Non-blocking inline notice (shown on both mobile and desktop) */
        sameDayNotice && (
          <div
            role="status"
            className={`flex items-start gap-2 px-2.5 py-1.5 rounded-md border text-[11px] leading-snug ${noticeClasses}`}
          >
            <CalendarClock className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${noticeIconClass}`} />
            <div className="min-w-0 flex-1 space-y-1.5">
              <span>{sameDayNotice}</span>
              {sameDayImageThumbs.length > 0 && (
                <div className="flex items-center gap-1.5">
                  {sameDayImageThumbs.slice(0, 4).map((entry) => (
                    <span key={entry.key} title={`${entry.label} · ${entry.timeLabel}`}>
                      <ScheduledImageThumb
                        src={entry.thumbnailUrl}
                        alt={entry.label}
                        className="w-7 h-7 rounded border border-sky-500/40 bg-zinc-950"
                        iconClassName="w-3.5 h-3.5 text-sky-400/80"
                      />
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )
      )}
    </div>
  );
};
