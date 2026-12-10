import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Layers, Search, Sparkles, X } from 'lucide-react';
import type { LoraExplorerItem } from '../../shared/types.ts';

interface CharacterLoraSearchSelectProps {
  loras: LoraExplorerItem[];
  value: string;
  onChange: (filename: string, matchedLora: LoraExplorerItem | null) => void;
  /** Optional character name used to float likely matching LoRAs to the top. */
  suggestedName?: string;
  /** Optional filenames to exclude (e.g. LoRAs already linked to this character). */
  excludeFilenames?: string[];
  placeholder?: string;
  noneOptionLabel?: string;
  allowClear?: boolean;
  /** When true, offers a fallback option to link a typed filename not yet in the library. */
  allowCustomFilename?: boolean;
  compact?: boolean;
  disabled?: boolean;
}

interface SelectOption {
  kind: 'none' | 'lora' | 'custom';
  key: string;
  filename: string;
  lora: LoraExplorerItem | null;
  section?: 'suggested' | 'character' | 'other' | 'custom';
}

/** Normalizes text for loose name/filename matching (strips punctuation & spaces). */
function normalizeMatchText(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Returns true when a LoRA likely matches the typed character name. */
function isSuggestedMatch(lora: LoraExplorerItem, suggestedNorm: string): boolean {
  if (suggestedNorm.length < 2) return false;
  const haystacks = [lora.name, lora.filename, lora.triggerWord ?? ''];
  return haystacks.some((h) => normalizeMatchText(h).includes(suggestedNorm));
}

function formatPrimaryTitle(lora: LoraExplorerItem): string {
  return lora.name && lora.name.trim() ? lora.name.trim() : lora.filename;
}

/**
 * Searchable combobox for selecting a Character LoRA with smart ranking,
 * character-name suggestions, and keyboard navigation.
 */
export const CharacterLoraSearchSelect: React.FC<CharacterLoraSearchSelectProps> = ({
  loras,
  value,
  onChange,
  suggestedName = '',
  excludeFilenames = [],
  placeholder = 'None — link a LoRA later',
  noneOptionLabel = 'None — link a LoRA later',
  allowClear = true,
  allowCustomFilename = false,
  compact = false,
  disabled = false,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const excludedSet = useMemo(
    () => new Set(excludeFilenames.map((f) => f.toLowerCase())),
    [excludeFilenames]
  );

  // Visible, deduplicated, and ranked LoRA candidates
  const rankedLoras = useMemo(() => {
    const visible = loras.filter(
      (l) => !l.isHidden && !excludedSet.has(l.filename.toLowerCase())
    );
    const rank = (l: LoraExplorerItem) => {
      const catRank =
        l.loraCategory === 'character' ? 0 : l.loraCategory === 'unclassified' ? 1 : 2;
      const installRank = l.isInstalled ? 0 : 1;
      return catRank * 10 + installRank;
    };
    return [...visible].sort((a, b) => {
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      return formatPrimaryTitle(a).localeCompare(formatPrimaryTitle(b));
    });
  }, [loras, excludedSet]);

  const selectedLora = useMemo(
    () => (value ? loras.find((l) => l.filename === value) ?? null : null),
    [loras, value]
  );

  // Filter by space-separated tokens across name, filename, trigger word, and base model
  const filteredLoras = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return rankedLoras;
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    return rankedLoras.filter((l) => {
      const searchable = [l.name, l.filename, l.triggerWord ?? '', l.baseModel ?? '']
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => searchable.includes(tok));
    });
  }, [rankedLoras, query]);

  // Build flat option list with section markers for clean rendering & keyboard navigation
  const options = useMemo<SelectOption[]>(() => {
    const list: SelectOption[] = [];
    const trimmedQuery = query.trim();
    const suggestedNorm = !trimmedQuery ? normalizeMatchText(suggestedName) : '';

    if (allowClear && !trimmedQuery) {
      list.push({ kind: 'none', key: '__none__', filename: '', lora: null });
    }

    const suggested: LoraExplorerItem[] = [];
    const character: LoraExplorerItem[] = [];
    const other: LoraExplorerItem[] = [];

    for (const lora of filteredLoras) {
      if (suggestedNorm && isSuggestedMatch(lora, suggestedNorm)) {
        suggested.push(lora);
      } else if (lora.loraCategory === 'character') {
        character.push(lora);
      } else {
        other.push(lora);
      }
    }

    for (const l of suggested) {
      list.push({ kind: 'lora', key: `s:${l.filename}`, filename: l.filename, lora: l, section: 'suggested' });
    }
    for (const l of character) {
      list.push({ kind: 'lora', key: `c:${l.filename}`, filename: l.filename, lora: l, section: 'character' });
    }
    for (const l of other) {
      list.push({ kind: 'lora', key: `o:${l.filename}`, filename: l.filename, lora: l, section: 'other' });
    }

    if (allowCustomFilename && trimmedQuery) {
      const hasExact = rankedLoras.some(
        (l) => l.filename.toLowerCase() === trimmedQuery.toLowerCase()
      );
      if (!hasExact) {
        list.push({
          kind: 'custom',
          key: `custom:${trimmedQuery}`,
          filename: trimmedQuery,
          lora: null,
          section: 'custom',
        });
      }
    }

    return list;
  }, [filteredLoras, query, suggestedName, allowClear, allowCustomFilename, rankedLoras]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [open]);

  // Auto-focus search input when opening and reset query/highlight
  useEffect(() => {
    if (!open) return;
    setQuery('');
    const currentIdx = value ? options.findIndex((o) => o.filename === value) : 0;
    setActiveIndex(currentIdx >= 0 ? currentIdx : 0);
    requestAnimationFrame(() => searchInputRef.current?.focus());
    // Intentionally run only when `open` transitions to true
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Keep activeIndex in bounds whenever filtered options change
  useEffect(() => {
    setActiveIndex((prev) => {
      if (options.length === 0) return 0;
      if (query.trim()) return 0;
      return Math.min(prev, options.length - 1);
    });
  }, [options.length, query]);

  // Scroll highlighted option into view on keyboard navigation
  useEffect(() => {
    if (!open) return;
    optionRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const commitOption = (opt: SelectOption) => {
    onChange(opt.filename, opt.lora);
    setOpen(false);
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (options.length > 0) {
        setActiveIndex((prev) => (prev + 1) % options.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (options.length > 0) {
        setActiveIndex((prev) => (prev - 1 + options.length) % options.length);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = options[activeIndex];
      if (target) commitOption(target);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  const sectionLabel = (section: SelectOption['section']) => {
    if (section === 'suggested') return `Suggested for "${suggestedName.trim()}"`;
    if (section === 'character') return 'Character LoRAs';
    if (section === 'other') return 'Other LoRAs';
    if (section === 'custom') return 'Custom Filename';
    return null;
  };

  const triggerDisplay = selectedLora
    ? selectedLora.name && selectedLora.name !== selectedLora.filename
      ? `${selectedLora.name} (${selectedLora.filename})`
      : selectedLora.filename
    : value || '';

  return (
    <div ref={containerRef} className="relative">
      <div
        className={`w-full flex items-center gap-1.5 rounded-lg bg-zinc-950 border transition-colors ${
          open
            ? 'border-indigo-500 ring-1 ring-indigo-500/40'
            : 'border-zinc-800 hover:border-zinc-700'
        } ${disabled ? 'opacity-50 pointer-events-none' : ''}`}
      >
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen((prev) => !prev)}
          aria-haspopup="listbox"
          aria-expanded={open}
          className={`flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer ${
            compact ? 'px-2 py-1 text-[11px]' : 'px-3 py-2 text-xs'
          }`}
        >
          <Layers
            className={`shrink-0 ${
              value ? 'text-indigo-400' : 'text-zinc-500'
            } ${compact ? 'w-3 h-3' : 'w-3.5 h-3.5'}`}
          />
          <span className={`truncate ${value ? 'text-zinc-100' : 'text-zinc-500'}`}>
            {triggerDisplay || placeholder}
          </span>
          {selectedLora && !selectedLora.isInstalled && (
            <span className="text-[10px] text-amber-400 shrink-0">[Not installed]</span>
          )}
        </button>

        {allowClear && value && !disabled && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChange('', null);
            }}
            title="Clear selected LoRA"
            aria-label="Clear selected LoRA"
            className="p-1 text-zinc-500 hover:text-zinc-200 cursor-pointer shrink-0"
          >
            <X className={compact ? 'w-3 h-3' : 'w-3.5 h-3.5'} />
          </button>
        )}

        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen((prev) => !prev)}
          tabIndex={-1}
          aria-hidden="true"
          className={`text-zinc-500 hover:text-zinc-300 cursor-pointer shrink-0 ${
            compact ? 'pr-1.5 py-1' : 'pr-2.5 py-2'
          }`}
        >
          <ChevronDown
            className={`transition-transform ${open ? 'rotate-180' : ''} ${
              compact ? 'w-3.5 h-3.5' : 'w-4 h-4'
            }`}
          />
        </button>
      </div>

      {open && (
        <div
          role="listbox"
          className="absolute z-40 left-0 right-0 mt-1.5 rounded-xl bg-zinc-950 border border-zinc-700/90 shadow-2xl overflow-hidden"
        >
          {/* Search Input Header */}
          <div className="p-2 border-b border-zinc-800 flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder="Search LoRA name, filename, or trigger…"
                className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    searchInputRef.current?.focus();
                  }}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <span className="font-mono tabular-nums text-[10px] text-zinc-500 shrink-0 pr-0.5">
              {filteredLoras.length}
            </span>
          </div>

          {/* Scrollable Options */}
          <div className="max-h-60 overflow-y-auto py-1">
            {options.length === 0 ? (
              <div className="px-3 py-5 text-center text-[11px] text-zinc-500">
                No LoRAs match &ldquo;{query.trim()}&rdquo;.
              </div>
            ) : (
              options.map((opt, idx) => {
                const prevSection = idx > 0 ? options[idx - 1].section : undefined;
                const showHeader = opt.section && opt.section !== prevSection;
                const isSelected = opt.filename === value;
                const isActive = idx === activeIndex;

                return (
                  <React.Fragment key={opt.key}>
                    {showHeader && (
                      <div className="px-3 pt-2 pb-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500 flex items-center gap-1.5 select-none">
                        {opt.section === 'suggested' && (
                          <Sparkles className="w-3 h-3 text-indigo-400 shrink-0" />
                        )}
                        <span className="truncate">{sectionLabel(opt.section)}</span>
                      </div>
                    )}

                    <button
                      ref={(el) => {
                        optionRefs.current[idx] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => commitOption(opt)}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-1.5 text-left transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-indigo-600/20 text-zinc-100'
                          : isSelected
                          ? 'bg-indigo-600/10 text-zinc-100'
                          : 'text-zinc-300 hover:bg-zinc-900'
                      }`}
                    >
                      {opt.kind === 'none' ? (
                        <span className="text-[11px] text-zinc-400 italic truncate">
                          {noneOptionLabel}
                        </span>
                      ) : opt.kind === 'custom' ? (
                        <div className="min-w-0 flex-1">
                          <div className="text-xs text-indigo-200 truncate">
                            Use filename &ldquo;{opt.filename}&rdquo;
                          </div>
                          <div className="text-[10px] text-zinc-500">
                            Not yet scanned in local LoRA library
                          </div>
                        </div>
                      ) : (
                        opt.lora && (
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="text-xs font-medium text-zinc-100 truncate">
                                {formatPrimaryTitle(opt.lora)}
                              </span>
                              {!opt.lora.isInstalled && (
                                <span className="text-[10px] text-amber-400 shrink-0">
                                  Not installed
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-zinc-400 truncate flex items-center gap-1.5 mt-0.5">
                              <span className="font-mono truncate">{opt.lora.filename}</span>
                              {opt.lora.triggerWord?.trim() && (
                                <>
                                  <span className="text-zinc-600">·</span>
                                  <span className="font-mono text-indigo-300/90 truncate">
                                    {opt.lora.triggerWord.trim()}
                                  </span>
                                </>
                              )}
                              {opt.lora.baseModel && (
                                <>
                                  <span className="text-zinc-600">·</span>
                                  <span className="shrink-0 text-zinc-500">{opt.lora.baseModel}</span>
                                </>
                              )}
                            </div>
                          </div>
                        )
                      )}

                      {isSelected && <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />}
                    </button>
                  </React.Fragment>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
