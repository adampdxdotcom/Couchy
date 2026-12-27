import { db } from '../../../db.ts';

/**
 * Shared parsing, rounding, HTML-stripping, and `app_settings` helpers
 * for Civitai backend services.
 */

/**
 * Parses SQLite UTC timestamps (`YYYY-MM-DD HH:MM:SS`) or ISO strings into epoch milliseconds.
 * Returns `0` for empty or unparseable inputs.
 */
export function parseUtcMs(raw: string | null | undefined): number {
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
 * Safely parses a JSON-encoded array column, returning `[]` on empty or malformed data.
 */
export function safeParseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

/** Rounds a numeric value to one decimal place. */
export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Strips HTML tags to compact single-spaced plain text for analytics and LLM summaries. */
export function stripHtml(raw: string): string {
  return raw
    .replace(/<\/?(?:p|div|br|li|blockquote|h[1-6])[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Reads a persisted key from `app_settings`. */
export function getCivitaiAppSetting(key: string): string | null {
  const row = db.prepare(`SELECT value FROM app_settings WHERE key = ?`).get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

/** Upserts a persisted key/value pair into `app_settings`. */
export function setCivitaiAppSetting(key: string, value: string): void {
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(key, value);
}
