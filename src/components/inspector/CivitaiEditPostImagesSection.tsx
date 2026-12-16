import React, { useState } from 'react';
import { ArrowLeft, ArrowRight, ImagePlus, RotateCcw, Trash2, X } from 'lucide-react';
import { CivitaiCustomSetPicker } from './CivitaiCustomSetPicker.tsx';
import { CivitaiNsfwRatingBadge } from '../civitai/CivitaiNsfwRatingBadge.tsx';
import type { CivitaiCustomSetItem } from './CivitaiCustomSetSelectedTray.tsx';
import type { CivitaiPostEditImage } from '../../shared/apiTypes.ts';

export type EditablePostPhotoItem =
  | { kind: 'remote'; key: string; remote: CivitaiPostEditImage }
  | { kind: 'local'; key: string; local: CivitaiCustomSetItem };

interface CivitaiEditPostImagesSectionProps {
  items: EditablePostPhotoItem[];
  removedRemotes: CivitaiPostEditImage[];
  maxImages: number;
  defaultCharacterId: number | null;
  disabled?: boolean;
  onMoveItem: (key: string, direction: -1 | 1) => void;
  onRemoveItem: (item: EditablePostPhotoItem) => void;
  onRestoreRemote: (remoteImageId: number) => void;
  onToggleLocalAdd: (item: CivitaiCustomSetItem) => void;
  onAddLocalItems: (items: CivitaiCustomSetItem[]) => void;
  onRemoveLocalIds: (localIds: number[]) => void;
}

/**
 * Unified photo manager for editing an existing Civitai post: shows remote + newly queued photos
 * in reading order (#1 Cover first), supports reordering, removal with Undo, and inline gallery picking.
 */
export const CivitaiEditPostImagesSection: React.FC<CivitaiEditPostImagesSectionProps> = ({
  items,
  removedRemotes,
  maxImages,
  defaultCharacterId,
  disabled = false,
  onMoveItem,
  onRemoveItem,
  onRestoreRemote,
  onToggleLocalAdd,
  onAddLocalItems,
  onRemoveLocalIds,
}) => {
  const [showGalleryPicker, setShowGalleryPicker] = useState(false);

  const queuedLocals = items
    .filter((i): i is Extract<EditablePostPhotoItem, { kind: 'local' }> => i.kind === 'local')
    .map((i) => i.local);

  const keptRemoteCount = items.filter((i) => i.kind === 'remote').length;
  const remainingAddSlots = Math.max(0, maxImages - keptRemoteCount);
  const alreadyIncludedLocalIds = items
    .filter((i): i is Extract<EditablePostPhotoItem, { kind: 'remote' }> => i.kind === 'remote')
    .map((i) => i.remote.localImageId)
    .filter((id): id is number => typeof id === 'number' && id > 0);

  return (
    <div className="space-y-3 pb-4 border-b border-zinc-800/80">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-semibold text-zinc-200 font-mono tabular-nums">
            Post Photos ({items.length}/{maxImages})
          </span>
          <span className="text-[11px] text-zinc-500 hidden sm:inline">
            · #1 is the Civitai cover image
          </span>
        </div>

        <button
          type="button"
          disabled={disabled || (items.length >= maxImages && !showGalleryPicker)}
          onClick={() => setShowGalleryPicker((v) => !v)}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-40 ${
            showGalleryPicker
              ? 'bg-indigo-600 border-indigo-500 text-white'
              : 'bg-zinc-950 border-zinc-800 hover:border-indigo-500/60 text-indigo-300'
          }`}
        >
          <ImagePlus className="w-3.5 h-3.5" />
          <span>{showGalleryPicker ? 'Hide Gallery Picker' : 'Add Photos from Gallery'}</span>
        </button>
      </div>

      {/* Active ordered photo grid (Remote + Queued New) */}
      <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2.5 max-h-64 overflow-y-auto pr-0.5">
        {items.map((item, idx) => {
          const isRemote = item.kind === 'remote';
          const thumbSrc = isRemote
            ? item.remote.localImageId
              ? `/api/images/${item.remote.localImageId}/thumbnail`
              : item.remote.url
            : item.local.thumbnailUrl;
          const label = isRemote
            ? item.remote.name || `Image #${item.remote.id}`
            : item.local.filename;
          const dims = isRemote
            ? item.remote.width && item.remote.height
              ? `${item.remote.width}×${item.remote.height}`
              : null
            : `${item.local.width}×${item.local.height}`;
          const canRemove = items.length > 1;

          return (
            <div
              key={item.key}
              className={`rounded-lg overflow-hidden border flex flex-col bg-zinc-900 ${
                isRemote ? 'border-zinc-700/90' : 'border-indigo-500/70'
              }`}
            >
              <div className="relative aspect-square w-full bg-zinc-950 overflow-hidden">
                <img
                  src={thumbSrc}
                  alt={label}
                  loading="lazy"
                  className="w-full h-full object-cover"
                />
                <span
                  className={`absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums font-semibold ${
                    idx === 0
                      ? 'bg-rose-600/90 text-white'
                      : 'bg-zinc-950/85 text-zinc-200'
                  }`}
                >
                  {idx === 0 ? '#1 Cover' : `#${idx + 1}`}
                </span>

                <span
                  className={`absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded text-[9px] font-medium border ${
                    isRemote
                      ? 'bg-zinc-950/90 border-zinc-700 text-zinc-300'
                      : 'bg-indigo-600/95 border-indigo-400 text-white'
                  }`}
                >
                  {isRemote ? 'On Civitai' : 'New'}
                </span>

                {isRemote && (
                  <CivitaiNsfwRatingBadge
                    nsfwLevel={item.remote.nsfwLevel}
                    ingestion={item.remote.ingestion}
                    blockedFor={item.remote.blockedFor}
                    variant="overlay"
                    className="absolute bottom-1.5 right-1.5"
                  />
                )}

                <button
                  type="button"
                  disabled={disabled || !canRemove}
                  onClick={() => onRemoveItem(item)}
                  title={
                    !canRemove
                      ? 'A Civitai post must keep at least 1 photo'
                      : isRemote
                      ? 'Remove photo from Civitai post on save'
                      : 'Remove queued photo'
                  }
                  aria-label={`Remove ${label}`}
                  className="absolute top-1.5 right-1.5 w-5 h-5 rounded bg-zinc-950/85 text-zinc-300 hover:text-white hover:bg-rose-600 flex items-center justify-center cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  {isRemote ? <Trash2 className="w-3 h-3" /> : <X className="w-3 h-3" />}
                </button>
              </div>

              <div className="px-2 py-1.5 bg-zinc-950 border-t border-zinc-800/80 space-y-1">
                <div className="text-[10px] font-mono text-zinc-300 truncate" title={label}>
                  {label}
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-mono tabular-nums text-zinc-500">
                    {dims || '—'}
                  </span>
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      disabled={disabled || idx === 0}
                      onClick={() => onMoveItem(item.key, -1)}
                      aria-label="Move earlier"
                      className="p-0.5 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 disabled:opacity-25 cursor-pointer disabled:cursor-default"
                    >
                      <ArrowLeft className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled || idx === items.length - 1}
                      onClick={() => onMoveItem(item.key, 1)}
                      aria-label="Move later"
                      className="p-0.5 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 disabled:opacity-25 cursor-pointer disabled:cursor-default"
                    >
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Undoable Pending Remote Removals */}
      {removedRemotes.length > 0 && (
        <div className="rounded-lg border border-rose-500/35 bg-rose-950/20 px-3 py-2 space-y-1.5">
          <div className="text-[11px] font-medium text-rose-200">
            Marked for removal from Civitai on Save ({removedRemotes.length} — local files stay untouched):
          </div>
          <div className="flex flex-wrap gap-1.5">
            {removedRemotes.map((rem) => (
              <span
                key={rem.id}
                className="inline-flex items-center gap-1.5 pl-1 pr-2 py-0.5 rounded-md bg-zinc-950 border border-rose-500/35 text-[11px] text-zinc-300"
              >
                <img
                  src={rem.localImageId ? `/api/images/${rem.localImageId}/thumbnail` : rem.url}
                  alt={rem.name || `Image #${rem.id}`}
                  className="w-4 h-4 rounded object-cover"
                />
                <span className="max-w-[140px] truncate font-mono text-[10px]">
                  {rem.name || `#${rem.id}`}
                </span>
                <button
                  type="button"
                  disabled={disabled || items.length >= maxImages}
                  onClick={() => onRestoreRemote(rem.id)}
                  className="inline-flex items-center gap-0.5 text-indigo-300 hover:text-indigo-200 cursor-pointer disabled:opacity-40"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Undo</span>
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Embedded Mini-Gallery + Stack Drill-Down Picker */}
      {showGalleryPicker && (
        <div className="space-y-1.5">
          <div className="text-[11px] text-zinc-400">
            Click standalone photos or open any stack to append up to{' '}
            <span className="font-mono text-zinc-200">{remainingAddSlots}</span> photo
            {remainingAddSlots === 1 ? '' : 's'} to this post:
          </div>
          <CivitaiCustomSetPicker
            selectedItems={queuedLocals}
            defaultCharacterId={defaultCharacterId}
            disabled={disabled}
            maxItems={remainingAddSlots}
            hideSelectedTray
            alreadyIncludedIds={alreadyIncludedLocalIds}
            onToggleItem={onToggleLocalAdd}
            onAddItems={onAddLocalItems}
            onRemoveIds={onRemoveLocalIds}
            onMoveItem={() => {}}
            onClearAll={() => onRemoveLocalIds(queuedLocals.map((i) => i.imageId))}
          />
        </div>
      )}
    </div>
  );
};
