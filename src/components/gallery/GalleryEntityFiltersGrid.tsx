import React from 'react';
import type {
  CharacterProfile,
  GalleryFilterState,
  LoraExplorerItem,
} from '../../shared/types.ts';
import { CollectionManagePopover } from './CollectionManagePopover.tsx';

interface GalleryEntityFiltersGridProps {
  filters: GalleryFilterState;
  onChange: (next: GalleryFilterState) => void;
  characters: CharacterProfile[];
  loras: LoraExplorerItem[];
  checkpoints: string[];
  collections: { id: number; name: string; imageCount: number }[];
  tags: { id: number; name: string; color: string; imageCount: number }[];
  onCollectionsChanged?: () => Promise<void> | void;
}

/**
 * Three-column entity filter cards for the expandable gallery filter drawer:
 * Multi-Character, Multi-LoRA (with strength bounds), and Checkpoint/Collection/Status/Tags.
 */
export const GalleryEntityFiltersGrid: React.FC<GalleryEntityFiltersGridProps> = ({
  filters,
  onChange,
  characters,
  loras,
  checkpoints,
  collections,
  tags,
  onCollectionsChanged,
}) => {
  const toggleLora = (loraFilename: string) => {
    const exists = filters.loras.includes(loraFilename);
    const next = exists
      ? filters.loras.filter((l) => l !== loraFilename)
      : [...filters.loras, loraFilename];
    onChange({ ...filters, loras: next });
  };

  const toggleCharacter = (charId: number) => {
    const exists = filters.characterIds.includes(charId);
    const next = exists
      ? filters.characterIds.filter((id) => id !== charId)
      : [...filters.characterIds, charId];
    onChange({ ...filters, characterIds: next });
  };

  const toggleTag = (tagId: number) => {
    const exists = filters.tagIds.includes(tagId);
    const next = exists
      ? filters.tagIds.filter((id) => id !== tagId)
      : [...filters.tagIds, tagId];
    onChange({ ...filters, tagIds: next });
  };

  const visibleCharacters = characters.filter(
    (ch) => !ch.isRetired || filters.characterIds.includes(ch.id)
  );

  return (
    <>
      {/* Multi-Character Selector */}
      <div className="lg:col-span-4 bg-zinc-950/80 border border-zinc-800/80 rounded-lg p-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-medium text-zinc-200">Character Filter</span>
          <div className="flex items-center gap-1 bg-zinc-900 p-0.5 rounded">
            {(['ALL', 'ANY'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onChange({ ...filters, characterMatchMode: m })}
                className={`px-2 py-0.5 text-[11px] rounded cursor-pointer ${
                  filters.characterMatchMode === m
                    ? 'bg-indigo-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Match {m}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
          {visibleCharacters.length === 0 ? (
            <span className="text-zinc-500">No characters created yet.</span>
          ) : (
            visibleCharacters.map((ch) => {
              const active = filters.characterIds.includes(ch.id);
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => toggleCharacter(ch.id)}
                  className={`px-2.5 py-1 rounded border text-left transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                  }`}
                >
                  {ch.name} · <span className="font-mono tabular-nums">{ch.confirmedImageCount}</span>
                </button>
              );
            })
          )}
        </div>
        <label className="inline-flex items-center gap-2 text-zinc-400 cursor-pointer pt-1">
          <input
            type="checkbox"
            checked={filters.includeSuggestedCharacters}
            onChange={(e) =>
              onChange({ ...filters, includeSuggestedCharacters: e.target.checked })
            }
            className="rounded border-zinc-700 bg-zinc-900 text-indigo-600"
          />
          <span>Include unconfirmed character suggestions</span>
        </label>
      </div>

      {/* Multi-LoRA Selector + Strength Bounds */}
      <div className="lg:col-span-4 bg-zinc-950/80 border border-zinc-800/80 rounded-lg p-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-medium text-zinc-200">Multi-LoRA Filter</span>
          <div className="flex items-center gap-1 bg-zinc-900 p-0.5 rounded">
            {(['ALL', 'ANY'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onChange({ ...filters, loraMatchMode: m })}
                className={`px-2 py-0.5 text-[11px] rounded cursor-pointer ${
                  filters.loraMatchMode === m
                    ? 'bg-indigo-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Match {m}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
          {loras.length === 0 ? (
            <span className="text-zinc-500">No LoRAs indexed yet.</span>
          ) : (
            loras.map((l) => {
              const active = filters.loras.includes(l.filename);
              return (
                <button
                  key={l.filename}
                  type="button"
                  onClick={() => toggleLora(l.filename)}
                  className={`px-2.5 py-1 rounded border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                  }`}
                >
                  {l.name} · <span className="font-mono tabular-nums">{l.imageCount}</span>
                </button>
              );
            })
          )}
        </div>
        <div className="grid grid-cols-2 gap-2 pt-1">
          <div>
            <label className="block text-[11px] text-zinc-400 mb-0.5">Min Strength</label>
            <input
              type="number"
              step="0.1"
              placeholder="e.g. 0.4"
              value={filters.minLoraStrength ?? ''}
              onChange={(e) =>
                onChange({
                  ...filters,
                  minLoraStrength: e.target.value === '' ? null : Number(e.target.value),
                })
              }
              className="w-full px-2 py-1 bg-zinc-900 border border-zinc-800 rounded text-zinc-200 font-mono tabular-nums"
            />
          </div>
          <div>
            <label className="block text-[11px] text-zinc-400 mb-0.5">Max Strength</label>
            <input
              type="number"
              step="0.1"
              placeholder="e.g. 1.2"
              value={filters.maxLoraStrength ?? ''}
              onChange={(e) =>
                onChange({
                  ...filters,
                  maxLoraStrength: e.target.value === '' ? null : Number(e.target.value),
                })
              }
              className="w-full px-2 py-1 bg-zinc-900 border border-zinc-800 rounded text-zinc-200 font-mono tabular-nums"
            />
          </div>
        </div>
      </div>

      {/* Checkpoint, Collection, Dependency, Status & Tags Filters */}
      <div className="lg:col-span-4 bg-zinc-950/80 border border-zinc-800/80 rounded-lg p-3 space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] text-zinc-400 mb-0.5">Checkpoint</label>
            <select
              value={filters.checkpoint}
              onChange={(e) => onChange({ ...filters, checkpoint: e.target.value })}
              className="w-full px-2 py-1.5 bg-zinc-900 border border-zinc-800 rounded text-zinc-200"
            >
              <option value="">All Checkpoints</option>
              {checkpoints.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <div className="flex items-center justify-between gap-1 mb-0.5">
              <label className="block text-[11px] text-zinc-400">Collection</label>
              {onCollectionsChanged && (
                <CollectionManagePopover
                  collections={collections}
                  activeCollectionId={filters.collectionId ?? null}
                  onSelectCollection={(collectionId) => onChange({ ...filters, collectionId })}
                  onCollectionsChanged={onCollectionsChanged}
                />
              )}
            </div>
            <select
              value={filters.collectionId ?? ''}
              onChange={(e) =>
                onChange({
                  ...filters,
                  collectionId: e.target.value ? Number(e.target.value) : null,
                })
              }
              className="w-full px-2 py-1.5 bg-zinc-900 border border-zinc-800 rounded text-zinc-200 cursor-pointer"
            >
              <option value="">All Collections</option>
              {collections.map((col) => (
                <option key={col.id} value={col.id}>
                  {col.name} ({col.imageCount})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-zinc-400 mb-0.5">Dependency Status</label>
            <select
              value={filters.dependencyStatus}
              onChange={(e) => onChange({ ...filters, dependencyStatus: e.target.value as any })}
              className="w-full px-2 py-1.5 bg-zinc-900 border border-zinc-800 rounded text-zinc-200"
            >
              <option value="">Any Dependency State</option>
              <option value="exact_match">Exact Match (Hash Verified)</option>
              <option value="available">Available (Present)</option>
              <option value="incomplete">Incomplete (Missing Models)</option>
              <option value="unknown">Unknown</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-zinc-400 mb-0.5">Rejected / Archived</label>
            <select
              value={`${filters.rejectedMode}:${filters.archivedMode}`}
              onChange={(e) => {
                const [rej, arch] = e.target.value.split(':') as any[];
                onChange({ ...filters, rejectedMode: rej, archivedMode: arch });
              }}
              className="w-full px-2 py-1.5 bg-zinc-900 border border-zinc-800 rounded text-zinc-200"
            >
              <option value="exclude:exclude">Standard Library (Hide Rejected/Archived)</option>
              <option value="only:exclude">Rejected Only</option>
              <option value="exclude:only">Archived Only</option>
              <option value="include:include">Show Everything</option>
            </select>
          </div>
          <div className="col-span-2">
            <label className="block text-[11px] text-zinc-400 mb-0.5">Civitai Share Status</label>
            <select
              value={filters.civitaiShareMode || ''}
              onChange={(e) => onChange({ ...filters, civitaiShareMode: e.target.value as any })}
              className="w-full px-2 py-1.5 bg-zinc-900 border border-zinc-800 rounded text-zinc-200"
            >
              <option value="">All Images (Shared & Unshared)</option>
              <option value="shared">Shared on Civitai (Draft, Scheduled, or Published)</option>
              <option value="draft">Civitai Drafts Only</option>
              <option value="scheduled">Scheduled on Civitai</option>
              <option value="published">Published on Civitai</option>
              <option value="has_activity">Has Civitai Likes or Comments</option>
              <option value="unseen_activity">New Civitai Activity</option>
            </select>
          </div>
        </div>

        {/* Tags */}
        {tags.length > 0 && (
          <div className="pt-1">
            <span className="block text-[11px] text-zinc-400 mb-1">Tags</span>
            <div className="flex flex-wrap gap-1.5">
              {tags.map((t) => {
                const active = filters.tagIds.includes(t.id);
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => toggleTag(t.id)}
                    className={`px-2 py-0.5 rounded border text-[11px] transition-colors cursor-pointer ${
                      active
                        ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200'
                        : 'bg-zinc-900 border-zinc-800 text-zinc-300'
                    }`}
                  >
                    #{t.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </>
  );
};
