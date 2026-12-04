import React from 'react';
import { CheckCircle2, ExternalLink, Loader2, Share2, X } from 'lucide-react';
import { CivitaiStackSelector } from './CivitaiStackSelector.tsx';
import { CivitaiDraftFormFields } from './CivitaiDraftFormFields.tsx';
import { useCivitaiDraftForm } from './useCivitaiDraftForm.ts';
import type {
  CivitaiDraftRecord,
  CivitaiShareEligibilityResponse,
} from '../../shared/apiTypes.ts';
import type { ImageRecord } from '../../shared/types.ts';

interface CivitaiDraftModalProps {
  image: ImageRecord;
  eligibility: CivitaiShareEligibilityResponse;
  onClose: () => void;
  onDraftCreated: (draft: CivitaiDraftRecord) => void;
  onPushToast?: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

function formatByteSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Confirmation modal for creating a single-image or multi-image stack private Civitai draft (`publish: false`).
 * In stack mode, oversized PNGs seamlessly auto-fallback per image to JPEG + EXIF.
 */
export const CivitaiDraftModal: React.FC<CivitaiDraftModalProps> = ({
  image,
  eligibility,
  onClose,
  onDraftCreated,
  onPushToast,
}) => {
  const draftForm = useCivitaiDraftForm({
    image,
    eligibility,
    onClose,
    onDraftCreated,
    onPushToast,
  });

  const { stack, shareScope, selectedStackIds, isSubmitting, createdResult } = draftForm;

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => {
        if (!isSubmitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="civitai-draft-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[90vh] bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl flex flex-col overflow-hidden text-xs"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h2
              id="civitai-draft-modal-title"
              className="text-sm font-display font-semibold text-zinc-100 flex items-center gap-2"
            >
              <Share2 className="w-4 h-4 text-indigo-400 shrink-0" />
              <span>Share to Civitai (Private Draft Only)</span>
            </h2>
            <p className="text-[11px] text-zinc-400 mt-0.5">
              Creates a private draft on your Civitai account. Set mature ratings and publish on Civitai.
            </p>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className="p-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-400 hover:text-zinc-100 cursor-pointer disabled:opacity-40 shrink-0"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 min-h-0">
          {/* Single vs Stack Segmented Toggle */}
          {stack && !createdResult && (
            <div className="space-y-1.5">
              <div className="inline-flex bg-zinc-950 p-1 rounded-lg border border-zinc-800 gap-1">
                <button
                  type="button"
                  disabled={isSubmitting || !eligibility.eligible}
                  onClick={() => draftForm.handleChangeScope('single')}
                  title={!eligibility.eligible ? eligibility.reasons.join(' ') : undefined}
                  className={`px-3 py-1.5 rounded-md font-medium whitespace-nowrap transition-colors ${
                    !eligibility.eligible
                      ? 'text-zinc-600 cursor-not-allowed'
                      : shareScope === 'single'
                      ? 'bg-zinc-800 text-zinc-100 cursor-pointer'
                      : 'text-zinc-400 hover:text-zinc-200 cursor-pointer'
                  }`}
                >
                  This Image
                </button>
                <button
                  type="button"
                  disabled={isSubmitting || !stack.eligible}
                  onClick={() => draftForm.handleChangeScope('stack')}
                  title={stack.disabledReason || undefined}
                  className={`px-3 py-1.5 rounded-md font-medium whitespace-nowrap transition-colors font-mono tabular-nums ${
                    !stack.eligible
                      ? 'text-zinc-600 cursor-not-allowed'
                      : shareScope === 'stack'
                      ? 'bg-indigo-600 text-white cursor-pointer'
                      : 'text-zinc-400 hover:text-zinc-200 cursor-pointer'
                  }`}
                >
                  Entire Stack ({stack.eligibleCount})
                </button>
              </div>
              {!stack.eligible && stack.disabledReason && (
                <p className="text-[11px] text-zinc-400">{stack.disabledReason}</p>
              )}
              {!eligibility.eligible && stack.eligible && (
                <p className="text-[11px] text-zinc-400">
                  Current step excluded ({eligibility.reasons[0]}) — sharing eligible stack frames.
                </p>
              )}
            </div>
          )}

          {/* Active Scope Summary / Stack Selector */}
          {shareScope === 'stack' && stack && !createdResult ? (
            <CivitaiStackSelector
              stack={stack}
              selectedIds={selectedStackIds}
              disabled={isSubmitting}
              onToggleImageId={draftForm.handleToggleStackId}
              onSelectAll={draftForm.handleSelectAllStackIds}
            />
          ) : (
            <div className="flex items-start gap-4 pb-4 border-b border-zinc-800/80">
              <img
                src={image.thumbnailUrl}
                alt={image.filename}
                className="w-20 h-20 rounded-lg object-cover bg-zinc-950 border border-zinc-800 shrink-0"
              />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="font-mono text-zinc-100 truncate" title={image.filename}>
                  {image.filename}
                </div>
                <div className="text-[11px] text-zinc-400 font-mono tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span>
                    {eligibility.width}×{eligibility.height}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{formatByteSize(eligibility.fileSizeBytes)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{eligibility.format.toUpperCase()}</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-emerald-400">Native Metadata Verified</span>
                </div>
                <div className="text-[11px] text-zinc-400">
                  {eligibility.linkedCharacters.length > 0 ? (
                    <span>
                      Eligible characters:{' '}
                      <span className="text-zinc-200">
                        {eligibility.linkedCharacters
                          .map((c) => (c.status === 'suggested' ? `${c.name} (suggested)` : c.name))
                          .join(', ')}
                      </span>
                    </span>
                  ) : (
                    <span>0 linked characters (permitted by System Preferences)</span>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Embedded Resource Transparency Note */}
          {draftForm.activeEmbeddedResources.length > 0 && !createdResult && (
            <div className="bg-zinc-950 border border-zinc-800 rounded-lg px-3.5 py-2.5 text-[11px] text-zinc-400 space-y-1">
              <div className="font-medium text-zinc-300">
                Embedded filenames visible to Civitai metadata parser:
              </div>
              <div className="font-mono text-zinc-400 break-words">
                {draftForm.activeEmbeddedResources.join(' · ')}
              </div>
            </div>
          )}

          {/* Success State vs. Editable Draft Form */}
          {createdResult ? (
            <div className="bg-emerald-950/35 border border-emerald-500/40 rounded-xl p-4 space-y-3">
              <div className="flex items-start gap-2.5 text-emerald-200">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-semibold text-zinc-100 font-mono tabular-nums">
                    {createdResult.shareScope === 'stack'
                      ? `Draft #${createdResult.postId} created (${createdResult.uploadedCount ?? 1} images${
                          createdResult.jpegFallbackCount
                            ? ` · ${createdResult.jpegFallbackCount} converted to JPEG+EXIF`
                            : ''
                        })`
                      : `Draft #${createdResult.postId} created (${
                          createdResult.uploadMode === 'jpeg_exif' ? 'JPEG + EXIF' : 'Original PNG'
                        })`}
                  </div>
                  <p className="text-[11px] text-zinc-300">
                    Civitai scans new uploads briefly before previewing them in your draft. Review mature rating and tags on Civitai before publishing.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <a
                  href={createdResult.draftUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium whitespace-nowrap"
                >
                  <span>Open Draft Editor ({createdResult.domain})</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <a
                  href={`https://${
                    createdResult.domain === 'civitai.red' ? 'civitai.com' : 'civitai.red'
                  }/posts/${createdResult.postId}/edit`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 whitespace-nowrap"
                  title="Open the draft editor on the alternate Civitai domain"
                >
                  <span>
                    Try {createdResult.domain === 'civitai.red' ? 'civitai.com' : 'civitai.red'}
                  </span>
                  <ExternalLink className="w-3 h-3" />
                </a>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 cursor-pointer whitespace-nowrap"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <CivitaiDraftFormFields
              shareScope={shareScope}
              title={draftForm.title}
              detail={draftForm.detail}
              tags={draftForm.tags}
              tagInput={draftForm.tagInput}
              modelVersionId={draftForm.modelVersionId}
              targetDomain={draftForm.targetDomain}
              activeCandidates={draftForm.activeCandidates}
              existingDrafts={eligibility.existingDrafts}
              isSubmitting={isSubmitting}
              errorMsg={draftForm.errorMsg}
              needsJpegFallback={draftForm.needsJpegFallback}
              onChangeTitle={draftForm.handleChangeTitle}
              onChangeDetail={draftForm.handleChangeDetail}
              onChangeModelVersion={draftForm.handleChangeModelVersion}
              onChangeDomain={draftForm.handleChangeDomain}
              onChangeTagInput={draftForm.setTagInput}
              onAddTag={draftForm.handleAddTag}
              onRemoveTag={draftForm.handleRemoveTag}
              onRetryJpegFallback={() => void draftForm.handleSubmitDraft('jpeg_exif')}
            />
          )}
        </div>

        {/* Footer */}
        {!createdResult && (
          <div className="px-5 py-3.5 border-t border-zinc-800 bg-zinc-950/60 flex items-center justify-end gap-2.5 shrink-0">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="px-4 py-2 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-300 cursor-pointer disabled:opacity-40 whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={
                isSubmitting || (shareScope === 'stack' && selectedStackIds.length === 0)
              }
              onClick={() => void draftForm.handleSubmitDraft('original_png')}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>
                    {shareScope === 'stack'
                      ? `Uploading ${selectedStackIds.length} images & creating draft...`
                      : draftForm.submitMode === 'jpeg_exif'
                      ? 'Converting & Uploading JPEG...'
                      : 'Uploading PNG & Creating Draft...'}
                  </span>
                </>
              ) : (
                <>
                  <Share2 className="w-3.5 h-3.5" />
                  <span>
                    {shareScope === 'stack'
                      ? `Create Stack Draft (${selectedStackIds.length})`
                      : 'Create Draft on Civitai'}
                  </span>
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
