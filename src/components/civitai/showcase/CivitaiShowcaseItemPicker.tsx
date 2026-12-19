import React, { useMemo, useState } from 'react';
import { Check, Clock, Image as ImageIcon, Plus, Search } from 'lucide-react';
import type {
  CivitaiShowcaseCatalogItem,
  CivitaiShowcaseSectionType,
} from '../../../shared/civitaiShowcaseTypes.ts';
import {
  formatShortScheduleBadge,
  isCatalogItemUnreleased,
} from './civitaiShowcaseReleaseUtils.ts';

type StatusFilter = 'all' | 'published' | 'scheduled';

interface CivitaiShowcaseItemPickerProps {
  sectionType: CivitaiShowcaseSectionType;
  catalogItems: CivitaiShowcaseCatalogItem[];
  selectedItemIds: number[];
  maxItems: number;
  onAddItemId: (entityId: number) => void;
  onRemoveItemId?: (entityId: number) => void;
}

/**
 * Owned-item catalog picker with a visual thumbnail gallery for Images, status filters
 * (All / Published / Scheduled) for Images & Models, search, and manual Civitai ID fallback.
 */
export const CivitaiShowcaseItemPicker: React.FC<CivitaiShowcaseItemPickerProps> = ({
  sectionType,
  catalogItems,
  selectedItemIds,
  maxItems,
  onAddItemId,
  onRemoveItemId,
}) => {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [manualId, setManualId] = useState('');

  const selectedSet = useMemo(() => new Set(selectedItemIds), [selectedItemIds]);
  const isAtLimit = selectedItemIds.length >= maxItems;
  const supportsStatusFilter = sectionType === 'Image' || sectionType === 'Model';

  const statusCounts = useMemo(() => {
    let scheduled = 0;
    let published = 0;
    for (const item of catalogItems) {
      if (isCatalogItemUnreleased(item)) scheduled += 1;
      else published += 1;
    }
    return { all: catalogItems.length, published, scheduled };
  }, [catalogItems]);

  const filteredCatalog = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    return catalogItems.filter((item) => {
      const unreleased = isCatalogItemUnreleased(item);
      if (supportsStatusFilter) {
        if (statusFilter === 'scheduled' && !unreleased) return false;
        if (statusFilter === 'published' && unreleased) return false;
      }
      if (!trimmed) return true;
      return (
        item.title.toLowerCase().includes(trimmed) ||
        (item.subtitle && item.subtitle.toLowerCase().includes(trimmed)) ||
        (item.characterName && item.characterName.toLowerCase().includes(trimmed)) ||
        String(item.entityId).includes(trimmed)
      );
    });
  }, [catalogItems, query, statusFilter, supportsStatusFilter]);

  const handleManualAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Number.parseInt(manualId.trim(), 10);
    if (!Number.isInteger(parsed) || parsed <= 0 || selectedSet.has(parsed) || isAtLimit) return;
    onAddItemId(parsed);
    setManualId('');
  };

  const handleToggleCatalogItem = (entityId: number, alreadyAdded: boolean) => {
    if (alreadyAdded) {
      onRemoveItemId?.(entityId);
      return;
    }
    if (isAtLimit) return;
    onAddItemId(entityId);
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

      {/* Search + Status Filter Row */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              sectionType === 'Image'
                ? 'Filter photos by character, post title, or ID…'
                : `Filter your ${sectionType.toLowerCase()}s by title or ID…`
            }
            className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-indigo-500"
          />
        </div>

        {supportsStatusFilter && (
          <div className="inline-flex rounded-lg bg-zinc-950 border border-zinc-800 p-0.5 text-[11px] shrink-0">
            {(
              [
                { id: 'all', label: 'All', count: statusCounts.all },
                { id: 'published', label: 'Published', count: statusCounts.published },
                { id: 'scheduled', label: 'Scheduled', count: statusCounts.scheduled },
              ] as const
            ).map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                    active
                      ? tab.id === 'scheduled'
                        ? 'bg-violet-600 text-white font-medium'
                        : 'bg-indigo-600 text-white font-medium'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`font-mono text-[10px] ${
                      active ? 'text-white/85' : 'text-zinc-500'
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {filteredCatalog.length === 0 ? (
        <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-5 text-center text-[11px] text-zinc-500">
          {catalogItems.length === 0
            ? `No synced ${sectionType.toLowerCase()}s found yet. Sync your Civitai account or add any ${sectionType} by ID above.`
            : statusFilter === 'scheduled' && !query.trim()
            ? `No scheduled ${sectionType.toLowerCase()}s with a Civitai ID found right now.`
            : `No ${sectionType.toLowerCase()}s match your current filter.`}
        </div>
      ) : sectionType === 'Image' ? (
        /* Visual Photo Gallery Grid for Image sections */
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 max-h-96 overflow-y-auto pr-1">
          {filteredCatalog.map((item) => {
            const alreadyAdded = selectedSet.has(item.entityId);
            const unreleased = isCatalogItemUnreleased(item);
            const scheduleLabel = unreleased ? formatShortScheduleBadge(item.scheduledAt) : null;
            const isDisabled = (!alreadyAdded && isAtLimit) || (alreadyAdded && !onRemoveItemId);

            return (
              <button
                key={item.entityId}
                type="button"
                disabled={isDisabled}
                onClick={() => handleToggleCatalogItem(item.entityId, alreadyAdded)}
                title={
                  alreadyAdded
                    ? 'Click to remove from section'
                    : isAtLimit
                    ? `Section limit (${maxItems}) reached`
                    : `Add ${item.title} (#${item.entityId})`
                }
                className={`group relative flex flex-col rounded-lg overflow-hidden border text-left transition-all ${
                  alreadyAdded
                    ? 'border-emerald-500/80 bg-emerald-950/20 ring-1 ring-emerald-500/40 cursor-pointer'
                    : isAtLimit
                    ? 'border-zinc-800/60 bg-zinc-950/40 opacity-55 cursor-not-allowed'
                    : unreleased
                    ? 'border-violet-500/35 bg-zinc-950 hover:border-violet-400 cursor-pointer'
                    : 'border-zinc-800 bg-zinc-950 hover:border-indigo-500/70 cursor-pointer'
                }`}
              >
                <div className="relative aspect-[4/5] w-full bg-zinc-900 overflow-hidden">
                  {item.thumbnailUrl ? (
                    <img
                      src={item.thumbnailUrl}
                      alt={item.title}
                      className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                      loading="lazy"
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-zinc-600">
                      <ImageIcon className="w-5 h-5" />
                      <span className="text-[10px] font-mono">#{item.entityId}</span>
                    </div>
                  )}

                  {/* Top-left Published / Scheduled badge */}
                  <div className="absolute top-1.5 left-1.5 max-w-[calc(100%-34px)]">
                    {unreleased ? (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-violet-950/90 border border-violet-400/50 text-[9px] font-medium text-violet-200 shadow-sm backdrop-blur-xs truncate max-w-full">
                        <Clock className="w-2.5 h-2.5 text-violet-300 shrink-0" />
                        <span className="truncate">{scheduleLabel ?? 'Scheduled'}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-zinc-950/80 border border-emerald-500/35 text-[9px] font-medium text-emerald-300 backdrop-blur-xs">
                        Live
                      </span>
                    )}
                  </div>

                  {/* Top-right selection badge */}
                  <div className="absolute top-1.5 right-1.5">
                    {alreadyAdded ? (
                      <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-500 text-zinc-950 shadow">
                        <Check className="w-3 h-3 stroke-[2.75]" />
                      </span>
                    ) : !isAtLimit ? (
                      <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-zinc-950/75 border border-zinc-700 text-zinc-200 opacity-0 group-hover:opacity-100 transition-opacity">
                        <Plus className="w-3 h-3" />
                      </span>
                    ) : null}
                  </div>
                </div>

                {/* Compact caption */}
                <div className="px-2 py-1.5 bg-zinc-950/95 border-t border-zinc-800/80">
                  <div className="text-[11px] font-medium text-zinc-100 truncate">
                    {item.title}
                  </div>
                  <div className="text-[10px] text-zinc-500 truncate">
                    {item.characterName ? `${item.characterName} · ` : ''}#{item.entityId}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        /* Compact 2-column card list for Models & Articles */
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-72 overflow-y-auto pr-1">
          {filteredCatalog.map((item) => {
            const alreadyAdded = selectedSet.has(item.entityId);
            const unreleased = isCatalogItemUnreleased(item);
            const scheduleLabel = unreleased ? formatShortScheduleBadge(item.scheduledAt) : null;
            const isDisabled = (!alreadyAdded && isAtLimit) || (alreadyAdded && !onRemoveItemId);

            return (
              <button
                key={item.entityId}
                type="button"
                disabled={isDisabled}
                onClick={() => handleToggleCatalogItem(item.entityId, alreadyAdded)}
                className={`flex items-center gap-2.5 p-2 rounded-lg border text-left transition-colors ${
                  alreadyAdded
                    ? 'bg-emerald-950/20 border-emerald-800/60 text-zinc-300 cursor-pointer'
                    : isAtLimit
                    ? 'bg-zinc-950/40 border-zinc-800/60 text-zinc-500 cursor-not-allowed opacity-60'
                    : unreleased
                    ? 'bg-zinc-950/75 border-violet-500/35 hover:border-violet-400 hover:bg-zinc-900 text-zinc-200 cursor-pointer'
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
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-xs font-medium text-zinc-100 truncate">{item.title}</span>
                    {unreleased && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-violet-950/80 border border-violet-500/40 text-[9px] font-medium text-violet-200 shrink-0">
                        <Clock className="w-2.5 h-2.5" />
                        {scheduleLabel ?? 'Scheduled'}
                      </span>
                    )}
                  </div>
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
