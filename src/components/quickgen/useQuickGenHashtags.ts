import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  MAX_BATCH_TAGS,
  extractHashtagTriggerAtCursor,
  normalizeTagName,
  stripHashtagTriggerFromPrompt,
  type QuickGenLibraryTag,
} from '../../shared/quickGenTagUtils.ts';

export interface HashtagPopoverEntry {
  kind: 'existing' | 'create' | 'attached';
  name: string;
  color?: string;
  imageCount?: number;
}

interface UseQuickGenHashtagsParams {
  availableTags: QuickGenLibraryTag[];
  prompt: string;
  setPrompt: React.Dispatch<React.SetStateAction<string>>;
  attachedTags: string[];
  setAttachedTags: React.Dispatch<React.SetStateAction<string[]>>;
  setShowSettingsMenu: React.Dispatch<React.SetStateAction<boolean>>;
  closeMentions: () => void;
  onPushToast?: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}

const MAX_VISIBLE_EXISTING_TAGS = 12;

/**
 * Manages `#hashtag` autocomplete state, ranking of existing library tags + new tag creation,
 * keyboard confirmation (Enter/Tab attaches pill & strips `#token`), and cursor restoration.
 */
export function useQuickGenHashtags({
  availableTags,
  prompt,
  setPrompt,
  attachedTags,
  setAttachedTags,
  setShowSettingsMenu,
  closeMentions,
  onPushToast,
  inputRef,
}: UseQuickGenHashtagsParams) {
  const [hashtagOpen, setHashtagOpen] = useState(false);
  const [hashtagQuery, setHashtagQuery] = useState('');
  const [hashtagTriggerRange, setHashtagTriggerRange] = useState<{
    start: number;
    end: number;
  } | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const focusTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
    };
  }, []);

  const attachedKeys = useMemo(
    () => new Set(attachedTags.map((t) => t.toLowerCase())),
    [attachedTags]
  );

  const hashtagEntries = useMemo<HashtagPopoverEntry[]>(() => {
    const q = hashtagQuery.trim().toLowerCase();

    // Rank existing library tags: exact > prefix > substring, then by usage count & name
    const scoredExisting: Array<{ tag: QuickGenLibraryTag; rank: number }> = [];
    let hasExactLibraryMatch = false;

    for (const tag of availableTags) {
      const lower = tag.name.toLowerCase();
      if (q && lower === q) {
        hasExactLibraryMatch = true;
      }
      if (attachedKeys.has(lower)) continue;

      if (!q) {
        scoredExisting.push({ tag, rank: 1 });
      } else if (lower === q) {
        scoredExisting.push({ tag, rank: 0 });
      } else if (lower.startsWith(q)) {
        scoredExisting.push({ tag, rank: 1 });
      } else if (lower.includes(q)) {
        scoredExisting.push({ tag, rank: 2 });
      }
    }

    scoredExisting.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (b.tag.imageCount !== a.tag.imageCount) return b.tag.imageCount - a.tag.imageCount;
      return a.tag.name.localeCompare(b.tag.name);
    });

    const entries: HashtagPopoverEntry[] = scoredExisting
      .slice(0, MAX_VISIBLE_EXISTING_TAGS)
      .map(({ tag }) => ({
        kind: 'existing',
        name: tag.name,
        color: tag.color,
        imageCount: tag.imageCount,
      }));

    if (q) {
      const normalizedNew = normalizeTagName(q, false);
      if (normalizedNew) {
        if (attachedKeys.has(normalizedNew)) {
          // If already attached, let Enter cleanly strip the duplicate #token without submitting
          entries.unshift({
            kind: 'attached',
            name: attachedTags.find((t) => t.toLowerCase() === normalizedNew) || normalizedNew,
          });
        } else if (!hasExactLibraryMatch) {
          const createEntry: HashtagPopoverEntry = {
            kind: 'create',
            name: normalizedNew,
          };
          // Put Create first when no existing tag starts with the query so Enter feels instant
          const hasPrefixMatch = scoredExisting.some((item) => item.rank <= 1);
          if (hasPrefixMatch) {
            entries.push(createEntry);
          } else {
            entries.unshift(createEntry);
          }
        }
      }
    }

    return entries;
  }, [availableTags, attachedKeys, attachedTags, hashtagQuery]);

  useEffect(() => {
    if (activeIndex >= hashtagEntries.length) {
      setActiveIndex(0);
    }
  }, [hashtagEntries.length, activeIndex]);

  const highlightedEntry = hashtagEntries[activeIndex] || hashtagEntries[0] || null;

  const resetHashtags = () => {
    setHashtagOpen(false);
    setHashtagTriggerRange(null);
    setHashtagQuery('');
    setActiveIndex(0);
  };

  /** Syncs `#hashtag` trigger state from the textarea value + cursor position. */
  const syncHashtagFromInput = (val: string, cursor: number): boolean => {
    const match = extractHashtagTriggerAtCursor(val, cursor);
    if (match) {
      setHashtagQuery(match.query);
      setHashtagTriggerRange({ start: match.start, end: match.end });
      setHashtagOpen(true);
      closeMentions();
      setShowSettingsMenu(false);
      setActiveIndex(0);
      return true;
    }
    if (hashtagOpen || hashtagTriggerRange) {
      setHashtagOpen(false);
      setHashtagTriggerRange(null);
      setHashtagQuery('');
    }
    return false;
  };

  const handleSelectHashtag = (entry: HashtagPopoverEntry) => {
    const cleanName = normalizeTagName(entry.name, entry.kind !== 'create');
    if (cleanName && entry.kind !== 'attached') {
      const lower = cleanName.toLowerCase();
      if (!attachedKeys.has(lower)) {
        if (attachedTags.length >= MAX_BATCH_TAGS) {
          onPushToast?.(
            `Up to ${MAX_BATCH_TAGS} tags can be attached per generation. Remove one to add another.`,
            'warning'
          );
        } else {
          setAttachedTags((prev) =>
            prev.some((t) => t.toLowerCase() === lower) || prev.length >= MAX_BATCH_TAGS
              ? prev
              : [...prev, cleanName]
          );
        }
      }
    }

    let nextCursor: number | null = null;
    if (hashtagTriggerRange) {
      const stripped = stripHashtagTriggerFromPrompt(prompt, hashtagTriggerRange);
      setPrompt(stripped.nextPrompt);
      nextCursor = stripped.nextCursor;
    }

    resetHashtags();

    if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
    focusTimerRef.current = window.setTimeout(() => {
      if (!inputRef.current) return;
      inputRef.current.focus({ preventScroll: true });
      if (nextCursor !== null) {
        const clamped = Math.max(0, Math.min(nextCursor, inputRef.current.value.length));
        inputRef.current.setSelectionRange(clamped, clamped);
      }
    }, 10);
  };

  /** Handles keyboard navigation inside the hashtag popover. Returns true if consumed. */
  const handleHashtagKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!hashtagOpen) return false;

    if (e.key === 'Escape') {
      e.preventDefault();
      resetHashtags();
      return true;
    }
    if (hashtagEntries.length === 0) return false;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % hashtagEntries.length);
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + hashtagEntries.length) % hashtagEntries.length);
      return true;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      if (highlightedEntry) handleSelectHashtag(highlightedEntry);
      return true;
    }
    return false;
  };

  return {
    hashtagOpen,
    setHashtagOpen,
    hashtagQuery,
    activeIndex,
    setActiveIndex,
    hashtagEntries,
    highlightedEntry,
    syncHashtagFromInput,
    handleSelectHashtag,
    handleHashtagKeyDown,
    resetHashtags,
  };
}
