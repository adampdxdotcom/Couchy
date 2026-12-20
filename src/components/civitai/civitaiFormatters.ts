/**
 * Shared number and short-date formatters for Civitai workspace components.
 */

/**
 * Formats large counts concisely (e.g., 1250 -> "1.3K", 2_400_000 -> "2.4M"),
 * preserving negative signs and returning "—" for null or non-finite values.
 */
export function formatCompactNumber(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toLocaleString();
}

/**
 * Formats an ISO date string into a compact localized date (e.g., "Dec 19" or "Dec 19, 2026").
 */
export function formatShortDate(
  iso: string | null | undefined,
  options?: { includeYear?: boolean; fallback?: string }
): string {
  const fallback = options?.fallback ?? '';
  if (!iso) return fallback;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return fallback;
  return new Date(ms).toLocaleDateString(
    undefined,
    options?.includeYear
      ? { month: 'short', day: 'numeric', year: 'numeric' }
      : { month: 'short', day: 'numeric' }
  );
}
