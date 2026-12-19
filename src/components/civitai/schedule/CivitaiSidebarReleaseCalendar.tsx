import React, { useEffect, useMemo, useState } from 'react';
import { CalendarClock, ChevronLeft, ChevronRight, Maximize2 } from 'lucide-react';
import type {
  CivitaiDraftModelItem,
  CivitaiScheduledImagePostItem,
} from '../../../shared/civitaiUploadTypes.ts';
import {
  buildMonthGrid,
  classifyScheduledDay,
  extractScheduledReleasesByDay,
  type ScheduledReleaseEntry,
} from './civitaiScheduleCalendarUtils.ts';
import {
  CivitaiScheduleDayTooltip,
  CivitaiScheduleLegend,
  ScheduledImageThumb,
  getScheduledDayStyles,
} from './CivitaiScheduleDayTooltip.tsx';

interface CivitaiSidebarReleaseCalendarProps {
  drafts: CivitaiDraftModelItem[];
  scheduledImages?: CivitaiScheduledImagePostItem[];
  isLoading?: boolean;
  onOpenFullCalendar?: () => void;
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
 * Highlights dates with scheduled models (amber), scheduled images (blue), or both (green),
 * previews them with thumbnails on desktop hover, and reveals an inline summary on tap/click.
 */
export const CivitaiSidebarReleaseCalendar: React.FC<CivitaiSidebarReleaseCalendarProps> = ({
  drafts,
  scheduledImages = [],
  isLoading = false,
  onOpenFullCalendar,
}) => {
  const canHover = useSupportsHover();
  const today = useMemo(() => new Date(), []);
  const [viewYear, setViewYear] = useState(() => today.getFullYear());
  const [viewMonth, setViewMonth] = useState(() => today.getMonth());
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);
  const [hoveredDayKey, setHoveredDayKey] = useState<string | null>(null);

  const scheduledByDay = useMemo(
    () => extractScheduledReleasesByDay(drafts, null, scheduledImages),
    [drafts, scheduledImages]
  );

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
  const selectedCategory = classifyScheduledDay(selectedEntries);
  const selectedNotice = formatSelectedDayMessage(selectedEntries);
  const selectedImageThumbs = selectedEntries.filter((e) => e.kind === 'image' && e.thumbnailUrl);

  const summaryClasses =
    selectedCategory === 'both'
      ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
      : selectedCategory === 'image'
      ? 'bg-sky-500/10 border-sky-500/35 text-sky-200'
      : 'bg-amber-500/10 border-amber-500/30 text-amber-200';
  const summaryIconClass =
    selectedCategory === 'both'
      ? 'text-emerald-400'
      : selectedCategory === 'image'
      ? 'text-sky-400'
      : 'text-amber-400';

  return (
    <div className="p-4 space-y-2.5">
      {/* Header row matching Badges / Leaderboard sidebar sections */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 min-w-0">
          <span className="text-[11px] font-medium text-zinc-400 truncate">
            Release Calendar{' '}
            <span className="font-mono tabular-nums text-zinc-500">({totalScheduledCount})</span>
          </span>
          {onOpenFullCalendar && (
            <button
              type="button"
              onClick={onOpenFullCalendar}
              title="Open full Schedule calendar"
              aria-label="Open full Schedule calendar"
              className="p-1 rounded-md text-zinc-500 hover:text-indigo-300 hover:bg-zinc-800 cursor-pointer transition-colors shrink-0"
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          )}
        </div>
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
            const category = classifyScheduledDay(entries);
            const isSelected = selectedDayKey === cell.dayKey;
            const showDesktopTooltip = canHover && hasScheduled && hoveredDayKey === cell.dayKey;
            const { cellClass, dotClass } = getScheduledDayStyles(category, {
              isSelected,
              inCurrentMonth: cell.inCurrentMonth,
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
                  onClick={() =>
                    setSelectedDayKey((prev) => (prev === cell.dayKey ? null : cell.dayKey))
                  }
                  aria-label={
                    hasScheduled
                      ? `${cell.dayKey}, scheduled: ${entries.map((e) => e.label).join(', ')}`
                      : cell.dayKey
                  }
                  aria-pressed={isSelected}
                  className={`w-full min-h-[30px] rounded-md flex flex-col items-center justify-center gap-0.5 text-[11px] font-mono tabular-nums transition-colors ${cellClass} ${
                    cell.isToday && !isSelected ? 'ring-1 ring-zinc-600' : ''
                  }`}
                >
                  <span className="leading-none">{cell.dayNumber}</span>
                  <span className={`w-1 h-1 rounded-full ${dotClass}`} aria-hidden="true" />
                </button>

                {/* Desktop-only hover preview; omitted on touch/mobile */}
                {showDesktopTooltip && (
                  <CivitaiScheduleDayTooltip
                    entries={entries}
                    category={category}
                    cellIndex={index}
                    heading="Scheduled releases"
                  />
                )}
              </div>
            );
          })}
        </div>

        <CivitaiScheduleLegend />
      </div>

      {/* Inline summary on tap/click (primary read-out on mobile, persistent summary on desktop) */}
      {selectedNotice ? (
        <div
          role="status"
          className={`flex items-start gap-2 px-2.5 py-1.5 rounded-md border text-[11px] leading-snug ${summaryClasses}`}
        >
          <CalendarClock className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${summaryIconClass}`} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <span>{selectedNotice}</span>
            {selectedImageThumbs.length > 0 && (
              <div className="flex items-center gap-1.5">
                {selectedImageThumbs.slice(0, 4).map((entry) => (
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
      ) : viewedMonthScheduledCount === 0 && nextScheduledEntry ? (
        <button
          type="button"
          onClick={() => jumpToEntryMonth(nextScheduledEntry)}
          className={`text-[11px] cursor-pointer text-left transition-colors ${
            nextScheduledEntry.kind === 'image'
              ? 'text-sky-300 hover:text-sky-200'
              : 'text-amber-300 hover:text-amber-200'
          }`}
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
