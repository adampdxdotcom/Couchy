import React, { useEffect, useRef } from 'react';
import { Check, Hash, Plus, X } from 'lucide-react';
import type { HashtagPopoverEntry } from './useQuickGenHashtags.ts';

interface QuickGenHashtagPopoverProps {
  entries: HashtagPopoverEntry[];
  activeIndex: number;
  query: string;
  onHoverIndex: (index: number) => void;
  onSelect: (entry: HashtagPopoverEntry) => void;
  onClose: () => void;
}

/**
 * Compact `#tag` autocomplete popover rendered above the Quick Gen composer.
 * Pressing Enter or clicking attaches a `#tag` pill and strips the `#token` from the prompt.
 */
export const QuickGenHashtagPopover: React.FC<QuickGenHashtagPopoverProps> = ({
  entries,
  activeIndex,
  query,
  onHoverIndex,
  onSelect,
  onClose,
}) => {
  const activeItemRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  return (
    <div className="flex-1 min-h-0 md:flex-none flex flex-col md:mb-2 bg-zinc-950/98 backdrop-blur-2xl md:border border-b border-zinc-800 md:rounded-2xl shadow-2xl overflow-hidden text-xs w-full">
      {/* Header */}
      <div className="px-3.5 py-2 border-b border-zinc-800/80 flex items-center justify-between gap-2 shrink-0 bg-zinc-900/50">
        <div className="flex items-center gap-1.5 min-w-0">
          <Hash className="w-3.5 h-3.5 text-teal-400 shrink-0" />
          <span className="font-semibold text-zinc-200 truncate">
            {query ? `Tag outputs · #${query}` : 'Tag outputs'}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden sm:inline text-[11px] text-zinc-500">
            Enter to attach · Esc to dismiss
          </span>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-zinc-400 hover:text-zinc-200 rounded-full hover:bg-zinc-800 cursor-pointer"
            title="Close tag picker"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Matching existing tags + optional Create New Tag row */}
      <div className="overflow-y-auto max-h-56 py-1 divide-y divide-zinc-900/70">
        {entries.length === 0 ? (
          <div className="px-3.5 py-4 text-center text-zinc-500">
            Type a word after <span className="font-mono text-zinc-300">#</span> to create or match a tag.
          </div>
        ) : (
          entries.map((entry, idx) => {
            const isActive = idx === activeIndex;
            const key = `${entry.kind}:${entry.name.toLowerCase()}`;

            return (
              <button
                key={key}
                ref={isActive ? activeItemRef : undefined}
                type="button"
                onMouseEnter={() => onHoverIndex(idx)}
                onMouseDown={(e) => {
                  // Prevent textarea blur before selection completes
                  e.preventDefault();
                }}
                onClick={() => onSelect(entry)}
                className={`w-full px-3.5 py-2 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-teal-500/15 text-white'
                    : 'text-zinc-300 hover:bg-zinc-900/90 hover:text-white'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {entry.kind === 'create' ? (
                    <span className="w-5 h-5 rounded-md bg-teal-500/20 border border-teal-500/40 flex items-center justify-center shrink-0">
                      <Plus className="w-3.5 h-3.5 text-teal-300" />
                    </span>
                  ) : entry.kind === 'attached' ? (
                    <span className="w-5 h-5 rounded-md bg-zinc-800 border border-zinc-700 flex items-center justify-center shrink-0">
                      <Check className="w-3.5 h-3.5 text-teal-400" />
                    </span>
                  ) : (
                    <span className="w-5 h-5 rounded-md bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0">
                      <Hash className="w-3.5 h-3.5 text-teal-400" />
                    </span>
                  )}

                  <span className="truncate font-medium">
                    {entry.kind === 'create' ? (
                      <>
                        Create tag{' '}
                        <span className="font-mono text-teal-300">#{entry.name}</span>
                      </>
                    ) : (
                      <span className="font-mono">#{entry.name}</span>
                    )}
                  </span>
                </div>

                <span className="text-[11px] font-mono text-zinc-500 shrink-0 tabular-nums">
                  {entry.kind === 'create'
                    ? 'New tag'
                    : entry.kind === 'attached'
                    ? 'Already attached'
                    : `${entry.imageCount ?? 0}`}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};
