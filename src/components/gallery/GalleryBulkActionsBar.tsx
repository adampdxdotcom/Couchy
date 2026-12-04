import React, { useState } from 'react';
import {
  Archive,
  Download,
  FolderPlus,
  Heart,
  Star,
  Tag,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type { CharacterProfile } from '../../shared/types.ts';

export interface GalleryBulkActionsBarProps {
  selectedCount: number;
  characters: CharacterProfile[];
  collections: { id: number; name: string }[];
  onBulkAction: (payload: any) => Promise<void>;
  onExportSelectedZip: () => void;
  onClearSelection: () => void;
}

/**
 * Floating bulk-action toolbar rendered above the gallery grid when one or more images are selected.
 */
export const GalleryBulkActionsBar: React.FC<GalleryBulkActionsBarProps> = ({
  selectedCount,
  characters,
  collections,
  onBulkAction,
  onExportSelectedZip,
  onClearSelection,
}) => {
  const [bulkTagInput, setBulkTagInput] = useState('');
  const [bulkCharId, setBulkCharId] = useState('');
  const [bulkColId, setBulkColId] = useState('');

  if (selectedCount <= 0) return null;

  return (
    <div className="bg-zinc-900 border border-indigo-500/50 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3 shadow-lg">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span className="font-medium text-indigo-300 font-mono tabular-nums">
          {selectedCount} Selected
        </span>

        {/* Bulk Star Rating */}
        <div className="flex items-center gap-1 border-l border-zinc-800 pl-3">
          {[1, 2, 3, 4, 5].map((star) => (
            <button
              key={star}
              type="button"
              onClick={() => onBulkAction({ rating: star })}
              className="p-1 text-zinc-400 hover:text-amber-400 cursor-pointer"
              title={`Rate ${star} Stars`}
            >
              <Star className="w-3.5 h-3.5" />
            </button>
          ))}
        </div>

        {/* Bulk Favorite / Archive / Reject */}
        <button
          type="button"
          onClick={() => onBulkAction({ isFavorite: true })}
          className="inline-flex items-center gap-1 px-2.5 py-1 bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 rounded cursor-pointer"
        >
          <Heart className="w-3.5 h-3.5 text-rose-400" />
          <span>Favorite</span>
        </button>
        <button
          type="button"
          onClick={() => onBulkAction({ isArchived: true })}
          className="inline-flex items-center gap-1 px-2.5 py-1 bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 rounded cursor-pointer"
        >
          <Archive className="w-3.5 h-3.5" />
          <span>Archive</span>
        </button>
        <button
          type="button"
          onClick={() => onBulkAction({ isRejected: true })}
          className="inline-flex items-center gap-1 px-2.5 py-1 bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-rose-300 rounded cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>Reject</span>
        </button>

        {/* Bulk Add Tag */}
        <div className="flex items-center gap-1 border-l border-zinc-800 pl-3">
          <Tag className="w-3.5 h-3.5 text-zinc-400" />
          <input
            type="text"
            value={bulkTagInput}
            onChange={(e) => setBulkTagInput(e.target.value)}
            placeholder="Add tag..."
            className="w-24 px-2 py-1 bg-zinc-950 border border-zinc-800 rounded text-zinc-200"
          />
          <button
            type="button"
            onClick={() => {
              if (bulkTagInput.trim()) {
                onBulkAction({ addTagName: bulkTagInput.trim() });
                setBulkTagInput('');
              }
            }}
            className="px-2 py-1 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded cursor-pointer"
          >
            Apply
          </button>
        </div>

        {/* Bulk Assign Character */}
        {characters.length > 0 && (
          <div className="flex items-center gap-1 border-l border-zinc-800 pl-3">
            <UserPlus className="w-3.5 h-3.5 text-zinc-400" />
            <select
              value={bulkCharId}
              onChange={(e) => setBulkCharId(e.target.value)}
              className="px-2 py-1 bg-zinc-950 border border-zinc-800 rounded text-zinc-200"
            >
              <option value="">Assign Character...</option>
              {characters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                if (bulkCharId) {
                  onBulkAction({ addCharacterId: Number(bulkCharId) });
                  setBulkCharId('');
                }
              }}
              className="px-2 py-1 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded cursor-pointer"
            >
              Assign
            </button>
          </div>
        )}

        {/* Bulk Assign Collection */}
        {collections.length > 0 && (
          <div className="flex items-center gap-1 border-l border-zinc-800 pl-3">
            <FolderPlus className="w-3.5 h-3.5 text-zinc-400" />
            <select
              value={bulkColId}
              onChange={(e) => setBulkColId(e.target.value)}
              className="px-2 py-1 bg-zinc-950 border border-zinc-800 rounded text-zinc-200"
            >
              <option value="">Add to Collection...</option>
              {collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                if (bulkColId) {
                  onBulkAction({ addCollectionId: Number(bulkColId) });
                  setBulkColId('');
                }
              }}
              className="px-2 py-1 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded cursor-pointer"
            >
              Add
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onExportSelectedZip}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Download Selected (.ZIP)</span>
        </button>
        <button
          type="button"
          onClick={onClearSelection}
          className="px-2.5 py-1.5 text-xs text-zinc-400 hover:text-zinc-200 cursor-pointer"
        >
          Clear
        </button>
      </div>
    </div>
  );
};
