import React, { useEffect, useRef, useState } from 'react';
import { Check, FolderPlus, Pencil, Settings2, Trash2, X } from 'lucide-react';
import { api } from '../../api/client.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

interface CollectionItem {
  id: number;
  name: string;
  imageCount: number;
}

interface CollectionManagePopoverProps {
  collections: CollectionItem[];
  activeCollectionId: number | null;
  onSelectCollection: (collectionId: number | null) => void;
  onCollectionsChanged: () => Promise<void> | void;
}

/**
 * Compact popover anchored beside the Gallery Collection filter for creating,
 * renaming, and deleting collections without leaving the gallery.
 */
export const CollectionManagePopover: React.FC<CollectionManagePopoverProps> = ({
  collections,
  activeCollectionId,
  onSelectCollection,
  onCollectionsChanged,
}) => {
  const [open, setOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setEditingId(null);
        setConfirmDeleteId(null);
        setError(null);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed || isBusy) return;
    setIsBusy(true);
    setError(null);
    try {
      await api.createCollection(trimmed);
      setNewName('');
      await onCollectionsChanged();
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to create collection.'));
    } finally {
      setIsBusy(false);
    }
  };

  const handleRename = async (id: number) => {
    const trimmed = editingName.trim();
    if (!trimmed || isBusy) return;
    setIsBusy(true);
    setError(null);
    try {
      await api.renameCollection(id, trimmed);
      setEditingId(null);
      setEditingName('');
      await onCollectionsChanged();
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to rename collection.'));
    } finally {
      setIsBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    if (isBusy) return;
    setIsBusy(true);
    setError(null);
    try {
      await api.deleteCollection(id);
      setConfirmDeleteId(null);
      if (activeCollectionId === id) {
        onSelectCollection(null);
      }
      await onCollectionsChanged();
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to delete collection.'));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 text-[11px] text-indigo-400 hover:text-indigo-300 cursor-pointer"
        title="Create, rename, or delete collections"
      >
        <Settings2 className="w-3 h-3" />
        <span>Manage</span>
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1.5 z-50 w-72 rounded-xl border border-zinc-700/90 bg-zinc-950 shadow-2xl shadow-black/70 p-3 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-display font-semibold text-zinc-200">Collections</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
              aria-label="Close collections manager"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Inline Create */}
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleCreate();
                }
              }}
              placeholder="New collection name..."
              maxLength={80}
              className="flex-1 min-w-0 px-2 py-1 bg-zinc-900 border border-zinc-800 rounded text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-indigo-500"
            />
            <button
              type="button"
              disabled={!newName.trim() || isBusy}
              onClick={() => void handleCreate()}
              className="inline-flex items-center gap-1 px-2 py-1 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white rounded cursor-pointer disabled:cursor-not-allowed shrink-0"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>Add</span>
            </button>
          </div>

          {error && <p className="text-[11px] text-rose-400">{error}</p>}

          {/* Existing Collections List */}
          {collections.length === 0 ? (
            <p className="text-[11px] text-zinc-500 py-1">
              No collections yet. Create one above to start curating photos.
            </p>
          ) : (
            <div className="max-h-52 overflow-y-auto divide-y divide-zinc-800/70 -mx-1 px-1">
              {collections.map((col) => {
                const isEditing = editingId === col.id;
                const isConfirmingDelete = confirmDeleteId === col.id;
                const isActive = activeCollectionId === col.id;

                return (
                  <div key={col.id} className="py-1.5 flex items-center justify-between gap-1.5">
                    {isEditing ? (
                      <div className="flex-1 flex items-center gap-1 min-w-0">
                        <input
                          type="text"
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleRename(col.id);
                            } else if (e.key === 'Escape') {
                              setEditingId(null);
                            }
                          }}
                          autoFocus
                          maxLength={80}
                          className="flex-1 min-w-0 px-1.5 py-0.5 bg-zinc-900 border border-indigo-500 rounded text-zinc-100"
                        />
                        <button
                          type="button"
                          disabled={!editingName.trim() || isBusy}
                          onClick={() => void handleRename(col.id)}
                          className="p-1 text-emerald-400 hover:text-emerald-300 cursor-pointer"
                          title="Save name"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="p-1 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                          title="Cancel"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectCollection(isActive ? null : col.id);
                            setOpen(false);
                          }}
                          className={`flex-1 min-w-0 text-left truncate cursor-pointer ${
                            isActive
                              ? 'text-indigo-300 font-medium'
                              : 'text-zinc-200 hover:text-indigo-300'
                          }`}
                          title={`Filter gallery by "${col.name}"`}
                        >
                          {col.name}{' '}
                          <span className="text-zinc-500 font-mono text-[10px]">
                            ({col.imageCount})
                          </span>
                        </button>
                        <div className="flex items-center gap-0.5 shrink-0">
                          {isConfirmingDelete ? (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDelete(col.id)}
                                className="px-1.5 py-0.5 rounded bg-rose-600/80 hover:bg-rose-500 text-white text-[10px] cursor-pointer"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="p-1 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                                title="Cancel"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteId(null);
                                  setEditingId(col.id);
                                  setEditingName(col.name);
                                }}
                                className="p-1 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                                title="Rename collection"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(null);
                                  setConfirmDeleteId(col.id);
                                }}
                                className="p-1 text-zinc-500 hover:text-rose-400 cursor-pointer"
                                title="Delete collection"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
