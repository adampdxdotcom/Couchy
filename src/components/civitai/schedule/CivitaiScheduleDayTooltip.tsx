import React, { useEffect, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import type {
  ScheduledDayCategory,
  ScheduledReleaseEntry,
} from './civitaiScheduleCalendarUtils.ts';

interface ScheduledImageThumbProps {
  src?: string | null;
  alt?: string;
  className?: string;
  imgClassName?: string;
  iconClassName?: string;
  badgeText?: string | null;
  badgeClassName?: string;
}

/**
 * Renders a scheduled image thumbnail with a clean icon fallback if the image cannot load.
 */
export const ScheduledImageThumb: React.FC<ScheduledImageThumbProps> = ({
  src,
  alt = '',
  className = 'w-8 h-8 rounded border border-sky-500/40 bg-zinc-950',
  imgClassName = 'w-full h-full object-cover',
  iconClassName = 'w-3.5 h-3.5 text-sky-400/80',
  badgeText = null,
  badgeClassName = 'text-sky-200',
}) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  return (
    <span className={`relative inline-flex items-center justify-center overflow-hidden shrink-0 ${className}`}>
      {src && !failed ? (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          onError={() => setFailed(true)}
          className={imgClassName}
        />
      ) : (
        <ImageIcon className={iconClassName} aria-hidden="true" />
      )}
      {badgeText && (
        <span className={`absolute bottom-0 right-0 px-1 py-0.5 bg-zinc-950/90 text-[8px] font-mono leading-tight ${badgeClassName}`}>
          {badgeText}
        </span>
      )}
    </span>
  );
};

/**
 * Returns shared border, background, and indicator dot styling for a calendar day cell:
 * - model-only: amber
 * - image-only: sky blue
 * - both model & image: emerald green
 */
export function getScheduledDayStyles(
  category: ScheduledDayCategory,
  opts: { isSelected: boolean; inCurrentMonth: boolean; isPast?: boolean }
): { cellClass: string; dotClass: string } {
  if (opts.isPast) {
    const pastDot =
      category === 'both'
        ? 'bg-emerald-500/40'
        : category === 'image'
        ? 'bg-sky-500/40'
        : category === 'showcase'
        ? 'bg-violet-500/40'
        : category === 'model'
        ? 'bg-amber-500/40'
        : 'bg-transparent';
    return {
      cellClass: 'text-zinc-700 border border-transparent cursor-not-allowed',
      dotClass: pastDot,
    };
  }

  const dotClass =
    category === 'both'
      ? 'bg-emerald-400'
      : category === 'image'
      ? 'bg-sky-400'
      : category === 'showcase'
      ? 'bg-violet-400'
      : category === 'model'
      ? 'bg-amber-400'
      : 'bg-transparent';

  if (opts.isSelected) {
    if (category === 'both') {
      return {
        cellClass:
          'bg-emerald-500/25 border border-emerald-400/80 text-emerald-100 font-semibold ring-1 ring-white/40 cursor-pointer',
        dotClass,
      };
    }
    if (category === 'image') {
      return {
        cellClass:
          'bg-sky-500/25 border border-sky-400/80 text-sky-100 font-semibold ring-1 ring-white/40 cursor-pointer',
        dotClass,
      };
    }
    if (category === 'showcase') {
      return {
        cellClass:
          'bg-violet-500/25 border border-violet-400/80 text-violet-100 font-semibold ring-1 ring-white/40 cursor-pointer',
        dotClass,
      };
    }
    return {
      cellClass:
        'bg-amber-500/25 border border-amber-400/80 text-amber-100 font-semibold ring-1 ring-white/40 cursor-pointer',
      dotClass,
    };
  }

  if (category === 'both') {
    return {
      cellClass:
        'bg-emerald-500/10 border border-emerald-500/50 text-emerald-200 hover:bg-emerald-500/20 cursor-pointer',
      dotClass,
    };
  }
  if (category === 'image') {
    return {
      cellClass:
        'bg-sky-500/10 border border-sky-500/50 text-sky-200 hover:bg-sky-500/20 cursor-pointer',
      dotClass,
    };
  }
  if (category === 'showcase') {
    return {
      cellClass:
        'bg-violet-500/10 border border-violet-500/50 text-violet-200 hover:bg-violet-500/20 cursor-pointer',
      dotClass,
    };
  }
  if (category === 'model') {
    return {
      cellClass:
        'bg-amber-500/10 border border-amber-500/40 text-amber-200 hover:bg-amber-500/20 cursor-pointer',
      dotClass,
    };
  }

  return {
    cellClass: opts.inCurrentMonth
      ? 'text-zinc-200 hover:bg-zinc-800/80 border border-transparent cursor-pointer'
      : 'text-zinc-500 hover:bg-zinc-900 border border-transparent cursor-pointer',
    dotClass,
  };
}

interface CivitaiScheduleDayTooltipProps {
  entries: ScheduledReleaseEntry[];
  category: ScheduledDayCategory;
  cellIndex: number;
  heading?: string;
}

/**
 * Desktop hover tooltip listing scheduled models and image posts (with cover thumbnails)
 * anchored cleanly inside calendar/modal bounds.
 */
export const CivitaiScheduleDayTooltip: React.FC<CivitaiScheduleDayTooltipProps> = ({
  entries,
  category,
  cellIndex,
  heading = 'Scheduled on this day',
}) => {
  const colIndex = cellIndex % 7;
  const rowIndex = Math.floor(cellIndex / 7);

  const horizontalClass =
    colIndex <= 1
      ? 'left-0'
      : colIndex >= 5
      ? 'right-0'
      : 'left-1/2 -translate-x-1/2';

  // Flip below on top row so tooltips don't clip at the top of modals or scroll containers
  const verticalClass = rowIndex === 0 ? 'top-full mt-1.5' : 'bottom-full mb-1.5';

  const headingColor =
    category === 'both'
      ? 'text-emerald-300'
      : category === 'image'
      ? 'text-sky-300'
      : category === 'showcase'
      ? 'text-violet-300'
      : 'text-amber-300';

  return (
    <div
      role="tooltip"
      className={`pointer-events-none absolute z-40 ${verticalClass} ${horizontalClass} w-56 rounded-lg border border-zinc-700 bg-zinc-900/98 px-2.5 py-2 shadow-xl text-left space-y-1.5`}
    >
      <div className={`text-[10px] font-medium ${headingColor}`}>{heading}</div>
      <div className="space-y-1.5">
        {entries.slice(0, 4).map((entry) =>
          entry.kind === 'image' ? (
            <div key={entry.key} className="flex items-center gap-2 min-w-0">
              <ScheduledImageThumb
                src={entry.thumbnailUrl}
                className="w-9 h-9 rounded-md border border-sky-500/40 bg-zinc-950"
                iconClassName="w-4 h-4 text-sky-400/80"
                badgeText={entry.imageCount && entry.imageCount > 1 ? `+${entry.imageCount - 1}` : null}
              />
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium text-zinc-100 truncate">{entry.label}</div>
                <div className="text-[10px] font-mono text-sky-300/90 tabular-nums">
                  Image{entry.imageCount && entry.imageCount > 1 ? `s (${entry.imageCount})` : ''} ·{' '}
                  {entry.timeLabel}
                </div>
              </div>
            </div>
          ) : (
            <div key={entry.key} className="flex items-start gap-1.5 text-[11px] text-zinc-200 leading-snug">
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 mt-1.5 ${
                  entry.kind === 'showcase' ? 'bg-violet-400' : 'bg-amber-400'
                }`}
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <span className="font-medium break-words">{entry.label}</span>
                <span className="text-zinc-500"> · </span>
                <span className="font-mono text-[10px] text-zinc-400 tabular-nums">
                  {entry.timeLabel}
                </span>
              </div>
            </div>
          )
        )}
      </div>
      {entries.length > 4 && (
        <div className="text-[10px] text-zinc-400">+{entries.length - 4} more scheduled</div>
      )}
    </div>
  );
};

/** Compact 1-line color legend shared by the schedule picker and sidebar release calendar. */
export const CivitaiScheduleLegend: React.FC<{ showPast?: boolean }> = ({ showPast = false }) => (
  <div className="flex flex-wrap items-center justify-center gap-3 pt-1 text-[10px] text-zinc-400 select-none">
    <span className="inline-flex items-center gap-1">
      <span className="w-2 h-2 rounded-full bg-amber-400" aria-hidden="true" />
      <span>Model</span>
    </span>
    <span className="inline-flex items-center gap-1">
      <span className="w-2 h-2 rounded-full bg-sky-400" aria-hidden="true" />
      <span>Image</span>
    </span>
    <span className="inline-flex items-center gap-1">
      <span className="w-2 h-2 rounded-full bg-violet-400" aria-hidden="true" />
      <span>Showcase</span>
    </span>
    <span className="inline-flex items-center gap-1">
      <span className="w-2 h-2 rounded-full bg-emerald-400" aria-hidden="true" />
      <span>Mixed</span>
    </span>
    {showPast && (
      <span className="inline-flex items-center gap-1 text-zinc-500">
        <span className="w-2 h-2 rounded-full bg-zinc-500/60" aria-hidden="true" />
        <span>Muted = Past / Published</span>
      </span>
    )}
  </div>
);
