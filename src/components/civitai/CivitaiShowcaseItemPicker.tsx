import React, { useMemo, useState } from 'react';
import { Check, Plus, Search } from 'lucide-react';
import type {
  CivitaiShowcaseCatalogItem,
  CivitaiShowcaseSectionType,
} from '../../shared/civitaiShowcaseTypes.ts';

interface CivitaiShowcaseItemPickerProps {
  sectionType: CivitaiShowcaseSectionType;
  catalogItems: CivitaiShowcaseCatalogItem[];
  selectedItemIds: number[];
  maxItems: number;
  onAddItemId: (entityId: number) => void;
}

/**
 * Searchable owned-item catalog picker plus manual Civitai numeric ID input
 * for adding Models, Articles, or Images into a custom Showcase Section.
 */
export const CivitaiShowcaseItemPicker: React.FC<CivitaiShowcaseItemPickerProps> = ({
  sectionType,
  catalogItems,
  selectedItemIds,
  maxItems,
  onAddItemId,
}) => {
  const [query, setQuery] = useState('');
  const [manualId, setManualId] = useState('');

  const selectedSet = useMemo(() => new Set(selectedItemIds), [selectedItemIds]);
  const isAtLimit = selectedItemIds.length >= maxItems;

  const filteredCatalog = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return catalogItems;
    return catalogItems.filter((item) => {
      return (
        item.title.toLowerCase().includes(trimmed) ||
        (item.subtitle && item.subtitle.toLowerCase().includes(trimmed)) ||
        String(item.entityId).includes(trimmed)
      );
    });
  }, [catalogItems, query]);

  const handleManualAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Number.parseInt(manualId.trim(), 10);
    if (!Number.isInteger(parsed) || parsed <= 0 || selectedSet.has(parsed) || isAtLimit) return;
    onAddItemId(parsed);
    setManualId('');
  };

  return (
    <div className="space-y-3 pt-3 border-t border-zinc-800/80">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          Add {sectionType}s to Section
        </div>
        <form onSubmit={handleManualAdd} className="flex items-center gap-1.5">
          <input
            type="text"
            inputMode="numeric"
            value={manualId}
            onChange={(e) => setManualId(e.target.value.replace(/[^\d]/g, ''))}
            placeholder={`Or enter ${sectionType} ID…`}
            disabled={isAtLimit}
            className="w-40 px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-indigo-500 disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={isAtLimit || !manualId.trim()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[11px] font-medium text-zinc-200 disabled:opacity-40 transition-colors cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            Add ID
          </button>
        </form>
      </div>

      {/* Search filter for owned catalog items */}
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Filter your ${sectionType.toLowerCase()}s by title or ID…`}
          className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-indigo-500"
        />
      </div>

      {filteredCatalog.length === 0 ? (
        <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-4 text-center text-[11px] text-zinc-500">
          {catalogItems.length === 0
            ? `No synced ${sectionType.toLowerCase()}s found yet. You can still add any ${sectionType} by ID above.`
            : `No ${sectionType.toLowerCase()}s match "${query.trim()}".`}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-64 overflow-y-auto pr-1">
          {filteredCatalog.map((item) => {
            const alreadyAdded = selectedSet.has(item.entityId);
            return (
              <button
                key={item.entityId}
                type="button"
                disabled={alreadyAdded || isAtLimit}
                onClick={() => onAddItemId(item.entityId)}
                className={`flex items-center gap-2.5 p-2 rounded-lg border text-left transition-colors ${
                  alreadyAdded
                    ? 'bg-emerald-950/20 border-emerald-800/50 text-zinc-400 cursor-default'
                    : isAtLimit
                    ? 'bg-zinc-950/40 border-zinc-800/60 text-zinc-500 cursor-not-allowed opacity-60'
                    : 'bg-zinc-950/70 border-zinc-800 hover:border-indigo-500/60 hover:bg-zinc-900 text-zinc-200 cursor-pointer'
                }`}
              >
                <div className="w-10 h-10 rounded-md overflow-hidden bg-zinc-900 border border-zinc-800 shrink-0 flex items-center justify-center text-[10px] text-zinc-500">
                  {item.thumbnailUrl ? (
                    <img
                      src={item.thumbnailUrl}
                      alt=""
                      className="w-full h-full object-cover"
                      loading="lazy"
                    />
                  ) : (
                    <span>#{item.entityId}</span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-zinc-100 truncate">{item.title}</div>
                  <div className="text-[10px] text-zinc-500 truncate">
                    #{item.entityId}
                    {item.subtitle ? ` · ${item.subtitle}` : ''}
                  </div>
                </div>
                <div className="shrink-0">
                  {alreadyAdded ? (
                    <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-emerald-400">
                      <Check className="w-3.5 h-3.5" />
                      Added
                    </span>
                  ) : (
                    <span className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-zinc-800 text-zinc-300">
                      <Plus className="w-3.5 h-3.5" />
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
