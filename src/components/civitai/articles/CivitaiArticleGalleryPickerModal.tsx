import React, { useCallback, useEffect, useState } from 'react';
import { Image as ImageIcon, Loader2, X } from 'lucide-react';
import { api } from '../../../api/client.ts';
import type { CharacterProfile, ImageRecord } from '../../../shared/types.ts';
import { INITIAL_FILTERS } from '../../../hooks/useWorkspaceData.ts';
import { getErrorMessage, isAbortError } from '../../../shared/errorUtils.ts';

const PAGE_SIZE = 30;

interface CivitaiArticleGalleryPickerModalProps {
  mode: 'cover' | 'inline';
  characters: CharacterProfile[];
  onSelect: (image: ImageRecord) => void;
  onClose: () => void;
}

/**
 * Modal for picking a local Couchy gallery image either as an article cover
 * or to upload and insert inline into the article body.
 */
export const CivitaiArticleGalleryPickerModal: React.FC<CivitaiArticleGalleryPickerModalProps> = ({
  mode,
  characters,
  onSelect,
  onClose,
}) => {
  const [selectedCharId, setSelectedCharId] = useState<number | null>(null);
  const [images, setImages] = useState<ImageRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchPage = useCallback(
    async (charId: number | null, targetPage: number, append: boolean, signal?: AbortSignal) => {
      setIsLoading(true);
      setError(null);
      try {
        const res = await api.queryImages(
          {
            ...INITIAL_FILTERS,
            characterIds: charId ? [charId] : [],
            page: targetPage,
            pageSize: PAGE_SIZE,
          },
          { signal }
        );
        setImages((prev) => (append ? [...prev, ...res.items] : res.items));
        setTotal(res.total);
        setPage(targetPage);
      } catch (err: unknown) {
        if (isAbortError(err)) return;
        setError(getErrorMessage(err, 'Failed to load gallery images.'));
      } finally {
        setIsLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchPage(selectedCharId, 1, false, controller.signal);
    return () => controller.abort();
  }, [selectedCharId, fetchPage]);

  // Close cleanly on Escape key
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[82vh] flex flex-col rounded-xl bg-zinc-900 border border-zinc-800 shadow-2xl overflow-hidden text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-zinc-800 bg-zinc-950/70 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ImageIcon className="w-4 h-4 text-indigo-400 shrink-0" />
            <div>
              <h3 className="text-sm font-display font-semibold text-zinc-100">
                {mode === 'cover' ? 'Choose Article Cover Image' : 'Insert Gallery Image into Article'}
              </h3>
              <p className="text-[11px] text-zinc-400">
                {mode === 'cover'
                  ? 'Select a local gallery image to upload as your Civitai article cover.'
                  : 'Selected image will be uploaded to Civitai and inserted at your cursor.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {characters.length > 0 && (
              <select
                value={selectedCharId ? String(selectedCharId) : ''}
                onChange={(e) => setSelectedCharId(e.target.value ? Number(e.target.value) : null)}
                className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 focus:border-indigo-500 focus:outline-none text-xs text-zinc-200"
              >
                <option value="">All Gallery Images</option>
                {characters.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={onClose}
              title="Close"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Grid Body */}
        <div className="flex-1 overflow-y-auto p-4">
          {error ? (
            <div className="px-3.5 py-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200">
              {error}
            </div>
          ) : isLoading && images.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-12 text-zinc-400">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
              <span>Loading gallery…</span>
            </div>
          ) : images.length === 0 ? (
            <div className="py-12 text-center text-zinc-500">
              No gallery images found for this filter.
            </div>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 gap-2.5">
              {images.map((img) => (
                <button
                  key={img.id}
                  type="button"
                  onClick={() => onSelect(img)}
                  title={`${img.filename} (${img.width ?? '?'}×${img.height ?? '?'})`}
                  className="group relative aspect-[3/4] rounded-lg overflow-hidden border border-zinc-800 hover:border-indigo-400 bg-zinc-950 transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <img
                    src={img.thumbnailUrl || `/api/images/${img.id}/thumbnail`}
                    alt={img.filename}
                    loading="lazy"
                    className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform"
                  />
                  <div className="absolute inset-x-0 bottom-0 px-1.5 py-1 bg-gradient-to-t from-black/85 via-black/45 to-transparent opacity-0 group-hover:opacity-100 transition-opacity text-left">
                    <div className="text-[10px] text-zinc-100 truncate">{img.filename}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-zinc-800 bg-zinc-950/70 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
          <span className="font-mono tabular-nums">
            Showing {images.length.toLocaleString()} of {total.toLocaleString()}
          </span>
          <div className="flex items-center gap-2">
            {images.length < total && (
              <button
                type="button"
                disabled={isLoading}
                onClick={() => void fetchPage(selectedCharId, page + 1, true)}
                className="px-3 py-1 rounded-lg bg-zinc-900 border border-zinc-700 hover:border-zinc-600 text-zinc-200 cursor-pointer disabled:opacity-50"
              >
                {isLoading ? 'Loading…' : 'Load More'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
