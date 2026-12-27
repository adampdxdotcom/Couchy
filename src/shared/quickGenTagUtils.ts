/**
 * Shared parsing, normalization, and prompt-stripping helpers for Quick Gen `#hashtag` tags.
 */

export const MAX_BATCH_TAGS = 12;
export const MAX_TAG_NAME_LENGTH = 48;

export interface HashtagTriggerMatch {
  /** Index of the leading `#` character in the prompt string. */
  start: number;
  /** Cursor index at the end of the matched `#word` token. */
  end: number;
  /** Word fragment after `#` (empty string immediately after typing `#`). */
  query: string;
}

export interface QuickGenLibraryTag {
  id: number;
  name: string;
  color: string;
  imageCount: number;
}

/**
 * Returns true when a `#token` looks like a numeric reference (`#1`, `#42`) or
 * a 6-character hex color code (`#ff00aa`, `#ffffff`) rather than a library tag.
 */
export function isIgnoredHashtagToken(rawWord: string): boolean {
  const word = rawWord.trim();
  if (!word) return false;
  if (/^\d+$/.test(word)) return true;
  // Ignore 6-char hex color codes containing at least one digit or repeated hex char (e.g. #ff00aa, #ffffff)
  // while still permitting 6-letter English words like #facade or #decade.
  if (/^[0-9a-fA-F]{6}$/.test(word) && (/\d/.test(word) || /^([0-9a-fA-F])\1{5}$/.test(word))) {
    return true;
  }
  return false;
}

/**
 * Normalizes a single tag name by trimming, stripping leading `#`, collapsing internal spaces,
 * and enforcing max length. Preserves caller casing when `preserveCase` is true.
 */
export function normalizeTagName(raw: string, preserveCase = true): string {
  const cleaned = raw
    .trim()
    .replace(/^#+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TAG_NAME_LENGTH);
  if (!cleaned || isIgnoredHashtagToken(cleaned)) return '';
  return preserveCase ? cleaned : cleaned.toLowerCase();
}

/**
 * Validates and deduplicates an array of batch tag names (case-insensitive) up to `MAX_BATCH_TAGS`.
 */
export function normalizeBatchTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const normalized = normalizeTagName(item, true);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
    if (result.length >= MAX_BATCH_TAGS) break;
  }
  return result;
}

/**
 * Detects an active `#word` trigger directly before `cursor` (start-of-string or after whitespace).
 * Tracks only the first word directly attached to `#` (`[a-zA-Z0-9_-]`) and ignores numeric/hex tokens.
 */
export function extractHashtagTriggerAtCursor(
  text: string,
  cursor: number
): HashtagTriggerMatch | null {
  const safeCursor = Math.max(0, Math.min(cursor, text.length));
  // Only trigger at the end of a token (followed by end-of-string or whitespace)
  const afterCursor = text.slice(safeCursor);
  if (afterCursor.length > 0 && !/^\s/.test(afterCursor)) {
    return null;
  }

  const beforeCursor = text.slice(0, safeCursor);
  const match = beforeCursor.match(/(?:^|\s)#([a-zA-Z0-9_-]*)$/);
  if (!match) return null;

  const query = match[1] ?? '';
  if (query.length > MAX_TAG_NAME_LENGTH) return null;
  if (query && isIgnoredHashtagToken(query)) return null;

  const start = safeCursor - query.length - 1;
  return { start, end: safeCursor, query };
}

/**
 * Removes the matched `#token` range from `prompt` while keeping surrounding spacing natural
 * and returning the ideal cursor index for continued typing.
 */
export function stripHashtagTriggerFromPrompt(
  prompt: string,
  range: { start: number; end: number }
): { nextPrompt: string; nextCursor: number } {
  const before = prompt.slice(0, range.start);
  const after = prompt.slice(range.end);

  if (!before) {
    const trimmedAfter = after.replace(/^[ \t]+/, '');
    return { nextPrompt: trimmedAfter, nextCursor: 0 };
  }

  if (!after) {
    // Keep a single trailing space when text precedes the stripped token so typing can continue smoothly
    const collapsedBefore = before.replace(/[ \t]+$/, ' ');
    return { nextPrompt: collapsedBefore, nextCursor: collapsedBefore.length };
  }

  const beforeEndsWithSpace = /[ \t]$/.test(before);
  const afterStartsWithSpace = /^[ \t]/.test(after);

  if (beforeEndsWithSpace && afterStartsWithSpace) {
    const cleanAfter = after.replace(/^[ \t]+/, '');
    return { nextPrompt: `${before}${cleanAfter}`, nextCursor: before.length };
  }

  return { nextPrompt: `${before}${after}`, nextCursor: before.length };
}
