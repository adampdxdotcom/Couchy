import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Image as ImageIcon, Loader2, X } from 'lucide-react';
import { api } from '../../api/client.ts';
import type { ImageRecord } from '../../shared/types.ts';
import type { CivitaiShareUploadMode } from '../../shared/apiTypes.ts';
import type { CivitaiLocalLoraUploadCandidate } from '../../shared/civitaiUploadTypes.ts';
import { INITIAL_FILTERS } from '../../hooks/useWorkspaceData.ts';

type ImageSourceScope = 'character' | 'lora' | 'favorites' | 'all';

const MAX_SAMPLE_IMAGES = 20;
const PAGE_SIZE = 30;

interface CivitaiSampleImagePickerProps {
  selectedLora: CivitaiLocalLoraUploadCandidate | null;
  selectedImageIds: number[];
  samplePostTitle: string;
  sampleImageUploadMode: CivitaiShareUploadMode;
  disabled?: boolean;
  onChangeSelectedIds: (ids: number[]) => void;
  onChangePostTitle: (title: string) => void;
  onChangeUploadMode: (mode: CivitaiShareUploadMode) => void;
}

/**
 * Lets the user choose up to 20 ordered sample images (cover-first) from the selected
 * LoRA's linked character gallery, LoRA gallery, favorites, or recent workspace images.
 */
export const CivitaiSampleImagePicker: React.FC<CivitaiSampleImagePickerProps> = ({
  selectedLora,
  selectedImageIds,
  samplePostTitle,
  sampleImageUploadMode,
  disabled = false,
  onChangeSelectedIds,
  onChangePostTitle,
  onChangeUploadMode,
}) => {
  const hasCharacter = Boolean(selectedLora?.linkedCharacter?.id);
  const hasLoraFilename = Boolean(selectedLora?.filename);

  const [scope, setScope] = useState<ImageSourceScope>(
    hasCharacter ? 'character' : hasLoraFilename ? 'lora' : 'all'
  );
  const [images, setImages] = useState<ImageRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Switch default gallery scope whenever a different LoRA is chosen
  useEffect(() => {
    if (selectedLora?.linkedCharacter?.id) {
      setScope('character');
    } else if (selectedLora?.filename) {
      setScope('lora');
    } else {
      setScope('all');
    }
  }, [selectedLora?.modelId, selectedLora?.linkedCharacter?.id, selectedLora?.filename]);

  const fetchGalleryPage = useCallback(
    async (targetPage: number, append: boolean, signal?: AbortSignal) => {
      setIsLoading(true);
      setError(null);
      try {
        const filters: Partial<typeof INITIAL_FILTERS> & { page: number; pageSize: number } = {
          ...INITIAL_FILTERS,
          page: targetPage,
          pageSize: PAGE_SIZE,
        };

        if (scope === 'character' && selectedLora?.linkedCharacter?.id) {
          filters.characterIds = [selectedLora.linkedCharacter.id];
        } else if (scope === 'lora' && selectedLora?.filename) {
          filters.loras = [selectedLora.filename];
        } else if (scope === 'favorites') {
          filters.favoritesOnly = true;
        }

        const res = await api.queryImages(filters, { signal });
        setImages((prev) => (append ? [...prev, ...res.items] : res.items));
        setTotal(res.total);
        setPage(targetPage);
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        setError(err?.message || 'Failed to load gallery images.');
      } finally {
        setIsLoading(false);
      }
    },
    [scope, selectedLora?.linkedCharacter?.id, selectedLora?.filename]
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchGalleryPage(1, false, controller.signal);
    return () => controller.abort();
  }, [fetchGalleryPage]);

  const toggleImage = (imageId: number) => {
    if (disabled) return;
    if (selectedImageIds.includes(imageId)) {
      onChangeSelectedIds(selectedImageIds.filter((id) => id !== imageId));
      return;
    }
    if (selectedImageIds.length >= MAX_SAMPLE_IMAGES) return;
    onChangeSelectedIds([...selectedImageIds, imageId]);
  };

  const moveImage = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (disabled || target < 0 || target >= selectedImageIds.length) return;
    const next = [...selectedImageIds];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onChangeSelectedIds(next);
  };

  const availableScopes: { id: ImageSourceScope; label: string; enabled: boolean }[] = [
    {
      id: 'character',
      label: selectedLora?.linkedCharacter?.name
        ? `${selectedLora.linkedCharacter.name} Gallery`
        : 'Character Gallery',
      enabled: hasCharacter,
    },
    { id: 'lora', label: 'Uses This LoRA', enabled: hasLoraFilename },
    { id: 'favorites', label: 'Favorites', enabled: true },
    { id: 'all', label: 'All Gallery', enabled: true },
  ];

  return (
    <div className="space-y-3">
      {/* Header & scope switch */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ImageIcon className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          <span className="text-xs font-medium text-zinc-200">
            Sample Images for Initial Post
          </span>
          <span className="font-mono tabular-nums text-[11px] text-zinc-400">
            {selectedImageIds.length} / {MAX_SAMPLE_IMAGES}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {availableScopes
            .filter((item) => item.enabled)
            .map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={disabled}
                onClick={() => setScope(item.id)}
                className={`px-2.5 py-1 rounded-md text-[11px] transition-colors cursor-pointer whitespace-nowrap ${
                  scope === item.id
                    ? 'bg-zinc-800 text-zinc-100 font-medium border border-zinc-700'
                    : 'bg-zinc-950 text-zinc-400 hover:text-zinc-200 border border-zinc-800/80'
                }`}
              >
                {item.label}
              </button>
            ))}
        </div>
      </div>

      {/* Selected ordered strip (cover-first) */}
      {selectedImageIds.length > 0 && (
        <div className="p-2.5 rounded-lg bg-zinc-950 border border-zinc-800 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
            <span>
              Selected order <span className="text-zinc-500">(#1 is the cover image)</span>
            </span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChangeSelectedIds([])}
              className="text-zinc-400 hover:text-rose-300 cursor-pointer disabled:opacity-50"
            >
              Clear selection
            </button>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {selectedImageIds.map((imgId, idx) => (
              <div
                key={imgId}
                className="relative group w-16 shrink-0 rounded-lg overflow-hidden border border-zinc-700 bg-zinc-900"
              >
                <img
                  src={`/api/images/${imgId}/thumb`}
                  alt={`Sample #${idx + 1}`}
                  className="w-16 h-20 object-cover block"
                />
                <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-zinc-950/85 font-mono text-[10px] font-semibold text-zinc-100 tabular-nums">
                  {idx === 0 ? 'Cover' : idx + 1}
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => toggleImage(imgId)}
                  title="Remove sample image"
                  className="absolute top-1 right-1 p-0.5 rounded bg-zinc-950/85 text-zinc-300 hover:text-rose-300 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
                <div className="flex items-center justify-between bg-zinc-950/90 px-1 py-0.5 border-t border-zinc-800">
                  <button
                    type="button"
                    disabled={disabled || idx === 0}
                    onClick={() => moveImage(idx, -1)}
                    title="Move earlier"
                    className="text-zinc-400 hover:text-zinc-100 disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowLeft className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    disabled={disabled || idx === selectedImageIds.length - 1}
                    onClick={() => moveImage(idx, 1)}
                    title="Move later"
                    className="text-zinc-400 hover:text-zinc-100 disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Post title & upload format */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-zinc-800/80">
            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">
                Sample Post Title <span className="text-zinc-500">(optional)</span>
              </label>
              <input
                type="text"
                disabled={disabled}
                value={samplePostTitle}
                onChange={(e) => onChangePostTitle(e.target.value)}
                placeholder="Defaults to model + version name"
                className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500"
              />
            </div>

            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">
                Image Upload Format
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onChangeUploadMode('jpeg_exif')}
                  className={`px-2.5 py-1.5 rounded-lg border text-[11px] cursor-pointer transition-colors ${
                    sampleImageUploadMode === 'jpeg_exif'
                      ? 'bg-indigo-600/20 border-indigo-500/60 text-indigo-200 font-medium'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  JPEG + EXIF
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onChangeUploadMode('original_png')}
                  className={`px-2.5 py-1.5 rounded-lg border text-[11px] cursor-pointer transition-colors ${
                    sampleImageUploadMode === 'original_png'
                      ? 'bg-indigo-600/20 border-indigo-500/60 text-indigo-200 font-medium'
                      : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Original PNG
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Gallery thumbnail grid */}
      {error ? (
        <div className="px-3 py-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200">
          {error}
        </div>
      ) : isLoading && images.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-8 rounded-lg bg-zinc-950 border border-zinc-800/80 text-zinc-400">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
          <span>Loading gallery thumbnails…</span>
        </div>
      ) : images.length === 0 ? (
        <div className="py-6 px-4 text-center rounded-lg bg-zinc-950 border border-zinc-800/80 text-zinc-500">
          No images found in this view. Try switching to <strong className="text-zinc-300 font-medium">All Gallery</strong> or upload without sample images first.
        </div>
      ) : (
        <div className="space-y-2">
          <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-10 gap-2 max-h-64 overflow-y-auto p-2 rounded-lg bg-zinc-950 border border-zinc-800/80">
            {images.map((img) => {
              const selectedIdx = selectedImageIds.indexOf(img.id);
              const isSelected = selectedIdx !== -1;
              const atLimit = !isSelected && selectedImageIds.length >= MAX_SAMPLE_IMAGES;
              return (
                <button
                  key={img.id}
                  type="button"
                  disabled={disabled || atLimit}
                  onClick={() => toggleImage(img.id)}
                  title={`${img.filename} (${img.width ?? '?'}×${img.height ?? '?'})`}
                  className={`relative aspect-[3/4] rounded-lg overflow-hidden border transition-all cursor-pointer disabled:cursor-not-allowed ${
                    isSelected
                      ? 'border-indigo-400 ring-2 ring-indigo-500/50'
                      : 'border-zinc-800 hover:border-zinc-600'
                  } ${atLimit ? 'opacity-40' : ''}`}
                >
                  <img
                    src={`/api/images/${img.id}/thumb`}
                    alt={img.filename}
                    loading="lazy"
                    className="w-full h-full object-cover"
                  />
                  {isSelected && (
                    <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-indigo-600 text-white font-mono text-[10px] font-semibold tabular-nums shadow">
                      {selectedIdx + 1}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {images.length < total && (
            <div className="flex items-center justify-between text-[11px] text-zinc-500">
              <span className="font-mono tabular-nums">
                Showing {images.length} of {total.toLocaleString()}
              </span>
              <button
                type="button"
                disabled={isLoading || disabled}
                onClick={() => void fetchGalleryPage(page + 1, true)}
                className="px-2.5 py-1 rounded-md bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 cursor-pointer disabled:opacity-50"
              >
                {isLoading ? 'Loading…' : 'Load More'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
