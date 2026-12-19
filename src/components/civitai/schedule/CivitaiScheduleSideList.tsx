import React from 'react';
import { Box, CalendarClock } from 'lucide-react';
import type { ScheduledReleaseEntry } from './civitaiScheduleCalendarUtils.ts';
import { ScheduledImageThumb } from './CivitaiScheduleDayTooltip.tsx';

interface CivitaiScheduleSideListProps {
  selectedDayKey: string;
  selectedDayLabel: string;
  sameDayEntries: ScheduledReleaseEntry[];
  monthHeading: string;
  monthEntries: ScheduledReleaseEntry[];
  fallbackUpcomingEntries: ScheduledReleaseEntry[];
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * Companion right-hand schedule list shown beside the calendar picker when horizontal space
 * permits (e.g. the Share-to-Civitai modal), displaying same-day items and the month's queue.
 */
export const CivitaiScheduleSideList: React.FC<CivitaiScheduleSideListProps> = ({
  selectedDayKey,
  selectedDayLabel,
  sameDayEntries,
  monthHeading,
  monthEntries,
  fallbackUpcomingEntries,
}) => {
  const showMonthItems = monthEntries.length > 0;
  const listEntries = showMonthItems ? monthEntries : fallbackUpcomingEntries;
  const listHeading = showMonthItems
    ? `Scheduled in ${monthHeading}`
    : 'Upcoming Scheduled';

  const renderRow = (entry: ScheduledReleaseEntry, opts: { showDate: boolean; highlight: boolean }) => {
    const isImage = entry.kind === 'image';
    return (
      <div
        key={entry.key}
        className={`flex items-center gap-2.5 p-1.5 rounded-md border transition-colors ${
          opts.highlight
            ? isImage
              ? 'bg-sky-500/10 border-sky-500/40'
              : 'bg-amber-500/10 border-amber-500/40'
            : 'bg-zinc-900/65 border-zinc-800/80'
        }`}
      >
        {isImage ? (
          <ScheduledImageThumb
            src={entry.thumbnailUrl}
            alt={entry.label}
            className="w-8 h-8 rounded border border-sky-500/40 bg-zinc-950"
            iconClassName="w-3.5 h-3.5 text-sky-400/80"
            badgeText={entry.imageCount && entry.imageCount > 1 ? `+${entry.imageCount - 1}` : null}
          />
        ) : (
          <span className="w-8 h-8 rounded bg-amber-500/10 border border-amber-500/35 inline-flex items-center justify-center shrink-0">
            <Box className="w-3.5 h-3.5 text-amber-300" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-medium text-zinc-100 truncate">{entry.label}</div>
          <div
            className={`text-[10px] font-mono tabular-nums flex items-center gap-1 ${
              isImage ? 'text-sky-300/90' : 'text-amber-300/90'
            }`}
          >
            {opts.showDate && <span>{formatShortDate(entry.iso)} ·</span>}
            <span>{entry.timeLabel}</span>
            <span className="text-zinc-500">· {isImage ? 'Image' : 'Model'}</span>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 flex flex-col min-w-0 max-h-[348px] space-y-2.5">
      {/* Selected day summary */}
      <div className="space-y-1.5 shrink-0">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-medium text-zinc-200 truncate">
            <CalendarClock className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            <span className="truncate">{selectedDayLabel}</span>
          </span>
          <span className="font-mono text-[10px] tabular-nums text-zinc-500 shrink-0">
            {sameDayEntries.length} scheduled
          </span>
        </div>

        {sameDayEntries.length > 0 ? (
          <div className="space-y-1.5 max-h-[124px] overflow-y-auto pr-0.5">
            {sameDayEntries.map((entry) =>
              renderRow(entry, { showDate: false, highlight: true })
            )}
          </div>
        ) : (
          <p className="text-[11px] text-zinc-500 py-0.5">
            Nothing else scheduled on this day.
          </p>
        )}
      </div>

      {/* Month / upcoming overview */}
      <div className="pt-2 border-t border-zinc-800/80 flex-1 min-h-0 flex flex-col space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400 shrink-0">
          <span className="font-medium truncate">{listHeading}</span>
          <span className="font-mono text-[10px] tabular-nums text-zinc-500 shrink-0">
            ({listEntries.length})
          </span>
        </div>

        {listEntries.length === 0 ? (
          <p className="text-[11px] text-zinc-500">No models or images scheduled yet.</p>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-0.5">
            {listEntries.map((entry) =>
              renderRow(entry, {
                showDate: true,
                highlight: entry.dayKey === selectedDayKey,
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
};
