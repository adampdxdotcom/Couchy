import React from 'react';
import {
  getCivitaiNsfwRatingLabel,
  normalizeCivitaiNsfwLevel,
  type CivitaiNsfwLevel,
} from '../../shared/civitaiNsfwRating.ts';

interface CivitaiNsfwRatingBadgeProps {
  nsfwLevel?: number | null;
  ingestion?: string | null;
  blockedFor?: string | null;
  /** Compact overlay styling for photo cards vs. inline pill styling for inspector cards. */
  variant?: 'overlay' | 'inline';
  className?: string;
}

const LEVEL_STYLES_INLINE: Record<CivitaiNsfwLevel, string> = {
  1: 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300',
  2: 'bg-sky-500/15 border-sky-500/40 text-sky-300',
  4: 'bg-amber-500/15 border-amber-500/45 text-amber-300',
  8: 'bg-orange-500/20 border-orange-500/50 text-orange-300',
  16: 'bg-rose-600/25 border-rose-500/60 text-rose-200',
};

const LEVEL_STYLES_OVERLAY: Record<CivitaiNsfwLevel, string> = {
  1: 'bg-emerald-950/90 border-emerald-500/55 text-emerald-200',
  2: 'bg-sky-950/90 border-sky-500/55 text-sky-200',
  4: 'bg-amber-950/90 border-amber-500/60 text-amber-200',
  8: 'bg-orange-950/90 border-orange-500/65 text-orange-200',
  16: 'bg-rose-950/95 border-rose-500/70 text-rose-200',
};

/**
 * Compact badge displaying Civitai's assigned maturity rating on the PG – XXX scale
 * (plus Blocked / Scanning states when an image has not completed scanning).
 */
export const CivitaiNsfwRatingBadge: React.FC<CivitaiNsfwRatingBadgeProps> = ({
  nsfwLevel,
  ingestion,
  blockedFor,
  variant = 'inline',
  className = '',
}) => {
  const ing = String(ingestion || '').toLowerCase();
  const isBlocked = ing === 'blocked' || ing === 'error' || Boolean(blockedFor);
  const isScanning = ing === 'pending' || ing === 'rescan';

  const normalized = normalizeCivitaiNsfwLevel(nsfwLevel);
  const label = getCivitaiNsfwRatingLabel(normalized);

  const sizeClass =
    variant === 'overlay'
      ? 'px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold tracking-wide border shadow-sm'
      : 'px-1.5 py-0.5 rounded-md text-[10px] font-mono font-semibold tracking-wide border shrink-0';

  if (isBlocked) {
    return (
      <span
        title={blockedFor ? `Blocked by Civitai (${blockedFor})` : 'Blocked by Civitai scanner'}
        className={`inline-flex items-center ${sizeClass} ${
          variant === 'overlay'
            ? 'bg-rose-950/95 border-rose-500/75 text-rose-200'
            : 'bg-rose-600/20 border-rose-500/55 text-rose-200'
        } ${className}`}
      >
        Blocked
      </span>
    );
  }

  if (label && normalized) {
    const palette =
      variant === 'overlay' ? LEVEL_STYLES_OVERLAY[normalized] : LEVEL_STYLES_INLINE[normalized];
    return (
      <span
        title={`Civitai rating: ${label}`}
        className={`inline-flex items-center ${sizeClass} ${palette} ${className}`}
      >
        {label}
      </span>
    );
  }

  if (isScanning) {
    return (
      <span
        title="Civitai is still scanning this image for a rating"
        className={`inline-flex items-center ${sizeClass} bg-zinc-950/90 border-zinc-700 text-zinc-400 ${className}`}
      >
        Scanning
      </span>
    );
  }

  return null;
};
