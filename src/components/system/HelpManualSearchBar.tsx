import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronDown, RefreshCw, Search, X } from 'lucide-react';
import type { HelpDocChapterSummary, HelpDocSectionSummary } from '../../shared/types.ts';
import {
  extractSearchTokens,
  searchManualSections,
  splitHighlightSegments,
  type HelpSearchHit,
  type IndexedHelpSection,
} from './helpManualSearch.ts';

interface HelpManualSearchBarProps {
  docSource: 'docs' | 'readme';
  chapters: HelpDocChapterSummary[];
  indexedSections: IndexedHelpSection[];
  updatedAt: string | null;
  isLoading: boolean;
  onJumpToSection: (sectionId: string) => void;
  onReload: () => void;
}

const HighlightedText: React.FC<{ text: string; tokens: string[] }> = ({ text, tokens }) => {
  const segments = splitHighlightSegments(text, tokens);
  return (
    <>
      {segments.map((seg, idx) =>
        seg.highlight ? (
          <mark
            key={idx}
            className="bg-indigo-500/35 text-indigo-100 rounded px-0.5 font-medium"
          >
            {seg.text}
          </mark>
        ) : (
          <React.Fragment key={idx}>{seg.text}</React.Fragment>
        )
      )}
    </>
  );
};

/**
 * Sticky User Manual header bar combining live heading + body-text search
 * with an auto-expanding "Jump to section" popover and keyboard navigation.
 */
export const HelpManualSearchBar: React.FC<HelpManualSearchBarProps> = ({
  docSource,
  chapters,
  indexedSections,
  updatedAt,
  isLoading,
  onJumpToSection,
  onReload,
}) => {
  const [query, setQuery] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const comboboxRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const trimmedQuery = query.trim();
  const isSearching = trimmedQuery.length > 0;
  const tokens = useMemo(() => extractSearchTokens(trimmedQuery), [trimmedQuery]);

  const searchHits = useMemo<HelpSearchHit[]>(
    () => (isSearching ? searchManualSections(trimmedQuery, indexedSections) : []),
    [isSearching, trimmedQuery, indexedSections]
  );

  // Browse-mode grouping when query is empty
  const browseGroups = useMemo(() => {
    if (isSearching) return [];
    const groups: Array<{ chapterTitle: string; items: HelpDocSectionSummary[] }> = [];
    const bySlug = new Map<string, HelpDocSectionSummary[]>();

    for (const sec of indexedSections) {
      const key = sec.chapterSlug || '__other';
      const bucket = bySlug.get(key);
      if (bucket) bucket.push(sec);
      else bySlug.set(key, [sec]);
    }

    for (const ch of chapters) {
      const items = bySlug.get(ch.slug);
      if (items && items.length > 0) {
        groups.push({ chapterTitle: ch.title, items });
        bySlug.delete(ch.slug);
      }
    }
    for (const items of bySlug.values()) {
      if (items.length > 0) {
        groups.push({ chapterTitle: items[0].chapterTitle || 'Manual', items });
      }
    }
    return groups;
  }, [isSearching, chapters, indexedSections]);

  // Flat list of selectable items for Up/Down/Enter keyboard navigation
  const selectableIds = useMemo(
    () =>
      isSearching
        ? searchHits.map((h) => h.section.id)
        : browseGroups.flatMap((g) => g.items.map((s) => s.id)),
    [isSearching, searchHits, browseGroups]
  );

  // Keep active keyboard selection within bounds as results change
  useEffect(() => {
    setActiveIndex(0);
  }, [trimmedQuery, isOpen]);

  // Close dropdown when clicking outside the unified combobox
  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (comboboxRef.current && !comboboxRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isOpen]);

  const selectSection = (sectionId: string) => {
    onJumpToSection(sectionId);
    setIsOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setIsOpen(false);
      inputRef.current?.blur();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isOpen) setIsOpen(true);
      if (selectableIds.length > 0) {
        setActiveIndex((prev) => (prev + 1) % selectableIds.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) setIsOpen(true);
      if (selectableIds.length > 0) {
        setActiveIndex((prev) => (prev - 1 + selectableIds.length) % selectableIds.length);
      }
      return;
    }
    if (e.key === 'Enter' && isOpen && selectableIds.length > 0) {
      e.preventDefault();
      const targetId = selectableIds[activeIndex] ?? selectableIds[0];
      if (targetId) selectSection(targetId);
    }
  };

  let flatBrowseCounter = 0;

  return (
    <section className="sticky top-14 sm:top-[58px] z-30 bg-zinc-900/95 backdrop-blur-md border border-zinc-800 rounded-xl p-3.5 sm:p-4 shadow-lg shadow-black/25 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2.5 min-w-0">
        <BookOpen className="w-4 h-4 text-indigo-400 shrink-0" />
        <div className="min-w-0">
          <h2 className="text-sm font-display font-semibold text-zinc-100 truncate">
            Couchy User Manual &amp; Quick Reference
          </h2>
          <p className="text-[11px] text-zinc-400 truncate">
            {docSource === 'docs' && chapters.length > 0 ? (
              <>
                Rendered live from <code className="text-zinc-300">docs/</code> · {chapters.length}{' '}
                chapters
              </>
            ) : (
              <>
                Rendered live from <code className="text-zinc-300">README.md</code>
              </>
            )}
            {updatedAt ? ` · Updated ${new Date(updatedAt).toLocaleDateString()}` : ''}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2 w-full sm:w-auto">
        {/* Unified Search + Jump to Section Combobox */}
        <div ref={comboboxRef} className="relative flex-1 sm:w-80 md:w-96">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onFocus={() => setIsOpen(true)}
            onClick={() => setIsOpen(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              setIsOpen(true);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Search manual or jump to section..."
            aria-label="Search manual or jump to section"
            aria-expanded={isOpen}
            aria-autocomplete="list"
            role="combobox"
            className="w-full pl-8 pr-20 py-1.5 bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-lg text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none transition-colors"
          />

          <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
            {isSearching && (
              <>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium tabular-nums ${
                    searchHits.length > 0
                      ? 'bg-indigo-500/20 text-indigo-300'
                      : 'bg-zinc-800 text-zinc-400'
                  }`}
                >
                  {searchHits.length}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setIsOpen(true);
                    inputRef.current?.focus();
                  }}
                  className="p-0.5 text-zinc-400 hover:text-zinc-200 rounded cursor-pointer"
                  title="Clear search"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                setIsOpen((prev) => !prev);
                inputRef.current?.focus();
              }}
              className="p-0.5 text-zinc-400 hover:text-zinc-200 rounded cursor-pointer"
              title="Browse sections"
              aria-label="Toggle section list"
            >
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`}
              />
            </button>
          </div>

          {isOpen && (
            <div
              role="listbox"
              className="absolute left-0 right-0 top-full mt-1.5 max-h-[60vh] overflow-y-auto rounded-xl border border-zinc-700/90 bg-zinc-950/98 backdrop-blur-md shadow-2xl shadow-black/60 z-40"
            >
              {/* Popover status header */}
              <div className="sticky top-0 z-10 px-3 py-1.5 bg-zinc-900/95 border-b border-zinc-800 flex items-center justify-between text-[10px] text-zinc-400">
                <span>
                  {isSearching
                    ? searchHits.length === 1
                      ? '1 matching section'
                      : `${searchHits.length} matching sections`
                    : 'Jump to section'}
                </span>
                <span className="hidden sm:inline text-zinc-500">↑↓ · Enter · Esc</span>
              </div>

              {isSearching ? (
                searchHits.length === 0 ? (
                  <div className="px-3.5 py-5 text-center text-xs text-zinc-400">
                    No headings or manual text matched <span className="text-zinc-200">"{trimmedQuery}"</span>.
                  </div>
                ) : (
                  <div className="divide-y divide-zinc-800/70">
                    {searchHits.map((hit, idx) => {
                      const isActive = idx === activeIndex;
                      const chapterLabel =
                        hit.section.chapterTitle && hit.section.chapterTitle !== hit.section.title
                          ? hit.section.chapterTitle
                          : null;

                      return (
                        <button
                          key={hit.section.id}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={() => selectSection(hit.section.id)}
                          className={`w-full text-left px-3 py-2.5 transition-colors cursor-pointer ${
                            isActive ? 'bg-indigo-600/20' : 'hover:bg-zinc-900/90'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-zinc-100 truncate">
                              {hit.section.level === 3 ? '↳ ' : ''}
                              <HighlightedText text={hit.section.title} tokens={tokens} />
                            </span>
                            <span
                              className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded border ${
                                hit.matchSource === 'body'
                                  ? 'bg-zinc-900 border-zinc-700 text-zinc-400'
                                  : 'bg-indigo-500/15 border-indigo-500/30 text-indigo-300'
                              }`}
                            >
                              {hit.matchSource === 'body' ? 'Text' : 'Heading'}
                            </span>
                          </div>

                          {chapterLabel && (
                            <div className="text-[10px] text-zinc-500 mt-0.5 truncate">
                              <HighlightedText text={chapterLabel} tokens={tokens} />
                            </div>
                          )}

                          {hit.snippet && (
                            <p className="text-[11px] text-zinc-400 mt-1 line-clamp-2 leading-snug">
                              <HighlightedText text={hit.snippet} tokens={tokens} />
                            </p>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )
              ) : (
                <div className="py-1">
                  {browseGroups.map((group) => (
                    <div key={group.chapterTitle} className="mb-1 last:mb-0">
                      <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 bg-zinc-900/50">
                        {group.chapterTitle}
                      </div>
                      {group.items.map((sec) => {
                        const idx = flatBrowseCounter++;
                        const isActive = idx === activeIndex;
                        return (
                          <button
                            key={sec.id}
                            type="button"
                            role="option"
                            aria-selected={isActive}
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => selectSection(sec.id)}
                            className={`w-full text-left px-3 py-1.5 text-xs transition-colors cursor-pointer truncate ${
                              sec.level === 3 ? 'pl-6 text-zinc-300' : 'font-medium text-zinc-100'
                            } ${isActive ? 'bg-indigo-600/20 text-indigo-200' : 'hover:bg-zinc-900'}`}
                          >
                            {sec.level === 3 ? `↳ ${sec.title}` : sec.title}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onReload}
          disabled={isLoading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 rounded-lg cursor-pointer shrink-0"
          title="Reload documentation from disk"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          <span>Reload</span>
        </button>
      </div>
    </section>
  );
};
