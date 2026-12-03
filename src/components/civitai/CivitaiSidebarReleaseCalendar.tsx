import React, { useEffect, useMemo, useState } from 'react';
import { CalendarClock, ChevronLeft, ChevronRight } from 'lucide-react';
import type { CivitaiDraftModelItem } from '../../shared/civitaiUploadTypes.ts';
import {
  buildMonthGrid,
  extractScheduledReleasesByDay,
  type ScheduledReleaseEntry,
} from './civitaiScheduleCalendarUtils.ts';

interface CivitaiSidebarReleaseCalendarProps {
  drafts: CivitaiDraftModelItem[];
  isLoading?: boolean;
}

const WEEKDAY_LABELS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

/** Detects desktop pointer hover support so touch/mobile devices skip hover tooltips cleanly. */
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

/** Formats a calm inline summary for the selected sidebar calendar day. */
function formatSelectedDayMessage(entries: ScheduledReleaseEntry[]): string | null {
  if (entries.length === 0) return null;
  if (entries.length === 1) {
    return `${entries[0].label} is scheduled on that day (${entries[0].timeLabel}).`;
  }
  if (entries.length === 2) {
    return `${entries[0].label} and ${entries[1].label} are scheduled on that day.`;
  }
  const extraCount = entries.length - 2;
  return `${entries[0].label}, ${entries[1].label} and ${extraCount} more are scheduled on that day.`;
}

/**
 * Always-visible mini release calendar rendered at the bottom of the Civitai profile sidebar.
 * Highlights dates with scheduled releases, previews them on desktop hover, and reveals
 * an inline summary on tap/click (no hover popovers on mobile).
 */
export const CivitaiSidebarReleaseCalendar: React.FC<CivitaiSidebarReleaseCalendarProps> = ({
  drafts,
  isLoading = false,
}) => {
  const canHover = useSupportsHover();
  const today = useMemo(() => new Date(), []);
  const [viewYear, setViewYear] = useState(() => today.getFullYear());
  const [viewMonth, setViewMonth] = useState(() => today.getMonth());
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);
  const [hoveredDayKey, setHoveredDayKey] = useState<string | null>(null);

  const scheduledByDay = useMemo(() => extractScheduledReleasesByDay(drafts), [drafts]);

  const { totalScheduledCount, viewedMonthScheduledCount, nextScheduledEntry } = useMemo(() => {
    let total = 0;
    let inViewedMonth = 0;
    const allEntries: ScheduledReleaseEntry[] = [];
    const monthPrefix = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-`;

    for (const [dayKey, entries] of scheduledByDay.entries()) {
      total += entries.length;
      if (dayKey.startsWith(monthPrefix)) {
        inViewedMonth += entries.length;
      }
      allEntries.push(...entries);
    }

    allEntries.sort((a, b) => new Date(a.iso).getTime() - new Date(b.iso).getTime());
    const nowMs = Date.now();
    const upcoming =
      allEntries.find((e) => new Date(e.iso).getTime() >= nowMs) ?? allEntries[0] ?? null;

    return {
      totalScheduledCount: total,
      viewedMonthScheduledCount: inViewedMonth,
      nextScheduledEntry: upcoming,
    };
  }, [scheduledByDay, viewYear, viewMonth]);

  const cells = useMemo(() => buildMonthGrid(viewYear, viewMonth), [viewYear, viewMonth]);

  const monthHeading = useMemo(
    () =>
      new Date(viewYear, viewMonth, 1).toLocaleDateString(undefined, {
        month: 'short',
        year: 'numeric',
      }),
    [viewYear, viewMonth]
  );

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
    setHoveredDayKey(null);
  };

  const jumpToEntryMonth = (entry: ScheduledReleaseEntry) => {
    const d = new Date(entry.iso);
    if (Number.isNaN(d.getTime())) return;
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth());
    setSelectedDayKey(entry.dayKey);
    setHoveredDayKey(null);
  };

  const selectedEntries = selectedDayKey ? scheduledByDay.get(selectedDayKey) ?? [] : [];
  const selectedNotice = formatSelectedDayMessage(selectedEntries);

  return (
    <div className="p-4 space-y-2.5">
      {/* Header row matching Badges / Leaderboard sidebar sections */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-zinc-400">
          Release Calendar{' '}
          <span className="font-mono tabular-nums text-zinc-500">({totalScheduledCount})</span>
        </span>
        <div className="inline-flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => shiftMonth(-1)}
            aria-label="Previous month"
            className="p-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer transition-colors"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <span className="text-[11px] font-medium text-zinc-200 tabular-nums min-w-[66px] text-center select-none">
            {monthHeading}
          </span>
          <button
            type="button"
            onClick={() => shiftMonth(1)}
            aria-label="Next month"
            className="p-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer transition-colors"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Compact 7-column month grid */}
      <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-2 space-y-1">
        <div className="grid grid-cols-7 gap-0.5 text-center">
          {WEEKDAY_LABELS.map((day) => (
            <div key={day} className="text-[10px] font-medium text-zinc-500 py-0.5 select-none">
              {day}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-0.5">
          {cells.map((cell, index) => {
            const entries = scheduledByDay.get(cell.dayKey) ?? [];
            const hasScheduled = entries.length > 0;
            const isSelected = selectedDayKey === cell.dayKey;
            const showDesktopTooltip = canHover && hasScheduled && hoveredDayKey === cell.dayKey;

            // Keep hover tooltip anchored inside the narrow sidebar boundaries
            const colIndex = index % 7;
            const tooltipPositionClass =
              colIndex <= 1
                ? 'left-0'
                : colIndex >= 5
                ? 'right-0'
                : 'left-1/2 -translate-x-1/2';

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
                  onClick={() =>
                    setSelectedDayKey((prev) => (prev === cell.dayKey ? null : cell.dayKey))
                  }
                  aria-label={
                    hasScheduled
                      ? `${cell.dayKey}, scheduled: ${entries.map((e) => e.label).join(', ')}`
                      : cell.dayKey
                  }
                  aria-pressed={isSelected}
                  className={`w-full min-h-[30px] rounded-md flex flex-col items-center justify-center gap-0.5 text-[11px] font-mono tabular-nums transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-amber-500/20 border border-amber-500/70 text-amber-100 font-semibold'
                      : hasScheduled
                      ? 'bg-amber-500/10 border border-amber-500/25 text-amber-200 hover:bg-amber-500/20'
                      : cell.inCurrentMonth
                      ? 'text-zinc-300 hover:bg-zinc-800/70 border border-transparent'
                      : 'text-zinc-600 hover:bg-zinc-900 border border-transparent'
                  } ${cell.isToday && !isSelected ? 'ring-1 ring-zinc-600' : ''}`}
                >
                  <span className="leading-none">{cell.dayNumber}</span>
                  <span
                    className={`w-1 h-1 rounded-full ${
                      hasScheduled ? 'bg-amber-400' : 'bg-transparent'
                    }`}
                    aria-hidden="true"
                  />
                </button>

                {/* Desktop-only hover preview; omitted on touch/mobile */}
                {showDesktopTooltip && (
                  <div
                    role="tooltip"
                    className={`pointer-events-none absolute z-30 bottom-full ${tooltipPositionClass} mb-1.5 w-44 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-2 shadow-lg text-left space-y-1`}
                  >
                    <div className="text-[10px] font-medium text-amber-300">
                      Scheduled releases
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
      </div>

      {/* Inline summary on tap/click (primary read-out on mobile, persistent summary on desktop) */}
      {selectedNotice ? (
        <div
          role="status"
          className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-md bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 leading-snug"
        >
          <CalendarClock className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
          <span>{selectedNotice}</span>
        </div>
      ) : viewedMonthScheduledCount === 0 && nextScheduledEntry ? (
        <button
          type="button"
          onClick={() => jumpToEntryMonth(nextScheduledEntry)}
          className="text-[11px] text-amber-300 hover:text-amber-200 cursor-pointer text-left transition-colors"
        >
          Next scheduled:{' '}
          {new Date(nextScheduledEntry.iso).toLocaleDateString(undefined, {
            month: 'short',
            day: 'numeric',
          })}{' '}
          ({nextScheduledEntry.label})
        </button>
      ) : !isLoading && totalScheduledCount === 0 ? (
        <p className="text-[11px] text-zinc-500">No upcoming releases scheduled.</p>
      ) : null}
    </div>
  );
};
