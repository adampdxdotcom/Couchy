/**
 * Timezone-aware date/time formatting utilities so Civitai Insights prompts and DB lookup tools
 * interpret relative phrases like "today", "this morning", and "last week" accurately.
 */

const DAY_MS = 86_400_000;

/**
 * Validates an IANA timezone string, falling back to the server's local timezone or UTC.
 */
export function resolveSafeTimeZone(raw?: string | null): string {
  const candidate = typeof raw === 'string' ? raw.trim() : '';
  if (candidate && candidate.length <= 64) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date());
      return candidate;
    } catch {
      // Fall through to system default
    }
  }
  try {
    const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (sysTz) return sysTz;
  } catch {
    // Ignore
  }
  return 'UTC';
}

/**
 * Parses SQLite UTC timestamps (`YYYY-MM-DD HH:MM:SS`) or ISO strings into epoch milliseconds.
 */
export function parseUtcTimestampMs(raw: string | null | undefined): number {
  if (!raw || !String(raw).trim()) return 0;
  const s = String(raw).trim();
  const normalized = s.includes('T')
    ? s.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(s)
      ? s
      : `${s}Z`
    : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Formats a timestamp as `YYYY-MM-DD` in the given IANA timezone.
 */
export function formatLocalDateYmd(raw: string | number | null | undefined, timeZone: string): string | null {
  const ms = typeof raw === 'number' ? raw : parseUtcTimestampMs(raw);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(ms));
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  return year && month && day ? `${year}-${month}-${day}` : null;
}

/**
 * Builds a concise current date/time anchor line for Local LLM system prompts.
 */
export function buildTimeContextAnchor(nowIso: string, rawTimeZone?: string | null): {
  timeZone: string;
  localDateYmd: string;
  yesterdayDateYmd: string;
  anchorLine: string;
} {
  const timeZone = resolveSafeTimeZone(rawTimeZone);
  const nowMs = parseUtcTimestampMs(nowIso) || Date.now();
  const nowDate = new Date(nowMs);

  const localDateYmd = formatLocalDateYmd(nowMs, timeZone) || nowDate.toISOString().slice(0, 10);
  const yesterdayDateYmd =
    formatLocalDateYmd(nowMs - DAY_MS, timeZone) || new Date(nowMs - DAY_MS).toISOString().slice(0, 10);

  const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long' }).format(nowDate);
  const localTime = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(nowDate);

  const anchorLine =
    `Current local date/time: ${weekday}, ${localDateYmd} ${localTime} (${timeZone}; UTC: ${nowDate.toISOString()}). ` +
    `Today's local date is ${localDateYmd} (yesterday was ${yesterdayDateYmd}).`;

  return { timeZone, localDateYmd, yesterdayDateYmd, anchorLine };
}
