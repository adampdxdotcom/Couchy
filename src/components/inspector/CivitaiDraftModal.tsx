import React from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Pencil,
  Send,
  Share2,
  X,
} from 'lucide-react';
import { CivitaiStackSelector } from './CivitaiStackSelector.tsx';
import { CivitaiCustomSetPicker } from './CivitaiCustomSetPicker.tsx';
import { CivitaiDraftFormFields } from './CivitaiDraftFormFields.tsx';
import {
  CivitaiExistingPostPublishBar,
  CivitaiPublishModeSelector,
  formatScheduledLabel,
} from './CivitaiPostScheduleControls.tsx';
import { useCivitaiDraftForm } from './useCivitaiDraftForm.ts';
import { useCivitaiRedDomain } from '../civitai/civitaiDomainPref.ts';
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
  onEditExistingPost?: (postId: number) => void;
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
  onEditExistingPost,
  onPushToast,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();
  const existingUnpublishedPost =
    eligibility.existingDrafts.find((d) => d.status === 'scheduled') ??
    eligibility.existingDrafts.find((d) => d.status === 'draft') ??
    null;
  const draftForm = useCivitaiDraftForm({
    image,
    eligibility,
    onClose,
    onDraftCreated,
    onPushToast,
  });

  const {
    stack,
    shareScope,
    selectedStackIds,
    customItems,
    isSubmitting,
    createdResult,
    publishMode,
  } = draftForm;
  const isBusy = isSubmitting || draftForm.isRetryingPublish;
  const isMultiScope = shareScope === 'stack' || shareScope === 'custom';
  const activeMultiCount =
    shareScope === 'stack'
      ? selectedStackIds.length
      : shareScope === 'custom'
      ? customItems.length
      : 0;

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => {
        if (!isBusy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="civitai-draft-modal-title"
        onClick={(e) => e.stopPropagation()}
        className={`w-full ${
          shareScope === 'custom' && !createdResult ? 'max-w-3xl' : 'max-w-2xl'
        } max-h-[90vh] bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl flex flex-col overflow-hidden text-xs`}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between gap-4 shrink-0">
          <h2
            id="civitai-draft-modal-title"
            className="text-sm font-display font-semibold text-zinc-100 flex items-center gap-2 min-w-0"
          >
            <Share2 className="w-4 h-4 text-indigo-400 shrink-0" />
            <span>Share to Civitai</span>
          </h2>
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
          {/* Smart callout when this image already belongs to a Scheduled or Draft post */}
          {!createdResult && existingUnpublishedPost && onEditExistingPost && (
            <div className="rounded-lg border border-violet-500/40 bg-violet-950/25 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
              <div className="text-[11px] text-violet-100 leading-snug min-w-0">
                <span className="font-medium">
                  This image is already in{' '}
                  {existingUnpublishedPost.status === 'scheduled' ? 'Scheduled' : 'Draft'} Post #
                  {existingUnpublishedPost.civitaiPostId}
                </span>
                {existingUnpublishedPost.status === 'scheduled' &&
                  existingUnpublishedPost.scheduledAt && (
                    <span className="text-violet-300 font-mono tabular-nums">
                      {' '}
                      ({formatScheduledLabel(existingUnpublishedPost.scheduledAt)})
                    </span>
                  )}
                <span className="text-zinc-400">
                  {' '}
                  — edit it to add/remove photos, reorder, or update tags instead of creating a new post.
                </span>
              </div>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => onEditExistingPost(existingUnpublishedPost.civitaiPostId)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Pencil className="w-3 h-3" />
                <span>Edit Existing Post</span>
              </button>
            </div>
          )}

          {/* Single vs Stack vs Custom Set Segmented Toggle */}
          {!createdResult && (
            <div className="space-y-1.5">
              <div className="inline-flex flex-wrap bg-zinc-950 p-1 rounded-lg border border-zinc-800 gap-1">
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
                {stack && (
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
                )}
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => draftForm.handleChangeScope('custom')}
                  title="Pick images across stacks and standalone gallery photos"
                  className={`px-3 py-1.5 rounded-md font-medium whitespace-nowrap transition-colors font-mono tabular-nums ${
                    shareScope === 'custom'
                      ? 'bg-indigo-600 text-white cursor-pointer'
                      : 'text-zinc-400 hover:text-zinc-200 cursor-pointer'
                  }`}
                >
                  Custom Set ({customItems.length})
                </button>
              </div>
              {stack && !stack.eligible && stack.disabledReason && shareScope !== 'custom' && (
                <p className="text-[11px] text-zinc-400">{stack.disabledReason}</p>
              )}
              {!eligibility.eligible && stack?.eligible && shareScope === 'stack' && (
                <p className="text-[11px] text-zinc-400">
                  Current step excluded ({eligibility.reasons[0]}) — sharing eligible stack frames.
                </p>
              )}
            </div>
          )}

          {/* Active Scope Summary / Stack Selector / Custom Set Mini-Gallery */}
          {shareScope === 'stack' && stack && !createdResult ? (
            <CivitaiStackSelector
              stack={stack}
              selectedIds={selectedStackIds}
              disabled={isSubmitting}
              onToggleImageId={draftForm.handleToggleStackId}
              onSelectAll={draftForm.handleSelectAllStackIds}
            />
          ) : shareScope === 'custom' && !createdResult ? (
            <CivitaiCustomSetPicker
              selectedItems={customItems}
              defaultCharacterId={eligibility.linkedCharacters[0]?.id ?? null}
              disabled={isSubmitting}
              onToggleItem={draftForm.handleToggleCustomItem}
              onAddItems={draftForm.handleAddCustomItems}
              onRemoveIds={draftForm.handleRemoveCustomIds}
              onMoveItem={draftForm.handleMoveCustomItem}
              onClearAll={draftForm.handleClearCustomItems}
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

          {/* Success / Fallback Result State vs. Editable Share Form */}
          {createdResult ? (
            (() => {
              const isPublished = !createdResult.publishFailed && createdResult.publishMode === 'publish';
              const isScheduled = !createdResult.publishFailed && createdResult.publishMode === 'schedule';
              const isWarning = Boolean(createdResult.publishFailed);
              const rawPrimaryHref =
                isPublished && createdResult.publishedUrl
                  ? createdResult.publishedUrl
                  : createdResult.draftUrl;
              const primaryHref = resolveUrl(rawPrimaryHref);
              const editDraftHref = resolveUrl(createdResult.draftUrl);
              const resolvedDomain = primaryHref.includes('civitai.red')
                ? 'civitai.red'
                : 'civitai.com';
              const altDomain = resolvedDomain === 'civitai.red' ? 'civitai.com' : 'civitai.red';
              const altHref = isPublished
                ? `https://${altDomain}/posts/${createdResult.postId}`
                : `https://${altDomain}/posts/${createdResult.postId}/edit`;
              const uploadDetail =
                createdResult.shareScope === 'stack' || createdResult.shareScope === 'custom'
                  ? `${createdResult.uploadedCount ?? 1} ${
                      (createdResult.uploadedCount ?? 1) === 1 ? 'image' : 'images'
                    }${
                      createdResult.jpegFallbackCount
                        ? ` · ${createdResult.jpegFallbackCount} converted to JPEG+EXIF`
                        : ''
                    }`
                  : createdResult.uploadMode === 'jpeg_exif'
                  ? 'JPEG + EXIF'
                  : 'Original PNG';

              const cardTone = isWarning
                ? 'bg-amber-950/35 border-amber-500/45'
                : isScheduled
                ? 'bg-violet-950/35 border-violet-500/45'
                : 'bg-emerald-950/35 border-emerald-500/40';

              const headline = isWarning
                ? `Saved as Draft #${createdResult.postId} (${uploadDetail})`
                : isPublished
                ? `Post #${createdResult.postId} published (${uploadDetail})`
                : isScheduled
                ? `Post #${createdResult.postId} scheduled (${uploadDetail})`
                : `Draft #${createdResult.postId} created (${uploadDetail})`;

              return (
                <div className={`border rounded-xl p-4 space-y-3 ${cardTone}`}>
                  <div className="flex items-start gap-2.5">
                    {isWarning ? (
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    ) : isScheduled ? (
                      <CalendarClock className="w-4 h-4 text-violet-400 shrink-0 mt-0.5" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    )}
                    <div className="space-y-1 min-w-0">
                      <div className="font-semibold text-zinc-100 font-mono tabular-nums">
                        {headline}
                      </div>
                      <p className="text-[11px] text-zinc-300 leading-relaxed">
                        {isWarning
                          ? createdResult.publishWarning
                          : isPublished
                          ? 'Your post is live on Civitai. Reactions and comments will sync into Couchy automatically.'
                          : isScheduled
                          ? `Scheduled to publish automatically on ${
                              formatScheduledLabel(createdResult.scheduledAt) || 'your chosen time'
                            }. You can reschedule or publish now anytime from the Inspector.`
                          : 'Civitai scans new uploads briefly before previewing them in your draft. Review mature rating and tags on Civitai, or publish/schedule anytime from the Inspector.'}
                      </p>
                    </div>
                  </div>

                  {/* Retry Publish/Schedule in-place without re-uploading images */}
                  {isWarning && (
                    <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg px-3 py-2 space-y-1">
                      <div className="text-[11px] font-medium text-zinc-300">
                        Retry on Draft #{createdResult.postId} (no re-upload needed):
                      </div>
                      <CivitaiExistingPostPublishBar
                        status="draft"
                        excludePostId={createdResult.postId}
                        isBusy={draftForm.isRetryingPublish}
                        errorMsg={draftForm.retryPublishError}
                        onPublishNow={() => draftForm.handleRetryPublishExisting('publish')}
                        onSchedule={(iso) =>
                          draftForm.handleRetryPublishExisting('schedule', iso)
                        }
                      />
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    <a
                      href={primaryHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium whitespace-nowrap"
                    >
                      <span>
                        {isPublished
                          ? `View Published Post (${resolvedDomain})`
                          : `Open Post Editor (${resolvedDomain})`}
                      </span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                    {isPublished && (
                      <a
                        href={editDraftHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 whitespace-nowrap"
                      >
                        <span>Edit Post</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    <a
                      href={altHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 whitespace-nowrap"
                      title="Open on the alternate Civitai domain"
                    >
                      <span>Try {altDomain}</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <button
                      type="button"
                      disabled={draftForm.isRetryingPublish}
                      onClick={onClose}
                      className="px-4 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    >
                      Done
                    </button>
                  </div>
                </div>
              );
            })()
          ) : (
            <>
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

              <CivitaiPublishModeSelector
                publishMode={publishMode}
                scheduledAtLocal={draftForm.scheduledAtLocal}
                disabled={isSubmitting}
                onChangePublishMode={draftForm.handleChangePublishMode}
                onChangeScheduledAtLocal={draftForm.handleChangeScheduledAtLocal}
              />
            </>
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
              disabled={isSubmitting || (isMultiScope && activeMultiCount === 0)}
              onClick={() => void draftForm.handleSubmitDraft('original_png')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-white font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                publishMode === 'publish'
                  ? 'bg-emerald-600 hover:bg-emerald-500'
                  : publishMode === 'schedule'
                  ? 'bg-violet-600 hover:bg-violet-500'
                  : 'bg-indigo-600 hover:bg-indigo-500'
              }`}
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>
                    {publishMode === 'publish'
                      ? isMultiScope
                        ? `Uploading ${activeMultiCount} ${activeMultiCount === 1 ? 'image' : 'images'} & publishing...`
                        : 'Uploading & Publishing...'
                      : publishMode === 'schedule'
                      ? isMultiScope
                        ? `Uploading ${activeMultiCount} ${activeMultiCount === 1 ? 'image' : 'images'} & scheduling...`
                        : 'Uploading & Scheduling...'
                      : isMultiScope
                      ? `Uploading ${activeMultiCount} ${activeMultiCount === 1 ? 'image' : 'images'} & creating draft...`
                      : draftForm.submitMode === 'jpeg_exif'
                      ? 'Converting & Uploading JPEG...'
                      : 'Uploading PNG & Creating Draft...'}
                  </span>
                </>
              ) : (
                <>
                  {publishMode === 'publish' ? (
                    <Send className="w-3.5 h-3.5" />
                  ) : publishMode === 'schedule' ? (
                    <CalendarClock className="w-3.5 h-3.5" />
                  ) : (
                    <Share2 className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {publishMode === 'publish'
                      ? shareScope === 'stack'
                        ? `Publish Stack (${selectedStackIds.length})`
                        : shareScope === 'custom'
                        ? `Publish Custom Set (${customItems.length})`
                        : 'Publish Now on Civitai'
                      : publishMode === 'schedule'
                      ? shareScope === 'stack'
                        ? `Schedule Stack (${selectedStackIds.length})`
                        : shareScope === 'custom'
                        ? `Schedule Custom Set (${customItems.length})`
                        : 'Schedule Post on Civitai'
                      : shareScope === 'stack'
                      ? `Create Stack Draft (${selectedStackIds.length})`
                      : shareScope === 'custom'
                      ? `Create Custom Draft (${customItems.length})`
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
