import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, ExternalLink, Image as ImageIcon, Loader2, X } from 'lucide-react';
import { api } from '../../api/client.ts';
import type { CharacterProfile, ImageRecord } from '../../shared/types.ts';
import type { CivitaiShareUploadMode } from '../../shared/apiTypes.ts';
import type {
  CivitaiEditablePostImage,
  CivitaiLocalLoraUploadCandidate,
} from '../../shared/civitaiUploadTypes.ts';
import { INITIAL_FILTERS } from '../../hooks/useWorkspaceData.ts';
import { CivitaiRichTextEditor } from './CivitaiRichTextEditor.tsx';

const MAX_SAMPLE_IMAGES = 20;
const PAGE_SIZE = 30;

interface CivitaiSampleImagePickerProps {
  selectedLora: CivitaiLocalLoraUploadCandidate | null;
  selectedImageIds: number[];
  samplePostTitle: string;
  modelDescription: string;
  showModelPostEditor?: boolean;
  sampleImageUploadMode: CivitaiShareUploadMode;
  disabled?: boolean;
  /** Edit Existing mode options */
  isEditMode?: boolean;
  editLinkedCharacter?: { id: number; name: string } | null;
  characters?: CharacterProfile[];
  existingPostImages?: CivitaiEditablePostImage[];
  existingPostUrl?: string | null;
  hasExistingPost?: boolean;
  onChangeSelectedIds: (ids: number[]) => void;
  onChangePostTitle: (title: string) => void;
  onChangeModelDescription: (html: string) => void;
  onChangeUploadMode: (mode: CivitaiShareUploadMode) => void;
}

/**
 * Lets the user choose up to 20 ordered sample images (cover-first) strictly from
 * the selected LoRA's linked character gallery (or append new gallery images in Edit Existing mode),
 * and edit the rich-text Model Post (Civitai model description).
 */
export const CivitaiSampleImagePicker: React.FC<CivitaiSampleImagePickerProps> = ({
  selectedLora,
  selectedImageIds,
  samplePostTitle,
  modelDescription,
  showModelPostEditor = true,
  sampleImageUploadMode,
  disabled = false,
  isEditMode = false,
  editLinkedCharacter = null,
  characters = [],
  existingPostImages = [],
  existingPostUrl = null,
  hasExistingPost = false,
  onChangeSelectedIds,
  onChangePostTitle,
  onChangeModelDescription,
  onChangeUploadMode,
}) => {
  const [manualCharId, setManualCharId] = useState<number | null>(null);
  const manualChar = manualCharId ? characters.find((c) => c.id === manualCharId) ?? null : null;
  const linkedCharacter = isEditMode
    ? editLinkedCharacter ?? (manualChar ? { id: manualChar.id, name: manualChar.name } : null)
    : selectedLora?.linkedCharacter ?? null;
  const characterId = linkedCharacter?.id ?? null;

  const [images, setImages] = useState<ImageRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchCharacterPage = useCallback(
    async (targetCharId: number, targetPage: number, append: boolean, signal?: AbortSignal) => {
      setIsLoading(true);
      setError(null);
      try {
        const res = await api.queryImages(
          {
            ...INITIAL_FILTERS,
            characterIds: [targetCharId],
            page: targetPage,
            pageSize: PAGE_SIZE,
          },
          { signal }
        );
        setImages((prev) => (append ? [...prev, ...res.items] : res.items));
        setTotal(res.total);
        setPage(targetPage);
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        setError(err?.message || 'Failed to load character gallery images.');
      } finally {
        setIsLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!characterId) {
      setImages([]);
      setTotal(0);
      setPage(1);
      setError(null);
      setIsLoading(false);
      return;
    }

    const controller = new AbortController();
    void fetchCharacterPage(characterId, 1, false, controller.signal);
    return () => controller.abort();
  }, [characterId, fetchCharacterPage]);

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

  return (
    <div className="space-y-3">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ImageIcon className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          <span className="text-xs font-medium text-zinc-200">
            {isEditMode ? 'Model Post & Sample Images' : 'Sample Images for Initial Post'}
          </span>
          {linkedCharacter && (
            <span className="text-[11px] text-zinc-400">· {linkedCharacter.name}</span>
          )}
          <span className="font-mono tabular-nums text-[11px] text-zinc-400">
            {isEditMode ? `+${selectedImageIds.length} new` : `${selectedImageIds.length} / ${MAX_SAMPLE_IMAGES}`}
          </span>
        </div>

        {/* Allow picking a character gallery in Edit Existing mode when the model isn't locally linked */}
        {isEditMode && !editLinkedCharacter && characters.length > 0 && (
          <select
            disabled={disabled}
            value={manualCharId ? String(manualCharId) : ''}
            onChange={(e) => setManualCharId(e.target.value ? Number(e.target.value) : null)}
            className="px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-[11px] text-zinc-200"
          >
            <option value="">Browse character gallery to add images…</option>
            {characters.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Existing remote post images (read-only preview in Edit Existing mode) */}
      {isEditMode && existingPostImages.length > 0 && (
        <div className="p-2.5 rounded-lg bg-zinc-950/70 border border-zinc-800/80 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
            <span>
              Currently on Civitai ({existingPostImages.length}{' '}
              {existingPostImages.length === 1 ? 'image' : 'images'})
            </span>
            {existingPostUrl && (
              <a
                href={existingPostUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200"
              >
                <span>Remove or reorder on Civitai</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {existingPostImages.map((img, idx) => (
              <div
                key={`${img.id}-${idx}`}
                className="relative w-14 shrink-0 rounded-md overflow-hidden border border-zinc-800 bg-zinc-900"
              >
                <img
                  src={img.url}
                  alt={`Existing sample #${idx + 1}`}
                  referrerPolicy="no-referrer"
                  loading="lazy"
                  className="w-14 h-18 object-cover block"
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Selected ordered strip + Sample Post options + Model Post rich-text editor */}
      {(isEditMode || selectedImageIds.length > 0 || showModelPostEditor) && (
        <div className="p-2.5 rounded-lg bg-zinc-950 border border-zinc-800 space-y-2.5">
          {selectedImageIds.length > 0 && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                <span>
                  {isEditMode ? (
                    <>
                      New images to append{' '}
                      <span className="text-zinc-500">(added after existing post images)</span>
                    </>
                  ) : (
                    <>
                      Selected order <span className="text-zinc-500">(#1 is the cover image)</span>
                    </>
                  )}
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
                      src={`/api/images/${imgId}/thumbnail`}
                      alt={`Sample #${idx + 1}`}
                      className="w-16 h-20 object-cover block"
                    />
                    <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-zinc-950/85 font-mono text-[10px] font-semibold text-zinc-100 tabular-nums">
                      {!isEditMode && idx === 0 ? 'Cover' : `+${idx + 1}`}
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
            </>
          )}

          {/* Sample post options (shown when images are selected or in Edit Existing mode) + Model Post rich-text editor */}
          <div className={`space-y-2.5 ${selectedImageIds.length > 0 ? 'pt-2 border-t border-zinc-800/80' : ''}`}>
            {(isEditMode || selectedImageIds.length > 0) && (
              <>
                {isEditMode && !hasExistingPost && selectedImageIds.length === 0 && (
                  <div className="text-[11px] text-amber-300/90">
                    This version has no sample post yet — select at least one gallery image below to create a showcase post with this title.
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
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

                  {selectedImageIds.length > 0 && (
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
                  )}
                </div>
              </>
            )}

            {showModelPostEditor && (
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">
                  Model Post{' '}
                  <span className="text-zinc-500">
                    (optional rich-text description shown on the Civitai model page)
                  </span>
                </label>
                <CivitaiRichTextEditor
                  value={modelDescription}
                  disabled={disabled}
                  onChange={onChangeModelDescription}
                  placeholder="Write your model post details, usage tips, or notes…"
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* Character-only gallery grid */}
      {!isEditMode && !selectedLora ? (
        <div className="py-6 px-4 text-center rounded-lg bg-zinc-950 border border-zinc-800/80 text-zinc-500">
          Select a LoRA linked to a character to browse their sample images.
        </div>
      ) : !characterId ? (
        <div className="py-6 px-4 text-center rounded-lg bg-zinc-950 border border-zinc-800/80 text-zinc-500">
          {isEditMode
            ? 'Choose a character from the dropdown above to browse and append gallery sample images.'
            : 'This LoRA is not linked to a character. Link it to a character to choose sample images here, or upload without sample images.'}
        </div>
      ) : error ? (
        <div className="px-3 py-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200">
          {error}
        </div>
      ) : isLoading && images.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-8 rounded-lg bg-zinc-950 border border-zinc-800/80 text-zinc-400">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
          <span>Loading {linkedCharacter?.name} gallery…</span>
        </div>
      ) : images.length === 0 ? (
        <div className="py-6 px-4 text-center rounded-lg bg-zinc-950 border border-zinc-800/80 text-zinc-500">
          No gallery images are associated with{' '}
          <strong className="text-zinc-300 font-medium">{linkedCharacter?.name}</strong> yet.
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
                    src={img.thumbnailUrl || `/api/images/${img.id}/thumbnail`}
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
                onClick={() => void fetchCharacterPage(characterId, page + 1, true)}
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
