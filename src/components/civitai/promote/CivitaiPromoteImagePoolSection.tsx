import React from 'react';
import { AlertCircle, Check, Shuffle, Star } from 'lucide-react';
import type {
  CivitaiPromoteCandidateImage,
  CivitaiPromoteModelVersionOption,
} from '../../../shared/civitaiPromoteTypes.ts';

interface CivitaiPromoteImagePoolSectionProps {
  models: CivitaiPromoteModelVersionOption[];
  selectedModelVersionId: number | null;
  onSelectModelVersionId: (versionId: number) => void;
  minRating: number;
  onChangeMinRating: (minRating: number) => void;
  unsharedOnly: boolean;
  onChangeUnsharedOnly: (unsharedOnly: boolean) => void;
  candidates: CivitaiPromoteCandidateImage[];
  selectedImageIds: number[];
  eligibleCount: number;
  excludedCount: number;
  isLoading: boolean;
  isLocked: boolean;
  onToggleImage: (imageId: number) => void;
  onSelectAllEligible: () => void;
  onClearSelection: () => void;
  onShuffleSelection: () => void;
}

/**
 * Step 1 of the Promote Model modal: model version picker, rating/unshared filters,
 * and interactive thumbnail pool selector showing star ratings and share eligibility.
 */
export const CivitaiPromoteImagePoolSection: React.FC<CivitaiPromoteImagePoolSectionProps> = ({
  models,
  selectedModelVersionId,
  onSelectModelVersionId,
  minRating,
  onChangeMinRating,
  unsharedOnly,
  onChangeUnsharedOnly,
  candidates,
  selectedImageIds,
  eligibleCount,
  excludedCount,
  isLoading,
  isLocked,
  onToggleImage,
  onSelectAllEligible,
  onClearSelection,
  onShuffleSelection,
}) => {
  const selectedOrderMap = new Map<number, number>();
  selectedImageIds.forEach((id, idx) => selectedOrderMap.set(id, idx + 1));

  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
          1. Model &amp; Image Pool
        </h3>
        <div className="text-[11px] font-mono tabular-nums text-zinc-400">
          <span className="text-zinc-100 font-medium">{selectedImageIds.length}</span> selected ·{' '}
          {eligibleCount} eligible
          {excludedCount > 0 && (
            <span className="text-zinc-500"> · {excludedCount} excluded</span>
          )}
        </div>
      </div>

      {/* Model version selector */}
      <div className="space-y-1.5">
        <select
          value={selectedModelVersionId ?? ''}
          disabled={isLocked || models.length === 0}
          onChange={(e) => {
            const val = Number(e.target.value);
            if (Number.isInteger(val) && val > 0) onSelectModelVersionId(val);
          }}
          aria-label="Select model version to promote"
          className="w-full px-2.5 py-2 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100 disabled:opacity-60"
        >
          {models.length === 0 ? (
            <option value="">No Civitai-linked models found</option>
          ) : (
            models.map((m) => (
              <option key={m.modelVersionId} value={m.modelVersionId}>
                {m.modelName} — {m.versionName}
                {m.baseModel ? ` (${m.baseModel})` : ''} · {m.unsharedHighRatedCount} unshared 4★+
              </option>
            ))
          )}
        </select>

        {/* Pool filters & bulk actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-300">
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={minRating >= 4}
                disabled={isLocked}
                onChange={(e) => onChangeMinRating(e.target.checked ? 4 : 0)}
                className="rounded border-zinc-700 bg-zinc-950 text-indigo-500 focus:ring-indigo-500/40"
              />
              <span>4★–5★ only</span>
            </label>

            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={unsharedOnly}
                disabled={isLocked}
                onChange={(e) => onChangeUnsharedOnly(e.target.checked)}
                className="rounded border-zinc-700 bg-zinc-950 text-indigo-500 focus:ring-indigo-500/40"
              />
              <span>Unshared only</span>
            </label>
          </div>

          <div className="flex items-center gap-1.5 text-[11px]">
            <button
              type="button"
              disabled={isLocked || eligibleCount === 0}
              onClick={onSelectAllEligible}
              className="px-2 py-1 rounded border border-zinc-800 bg-zinc-950 text-zinc-300 hover:text-zinc-100 hover:border-zinc-700 cursor-pointer disabled:opacity-40"
            >
              Select All
            </button>
            <button
              type="button"
              disabled={isLocked || selectedImageIds.length === 0}
              onClick={onClearSelection}
              className="px-2 py-1 rounded border border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700 cursor-pointer disabled:opacity-40"
            >
              Clear
            </button>
            <button
              type="button"
              disabled={isLocked || selectedImageIds.length < 2}
              onClick={onShuffleSelection}
              title="Randomize image order across scheduled posts"
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-800 bg-zinc-950 text-zinc-300 hover:text-zinc-100 hover:border-zinc-700 cursor-pointer disabled:opacity-40"
            >
              <Shuffle className="w-3 h-3" />
              <span>Shuffle</span>
            </button>
          </div>
        </div>
      </div>

      {/* Scrollable thumbnail picker */}
      <div className="rounded-lg bg-zinc-950 border border-zinc-800 p-2 max-h-[224px] overflow-y-auto">
        {isLoading ? (
          <div className="py-10 text-center text-xs text-zinc-500">
            Scanning local images linked to this model…
          </div>
        ) : candidates.length === 0 ? (
          <div className="py-8 px-4 text-center space-y-1">
            <p className="text-xs text-zinc-300">No matching local images found for this filter.</p>
            <p className="text-[11px] text-zinc-500">
              Try unchecking &ldquo;4★–5★ only&rdquo; or &ldquo;Unshared only&rdquo;, or pick another
              model version.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-5 sm:grid-cols-6 gap-1.5">
            {candidates.map((img) => {
              const orderNum = selectedOrderMap.get(img.imageId) ?? null;
              const isSelected = orderNum !== null;
              return (
                <button
                  key={img.imageId}
                  type="button"
                  disabled={isLocked || !img.eligible}
                  onClick={() => onToggleImage(img.imageId)}
                  title={
                    img.eligible
                      ? `${img.filename} (${img.rating}★${img.isShared ? ' · already shared' : ''})`
                      : `Excluded: ${img.exclusionReason || 'Ineligible for Civitai share'}`
                  }
                  className={`group relative aspect-square rounded-md overflow-hidden border text-left transition-colors ${
                    !img.eligible
                      ? 'border-zinc-800/70 opacity-40 cursor-not-allowed'
                      : isSelected
                        ? 'border-indigo-500 ring-1 ring-indigo-500/50 cursor-pointer'
                        : 'border-zinc-800 hover:border-zinc-600 cursor-pointer'
                  }`}
                >
                  <img
                    src={img.thumbnailUrl}
                    alt={img.filename}
                    loading="lazy"
                    className="w-full h-full object-cover"
                  />

                  {/* Selection order corner indicator */}
                  {isSelected && (
                    <span className="absolute top-1 left-1 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded bg-indigo-600 text-[10px] font-mono tabular-nums font-semibold text-white">
                      {orderNum}
                    </span>
                  )}

                  {!img.eligible && (
                    <span className="absolute top-1 left-1 inline-flex items-center justify-center w-4 h-4 rounded bg-zinc-950/85 text-amber-400">
                      <AlertCircle className="w-3 h-3" />
                    </span>
                  )}

                  {img.eligible && isSelected && (
                    <span className="absolute top-1 right-1 inline-flex items-center justify-center w-4 h-4 rounded bg-indigo-600/90 text-white">
                      <Check className="w-2.5 h-2.5" />
                    </span>
                  )}

                  {/* Bottom rating strip */}
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent px-1 py-0.5 flex items-center justify-between text-[9px] font-mono tabular-nums text-zinc-200">
                    <span className="inline-flex items-center gap-0.5">
                      <Star className="w-2.5 h-2.5 text-amber-400 fill-amber-400" />
                      {img.rating}
                    </span>
                    {img.isShared && <span className="text-zinc-400">shared</span>}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
};
