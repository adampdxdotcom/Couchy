/**
 * Canonical Civitai content rating helpers on the PG – XXX scale.
 * Civitai encodes browsing levels as bitmask powers of two:
 *   1 = PG, 2 = PG-13, 4 = R, 8 = X, 16 = XXX.
 */

export type CivitaiNsfwLevel = 1 | 2 | 4 | 8 | 16;
export type CivitaiNsfwRatingLabel = 'PG' | 'PG-13' | 'R' | 'X' | 'XXX';

const LABEL_BY_LEVEL: Record<CivitaiNsfwLevel, CivitaiNsfwRatingLabel> = {
  1: 'PG',
  2: 'PG-13',
  4: 'R',
  8: 'X',
  16: 'XXX',
};

const STRING_TO_LEVEL: Record<string, CivitaiNsfwLevel> = {
  pg: 1,
  none: 1,
  sfw: 1,
  pg13: 2,
  'pg-13': 2,
  'pg_13': 2,
  soft: 2,
  r: 4,
  mature: 4,
  x: 8,
  xxx: 16,
};

/**
 * Normalizes a Civitai `nsfwLevel` (bitmask integer or REST string like `"PG13"`/`"Mature"`)
 * into its highest single rating tier on the PG (1) through XXX (16) scale.
 */
export function normalizeCivitaiNsfwLevel(raw: unknown): CivitaiNsfwLevel | null {
  if (raw === null || raw === undefined || raw === '') return null;

  if (typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw.trim()))) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    if (n & 16) return 16;
    if (n & 8) return 8;
    if (n & 4) return 4;
    if (n & 2) return 2;
    if (n & 1) return 1;
    // Handle unexpected values > 16 (e.g. 32 = Blocked/custom) without fabricating PG
    return null;
  }

  if (typeof raw === 'string') {
    const key = raw.trim().toLowerCase();
    return STRING_TO_LEVEL[key] ?? null;
  }

  return null;
}

/** Returns the display label (`PG`, `PG-13`, `R`, `X`, `XXX`) for a Civitai rating value. */
export function getCivitaiNsfwRatingLabel(raw: unknown): CivitaiNsfwRatingLabel | null {
  const level = normalizeCivitaiNsfwLevel(raw);
  return level ? LABEL_BY_LEVEL[level] : null;
}

/** Returns the highest maturity tier among a list of Civitai rating values. */
export function maxCivitaiNsfwLevel(levels: Array<unknown>): CivitaiNsfwLevel | null {
  let highest: CivitaiNsfwLevel | null = null;
  for (const raw of levels) {
    const norm = normalizeCivitaiNsfwLevel(raw);
    if (norm !== null && (highest === null || norm > highest)) {
      highest = norm;
    }
  }
  return highest;
}
