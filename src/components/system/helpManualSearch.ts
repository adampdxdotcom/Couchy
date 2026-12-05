import type { HelpDocSectionSummary } from '../../shared/types.ts';

export interface IndexedHelpSection extends HelpDocSectionSummary {
  /** Normalized plain-text body under this heading (excluding code fence markers). */
  bodyText: string;
}

export interface HelpSearchHit {
  section: IndexedHelpSection;
  matchSource: 'title' | 'chapter' | 'body';
  snippet: string | null;
  score: number;
}

export interface HighlightSegment {
  text: string;
  highlight: boolean;
}

/** Matches heading slugification used by helpDocsService and SystemHelpSection. */
export function slugifyManualHeading(raw: string): string {
  return raw
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/&[a-z0-9#]+;/gi, ' ')
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/ /g, '-');
}

/** Strips lightweight Markdown formatting while preserving underscores inside env vars and filenames. */
function markdownToSearchableText(raw: string): string {
  return raw
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(^|\s)_+([^_\s][^_]*?)_+(\s|$)/g, '$1$2$3')
    .replace(/[`*~>#|]/g, ' ')
    .replace(/&rarr;/gi, '→')
    .replace(/&times;/gi, '×')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Indexes stitched User Manual Markdown by h2/h3 heading ID so client-side search
 * can inspect both headings and section body copy without extra network requests.
 */
export function parseManualSectionsWithBody(
  markdown: string,
  sections: HelpDocSectionSummary[]
): IndexedHelpSection[] {
  const bodyById = new Map<string, string[]>();
  const slugCounts = new Map<string, number>();
  let currentId: string | null = null;
  let inFence = false;

  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }

    const headingMatch = !inFence ? line.match(/^(#{1,4})\s+(.+)$/) : null;
    if (headingMatch) {
      const level = headingMatch[1].length;
      const baseSlug = slugifyManualHeading(headingMatch[2].trim());
      const seen = slugCounts.get(baseSlug) || 0;
      slugCounts.set(baseSlug, seen + 1);
      const id = seen === 0 ? baseSlug : `${baseSlug}-${seen}`;

      if (level === 2 || level === 3) {
        currentId = id;
        if (!bodyById.has(id)) bodyById.set(id, []);
        continue;
      }
    }

    if (currentId) {
      bodyById.get(currentId)?.push(line);
    }
  }

  return sections.map((sec) => ({
    ...sec,
    bodyText: markdownToSearchableText((bodyById.get(sec.id) || []).join('\n')),
  }));
}

/** Extracts a single readable ~125-char snippet centered around the first matching token. */
function buildBodySnippet(bodyText: string, tokens: string[], phrase: string): string | null {
  if (!bodyText) return null;
  const lower = bodyText.toLowerCase();

  let matchIdx = phrase.length >= 2 ? lower.indexOf(phrase) : -1;
  if (matchIdx === -1) {
    for (const tok of tokens) {
      const idx = lower.indexOf(tok);
      if (idx !== -1 && (matchIdx === -1 || idx < matchIdx)) {
        matchIdx = idx;
      }
    }
  }
  if (matchIdx === -1) return null;

  const start = Math.max(0, matchIdx - 42);
  const end = Math.min(bodyText.length, start + 135);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < bodyText.length ? '…' : '';
  return `${prefix}${bodyText.slice(start, end).trim()}${suffix}`;
}

export function extractSearchTokens(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((tok) => tok.length > 0);
}

/**
 * Searches indexed manual sections across headings, chapter names, and body copy.
 * Heading hits rank above chapter hits, which rank above body-only hits.
 */
export function searchManualSections(
  query: string,
  indexed: IndexedHelpSection[]
): HelpSearchHit[] {
  const phrase = query.trim().toLowerCase();
  const tokens = extractSearchTokens(query);
  if (tokens.length === 0) return [];

  const hits: HelpSearchHit[] = [];

  for (const section of indexed) {
    const titleLower = section.title.toLowerCase();
    const chapterLower = `${section.chapterTitle || ''} ${section.parentTitle || ''}`.toLowerCase();
    const bodyLower = section.bodyText.toLowerCase();
    const combinedLower = `${titleLower} ${chapterLower} ${bodyLower}`;

    // All query words must appear somewhere in the section so multi-word queries stay precise
    if (!tokens.every((tok) => combinedLower.includes(tok))) {
      continue;
    }

    const titleMatched = tokens.some((tok) => titleLower.includes(tok));
    const allInTitle = tokens.every((tok) => titleLower.includes(tok));
    const chapterMatched = tokens.some((tok) => chapterLower.includes(tok));
    const bodyMatched = tokens.some((tok) => bodyLower.includes(tok));

    let score = 0;
    if (titleLower.includes(phrase)) score += 120;
    if (allInTitle) score += 70;
    for (const tok of tokens) {
      if (titleLower.includes(tok)) score += 30;
      if (chapterLower.includes(tok)) score += 12;
      if (bodyLower.includes(tok)) {
        const occurrences = Math.min(6, bodyLower.split(tok).length - 1);
        score += 6 + occurrences * 2;
      }
    }
    if (bodyLower.includes(phrase)) score += 25;

    const matchSource: HelpSearchHit['matchSource'] = titleMatched
      ? 'title'
      : chapterMatched && !bodyMatched
        ? 'chapter'
        : bodyMatched
          ? 'body'
          : 'chapter';

    const snippet = bodyMatched ? buildBodySnippet(section.bodyText, tokens, phrase) : null;

    hits.push({ section, matchSource, snippet, score });
  }

  hits.sort((a, b) => b.score - a.score);
  return hits;
}

/** Splits display text into safe plain/highlighted spans without using raw HTML. */
export function splitHighlightSegments(text: string, tokens: string[]): HighlightSegment[] {
  const cleanTokens = Array.from(new Set(tokens.filter((t) => t.length > 0))).sort(
    (a, b) => b.length - a.length
  );
  if (!text || cleanTokens.length === 0) {
    return [{ text, highlight: false }];
  }

  const escaped = cleanTokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(regex).filter((p) => p.length > 0);
  const lowerSet = new Set(cleanTokens.map((t) => t.toLowerCase()));

  return parts.map((part) => ({
    text: part,
    highlight: lowerSet.has(part.toLowerCase()),
  }));
}
