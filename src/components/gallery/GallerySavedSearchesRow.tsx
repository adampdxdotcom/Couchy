import React, { useState } from 'react';
import { BookmarkPlus } from 'lucide-react';
import type { SavedSearchPreset } from '../../shared/types.ts';

interface GallerySavedSearchesRowProps {
  savedSearches: SavedSearchPreset[];
  onApplyPreset: (preset: SavedSearchPreset) => void;
  onSaveSearch: (name: string) => void;
  onDeleteSavedSearch: (id: number) => void;
}

/**
 * Saved search presets bar with one-click apply, delete, and inline save input.
 */
export const GallerySavedSearchesRow: React.FC<GallerySavedSearchesRowProps> = ({
  savedSearches,
  onApplyPreset,
  onSaveSearch,
  onDeleteSavedSearch,
}) => {
  const [newPresetName, setNewPresetName] = useState('');
  const [showPresetInput, setShowPresetInput] = useState(false);

  return (
    <div className="lg:col-span-12 flex flex-wrap items-center justify-between gap-2 pt-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-zinc-400 font-medium">Saved Searches:</span>
        {savedSearches.length === 0 ? (
          <span className="text-zinc-500">None saved</span>
        ) : (
          savedSearches.map((preset) => (
            <div
              key={preset.id}
              className="inline-flex items-center bg-zinc-950 border border-zinc-800 rounded-md overflow-hidden"
            >
              <button
                type="button"
                onClick={() => onApplyPreset(preset)}
                className="px-2.5 py-1 text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                {preset.name}
              </button>
              <button
                type="button"
                onClick={() => onDeleteSavedSearch(preset.id)}
                className="px-1.5 py-1 text-zinc-500 hover:text-rose-400 hover:bg-zinc-800 transition-colors cursor-pointer"
                title="Delete Saved Search"
              >
                ×
              </button>
            </div>
          ))
        )}
      </div>

      <div className="flex items-center gap-2">
        {showPresetInput ? (
          <>
            <input
              type="text"
              value={newPresetName}
              onChange={(e) => setNewPresetName(e.target.value)}
              placeholder="Preset name..."
              className="px-2.5 py-1 bg-zinc-950 border border-zinc-800 rounded text-zinc-100"
            />
            <button
              type="button"
              onClick={() => {
                if (newPresetName.trim()) {
                  onSaveSearch(newPresetName.trim());
                  setNewPresetName('');
                  setShowPresetInput(false);
                }
              }}
              className="px-2.5 py-1 bg-indigo-600 text-white rounded hover:bg-indigo-500 cursor-pointer"
            >
              Save
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setShowPresetInput(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1 bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 rounded cursor-pointer"
          >
            <BookmarkPlus className="w-3.5 h-3.5" />
            <span>Save Current Filter</span>
          </button>
        )}
      </div>
    </div>
  );
};
