import React, { useState } from 'react';
import { GripVertical, Loader2 } from 'lucide-react';
import {
  classifyScheduledDay,
  type CalendarCell,
  type ScheduledReleaseEntry,
} from './civitaiScheduleCalendarUtils.ts';
import { ScheduledImageThumb } from './CivitaiScheduleDayTooltip.tsx';

const MAX_VISIBLE_ROWS = 3;

interface CivitaiCalendarDayCellProps {
  cell: CalendarCell;
  cellIndex: number;
  entries: ScheduledReleaseEntry[];
  selectedKey: string | null;
  isFocusedDay: boolean;
  busyKey: string | null;
  draggingKey: string | null;
  isDropTarget: boolean;
  onSelectDay: (dayKey: string) => void;
  onSelectEntry: (entry: ScheduledReleaseEntry) => void;
  onDragStartEntry: (entry: ScheduledReleaseEntry) => void;
  onDragEndEntry: () => void;
  onDragOverDay: (dayKey: string) => void;
  onDragLeaveDay: (dayKey: string) => void;
  onDropOnDay: (dayKey: string, droppedKey: string | null) => void;
}

/**
 * Single day cell in the full Civitai Schedule month grid.
 * Renders up to 3 compact clickable/draggable rows with times, highlights valid drop targets,
 * and reveals all items in an interactive hover/click overflow popover when more than 3 exist.
 */
export const CivitaiCalendarDayCell: React.FC<CivitaiCalendarDayCellProps> = ({
  cell,
  cellIndex,
  entries,
  selectedKey,
  isFocusedDay,
  busyKey,
  draggingKey,
  isDropTarget,
  onSelectDay,
  onSelectEntry,
  onDragStartEntry,
  onDragEndEntry,
  onDragOverDay,
  onDragLeaveDay,
  onDropOnDay,
}) => {
  const [overflowOpen, setOverflowOpen] = useState(false);

  const category = classifyScheduledDay(entries);
  const allPast = entries.length > 0 && entries.every((e) => Boolean(e.isPast));
  const visibleEntries = entries.slice(0, MAX_VISIBLE_ROWS);
  const overflowCount = Math.max(0, entries.length - MAX_VISIBLE_ROWS);
  const canDropHere = !cell.isPast;

  const colIndex = cellIndex % 7;
  const rowIndex = Math.floor(cellIndex / 7);
  const popoverHoriz =
    colIndex <= 1 ? 'left-0' : colIndex >= 5 ? 'right-0' : 'left-1/2 -translate-x-1/2';
  const popoverVert = rowIndex >= 3 ? 'bottom-full pb-1' : 'top-full pt-1';

  const focusedHighlightClass =
    isFocusedDay && !isDropTarget
      ? category === 'both'
        ? allPast
          ? 'ring-2 ring-emerald-400/45 border-emerald-400/50 bg-emerald-500/[0.06]'
          : 'ring-2 ring-emerald-400/85 border-emerald-400 bg-emerald-500/10'
        : category === 'image'
        ? allPast
          ? 'ring-2 ring-sky-400/45 border-sky-400/50 bg-sky-500/[0.06]'
          : 'ring-2 ring-sky-400/85 border-sky-400 bg-sky-500/10'
        : category === 'showcase'
        ? allPast
          ? 'ring-2 ring-violet-400/45 border-violet-400/50 bg-violet-500/[0.06]'
          : 'ring-2 ring-violet-400/85 border-violet-400 bg-violet-500/10'
        : category === 'model'
        ? allPast
          ? 'ring-2 ring-amber-400/45 border-amber-400/50 bg-amber-500/[0.06]'
          : 'ring-2 ring-amber-400/85 border-amber-400 bg-amber-500/10'
        : 'ring-2 ring-indigo-400/75 border-indigo-400/60'
      : '';

  const borderToneClass = isDropTarget
    ? 'border-indigo-400 bg-indigo-500/10 ring-1 ring-inset ring-indigo-400/70'
    : focusedHighlightClass
    ? focusedHighlightClass
    : category === 'both'
    ? allPast
      ? 'border-emerald-500/20 bg-zinc-950/60'
      : 'border-emerald-500/40 bg-zinc-950/90'
    : category === 'image'
    ? allPast
      ? 'border-sky-500/20 bg-zinc-950/60'
      : 'border-sky-500/35 bg-zinc-950/90'
    : category === 'showcase'
    ? allPast
      ? 'border-violet-500/20 bg-zinc-950/60'
      : 'border-violet-500/35 bg-zinc-950/90'
    : category === 'model'
    ? allPast
      ? 'border-amber-500/20 bg-zinc-950/60'
      : 'border-amber-500/35 bg-zinc-950/90'
    : cell.inCurrentMonth
    ? 'border-zinc-800/80 bg-zinc-950/55'
    : 'border-zinc-900 bg-zinc-950/25';

  const renderItemRow = (entry: ScheduledReleaseEntry, compact: boolean) => {
    const isSelected = selectedKey === entry.key;
    const isBusy = busyKey === entry.key;
    const isDragging = draggingKey === entry.key;
    const isImage = entry.kind === 'image';
    const isShowcase = entry.kind === 'showcase';
    const isPastEntry = Boolean(entry.isPast);

    const rowColorClass = isPastEntry
      ? isSelected
        ? isImage
          ? 'bg-sky-500/15 border-sky-400/55 text-sky-100/85 ring-1 ring-sky-400/35 saturate-50'
          : isShowcase
          ? 'bg-violet-500/15 border-violet-400/55 text-violet-100/85 ring-1 ring-violet-400/35 saturate-50'
          : 'bg-amber-500/15 border-amber-400/55 text-amber-100/85 ring-1 ring-amber-400/35 saturate-50'
        : isImage
        ? 'bg-sky-500/[0.06] border-sky-500/20 text-sky-200/55 hover:bg-sky-500/12 hover:border-sky-400/35 hover:text-sky-100/80 saturate-50'
        : isShowcase
        ? 'bg-violet-500/[0.06] border-violet-500/20 text-violet-200/55 hover:bg-violet-500/12 hover:border-violet-400/35 hover:text-violet-100/80 saturate-50'
        : 'bg-amber-500/[0.06] border-amber-500/20 text-amber-200/55 hover:bg-amber-500/12 hover:border-amber-400/35 hover:text-amber-100/80 saturate-50'
      : isSelected
      ? isImage
        ? 'bg-sky-500/25 border-sky-400 text-sky-50 ring-1 ring-sky-400/50'
        : isShowcase
        ? 'bg-violet-500/25 border-violet-400 text-violet-50 ring-1 ring-violet-400/50'
        : 'bg-amber-500/25 border-amber-400 text-amber-50 ring-1 ring-amber-400/50'
      : isImage
      ? 'bg-sky-500/10 border-sky-500/35 text-sky-100 hover:bg-sky-500/20 hover:border-sky-400/60'
      : isShowcase
      ? 'bg-violet-500/10 border-violet-500/35 text-violet-100 hover:bg-violet-500/20 hover:border-violet-400/60'
      : 'bg-amber-500/10 border-amber-500/35 text-amber-100 hover:bg-amber-500/20 hover:border-amber-400/60';

    return (
      <button
        key={entry.key}
        type="button"
        draggable={!isBusy && !isPastEntry}
        disabled={isBusy}
        onDragStart={(e) => {
          if (isPastEntry) return;
          e.dataTransfer.setData('text/plain', entry.key);
          e.dataTransfer.effectAllowed = 'move';
          onDragStartEntry(entry);
        }}
        onDragEnd={onDragEndEntry}
        onClick={(e) => {
          e.stopPropagation();
          onSelectEntry(entry);
          setOverflowOpen(false);
        }}
        title={
          isPastEntry
            ? `${entry.timeLabel} · ${entry.label} (${isShowcase ? 'Executed' : 'Published'} — click to view)`
            : `${entry.timeLabel} · ${entry.label} (click to edit or drag to another day)`
        }
        className={`group w-full flex items-center gap-1.5 rounded-md border text-left transition-colors cursor-pointer disabled:opacity-60 ${
          compact ? 'px-1.5 py-1' : 'px-2 py-1.5'
        } ${rowColorClass} ${isDragging ? 'opacity-40' : ''}`}
      >
        {isBusy ? (
          <Loader2 className="w-3 h-3 shrink-0 animate-spin" />
        ) : isImage ? (
          <ScheduledImageThumb
            src={entry.thumbnailUrl}
            className={`rounded border bg-zinc-950 ${
              isPastEntry ? 'border-sky-400/25 opacity-65 saturate-50' : 'border-sky-400/40'
            } ${compact ? 'w-4 h-4' : 'w-7 h-7'}`}
            iconClassName={
              compact
                ? `w-2.5 h-2.5 ${isPastEntry ? 'text-sky-400/45' : 'text-sky-400/80'}`
                : `w-3.5 h-3.5 ${isPastEntry ? 'text-sky-400/45' : 'text-sky-400/80'}`
            }
            badgeText={
              !compact && entry.imageCount && entry.imageCount > 1
                ? `+${entry.imageCount - 1}`
                : null
            }
          />
        ) : isShowcase ? (
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              isPastEntry ? 'bg-violet-400/45' : 'bg-violet-400'
            }`}
            aria-hidden="true"
          />
        ) : (
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              isPastEntry ? 'bg-amber-400/45' : 'bg-amber-400'
            }`}
            aria-hidden="true"
          />
        )}

        <div className="min-w-0 flex-1 leading-tight">
          <div className="flex items-center gap-1 min-w-0">
            <span className="font-mono text-[10px] tabular-nums opacity-80 shrink-0">
              {entry.timeLabel}
            </span>
            <span className="text-[11px] font-medium truncate">{entry.label}</span>
          </div>
          {!compact && isImage && entry.imageCount && entry.imageCount > 1 && (
            <div
              className={`text-[10px] font-mono tabular-nums ${
                isPastEntry ? 'text-sky-300/50' : 'text-sky-300/80'
              }`}
            >
              Stack · {entry.imageCount} images
            </div>
          )}
        </div>

        {!isPastEntry && (
          <GripVertical className="w-2.5 h-2.5 shrink-0 opacity-0 group-hover:opacity-60 transition-opacity" />
        )}
      </button>
    );
  };

  return (
    <div
      onClick={() => onSelectDay(cell.dayKey)}
      onDragOver={(e) => {
        if (!canDropHere || !draggingKey) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        onDragOverDay(cell.dayKey);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          onDragLeaveDay(cell.dayKey);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        const droppedKey = e.dataTransfer.getData('text/plain') || draggingKey;
        if (canDropHere) {
          onDropOnDay(cell.dayKey, droppedKey);
        }
      }}
      className={`relative min-h-[112px] rounded-lg border p-1.5 flex flex-col gap-1 transition-colors cursor-pointer hover:border-zinc-600/80 ${borderToneClass}`}
    >
      {/* Day number header */}
      <div className="flex items-center justify-between gap-1 px-0.5">
        <span
          className={`inline-flex items-center justify-center min-w-[22px] h-[22px] px-1 rounded-md text-[11px] font-mono tabular-nums select-none ${
            cell.isToday
              ? 'bg-indigo-600 text-white font-semibold'
              : cell.isPast
              ? 'text-zinc-600'
              : cell.inCurrentMonth
              ? 'text-zinc-200 font-medium'
              : 'text-zinc-500'
          }`}
        >
          {cell.dayNumber}
        </span>

        {entries.length > 0 && (
          <span className="text-[10px] font-mono tabular-nums text-zinc-500">
            {entries.length}
          </span>
        )}
      </div>

      {/* Scheduled item rows */}
      <div className="flex-1 space-y-1 min-w-0">
        {visibleEntries.map((entry) => renderItemRow(entry, true))}

        {isDropTarget && (
          <div className="px-1.5 py-1 rounded border border-dashed border-indigo-400/70 bg-indigo-500/15 text-[10px] text-indigo-200 text-center">
            Drop to reschedule
          </div>
        )}
      </div>

      {/* Interactive hover + click overflow popover when >3 items exist */}
      {overflowCount > 0 && (
        <div
          className="relative"
          onMouseEnter={() => setOverflowOpen(true)}
          onMouseLeave={() => setOverflowOpen(false)}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOverflowOpen((prev) => !prev);
            }}
            className="w-full px-1.5 py-0.5 rounded text-[10px] font-medium text-zinc-300 hover:text-white bg-zinc-900/90 hover:bg-zinc-800 border border-zinc-800 cursor-pointer text-left transition-colors"
          >
            +{overflowCount} more…
          </button>

          {overflowOpen && (
            <div
              onClick={(e) => e.stopPropagation()}
              className={`absolute z-40 ${popoverVert} ${popoverHoriz} w-64`}
            >
              <div className="rounded-lg border border-zinc-700 bg-zinc-900/98 p-2 shadow-2xl space-y-1.5">
                <div className="flex items-center justify-between text-[10px] text-zinc-400 px-0.5">
                  <span className="font-medium text-zinc-200">
                    {cell.date.toLocaleDateString(undefined, {
                      weekday: 'short',
                      month: 'short',
                      day: 'numeric',
                    })}
                  </span>
                  <span className="font-mono tabular-nums">
                    {entries.length} {allPast ? 'published' : 'scheduled'}
                  </span>
                </div>
                <div className="space-y-1 max-h-60 overflow-y-auto pr-0.5">
                  {entries.map((entry) => renderItemRow(entry, false))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
