import React, { useEffect } from 'react';
import { AlertTriangle, Loader2, RefreshCw, Upload } from 'lucide-react';
import type { AppToastMessage, CharacterProfile } from '../../../shared/types.ts';
import type {
  CivitaiDraftModelItem,
  CivitaiModelUploadJob,
  CivitaiModelUploadMode,
  CivitaiScheduledImagePostItem,
} from '../../../shared/civitaiUploadTypes.ts';
import { CivitaiLoraSelectorDropdown } from '../CivitaiLoraSelectorDropdown.tsx';
import { CivitaiEditTargetSelector } from './CivitaiEditTargetSelector.tsx';
import { CivitaiModelDetailsFields } from './CivitaiModelDetailsFields.tsx';
import { CivitaiSampleImagePicker } from './CivitaiSampleImagePicker.tsx';
import { CivitaiUploadProgressView } from './CivitaiUploadProgressView.tsx';
import { CivitaiDraftsAndScheduledPanel } from '../schedule/CivitaiDraftsAndScheduledPanel.tsx';
import { CivitaiUploaderFooter } from './CivitaiUploaderFooter.tsx';
import { useCivitaiModelUploader } from './useCivitaiModelUploader.ts';

interface CivitaiModelUploaderSectionProps {
  characters: CharacterProfile[];
  onRefreshWorkspaceProfile?: () => void;
  drafts?: CivitaiDraftModelItem[];
  scheduledImages?: CivitaiScheduledImagePostItem[];
  isLoadingDrafts?: boolean;
  draftsError?: string | null;
  onRefreshDrafts?: () => Promise<void> | void;
  activeUploadJob?: CivitaiModelUploadJob | null;
  onUploadStarted?: (job: CivitaiModelUploadJob, isRetry?: boolean) => void;
  onUploadJobUpdated?: (job: CivitaiModelUploadJob) => void;
  onClearUploadJob?: () => void;
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
  focusUploadToken?: number;
  pendingEditTarget?: {
    modelId: number;
    versionId: number | null;
    token: number;
  } | null;
}

const UPLOAD_MODES: { id: CivitaiModelUploadMode; label: string }[] = [
  { id: 'new_model', label: 'New Model' },
  { id: 'new_version', label: 'Add Version' },
  { id: 'edit_existing', label: 'Edit Existing' },
];

/**
 * Unified single-page Civitai Model & Version Uploader + Drafts & Scheduled Releases
 * section embedded on the Civitai workspace tab.
 */
export const CivitaiModelUploaderSection: React.FC<CivitaiModelUploaderSectionProps> = ({
  characters,
  onRefreshWorkspaceProfile,
  drafts,
  scheduledImages,
  isLoadingDrafts,
  draftsError,
  onRefreshDrafts,
  activeUploadJob,
  onUploadStarted,
  onUploadJobUpdated,
  onClearUploadJob,
  onPushToast,
  focusUploadToken = 0,
  pendingEditTarget = null,
}) => {
  const uploader = useCivitaiModelUploader({
    onRefreshWorkspaceProfile,
    drafts,
    scheduledImages,
    isLoadingDrafts,
    draftsError,
    onRefreshDrafts,
    externalActiveJob: activeUploadJob,
    onUploadStarted,
    onUploadJobUpdated,
    onClearUploadJob,
    onPushToast,
  });

  // Switch back to the Upload LoRA view when navigated from the top header's live upload bar
  useEffect(() => {
    if (focusUploadToken > 0) {
      uploader.setSubTab('upload');
    }
  }, [focusUploadToken, uploader.setSubTab]);

  // Open a scheduled model/version directly in Edit Existing mode when launched from the Schedule tab
  useEffect(() => {
    if (!pendingEditTarget) return;
    uploader.handleOpenDraftForEdit(pendingEditTarget.modelId, pendingEditTarget.versionId);
  }, [pendingEditTarget?.token]);

  const { context, form, uploadMode, activeJob, isSubmitting, isLoadingEditDetails } = uploader;

  return (
    <section className="bg-zinc-900 border border-zinc-800 rounded-xl">
      {/* Section Header */}
      <div className="px-5 py-3.5 border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Upload className="w-4 h-4 text-indigo-400 shrink-0" />
          <div>
            <h3 className="text-sm font-display font-semibold text-zinc-100">
              Model Uploader &amp; Releases
            </h3>
            <p className="text-[11px] text-zinc-400">
              Upload local LoRAs as new models or versions, attach gallery samples, and manage drafts or scheduled releases.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex rounded-lg bg-zinc-950 border border-zinc-800 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => uploader.setSubTab('upload')}
              className={`px-3 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap ${
                uploader.subTab === 'upload'
                  ? 'bg-zinc-800 text-zinc-100 font-medium'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Upload LoRA
              {activeJob && (activeJob.status === 'running' || activeJob.status === 'queued')
                ? ` (${activeJob.completedSteps}/${activeJob.totalSteps})`
                : ''}
            </button>
            <button
              type="button"
              onClick={() => uploader.setSubTab('drafts')}
              className={`px-3 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap ${
                uploader.subTab === 'drafts'
                  ? 'bg-zinc-800 text-zinc-100 font-medium'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Drafts &amp; Scheduled
              <span className="ml-1 font-mono tabular-nums text-zinc-400">
                ({uploader.drafts.length})
              </span>
            </button>
          </div>

          <button
            type="button"
            disabled={uploader.isLoadingContext || uploader.isLoadingDrafts}
            onClick={uploader.handleRefreshAll}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 font-medium cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                uploader.isLoadingContext || uploader.isLoadingDrafts ? 'animate-spin' : ''
              }`}
            />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-5">
        {uploader.subTab === 'drafts' ? (
          <CivitaiDraftsAndScheduledPanel
            items={uploader.drafts}
            scheduledImages={uploader.scheduledImages}
            isLoading={uploader.isLoadingDrafts}
            error={uploader.draftsError}
            onRefresh={() => void uploader.loadDrafts()}
            onActionSuccess={uploader.handleUploadCompleted}
            onOpenUploader={() => uploader.setSubTab('upload')}
            onEditModel={uploader.handleOpenDraftForEdit}
          />
        ) : activeJob ? (
          <CivitaiUploadProgressView
            job={activeJob}
            onJobUpdated={uploader.setActiveJob}
            onJobRetried={(job) => uploader.notifyStartedJob(job, true)}
            externallyPolled={uploader.isJobControlled}
            onCompleted={uploader.handleUploadCompleted}
            onStartNewUpload={uploader.handleResetForNewUpload}
            onBackToForm={() => uploader.setActiveJob(null)}
          />
        ) : uploader.isLoadingContext && !context ? (
          <div className="flex items-center justify-center gap-2 py-10 text-zinc-400">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
            <span>Loading local LoRAs and Civitai models…</span>
          </div>
        ) : uploader.contextError && !context ? (
          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{uploader.contextError}</span>
            </div>
            <button
              type="button"
              onClick={() => void uploader.loadUploadContext()}
              className="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-zinc-100 font-medium cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : context ? (
          <form onSubmit={(e) => void uploader.handleSubmit(e)} className="space-y-4">
            {/* Top row: Upload Mode + Local LoRA or Existing Model Selector */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
              <div>
                <label className="block text-[11px] font-medium text-zinc-300 mb-1.5">
                  Upload Destination
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {UPLOAD_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => uploader.handleSelectUploadMode(m.id)}
                      className={`px-2 py-2 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                        uploadMode === m.id
                          ? 'bg-indigo-600/20 border-indigo-500/60 text-indigo-200'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-2">
                {uploadMode === 'edit_existing' ? (
                  <CivitaiEditTargetSelector
                    drafts={uploader.drafts}
                    existingModels={context.existingModels}
                    selectedModelId={uploader.editModelId}
                    selectedVersionId={uploader.editVersionId}
                    editDetails={uploader.editDetails}
                    isLoadingDetails={isLoadingEditDetails}
                    loadError={uploader.editLoadError}
                    disabled={isSubmitting}
                    onSelectModel={(id) => void uploader.loadEditDetails(id, null)}
                    onSelectVersion={(vid) => {
                      if (uploader.editModelId) {
                        void uploader.loadEditDetails(uploader.editModelId, vid);
                      }
                    }}
                  />
                ) : (
                  <>
                    <label className="block text-[11px] font-medium text-zinc-300 mb-1.5">
                      Local LoRA File <span className="text-rose-400">*</span>
                    </label>
                    <CivitaiLoraSelectorDropdown
                      loras={uploader.availableLoras}
                      uploadMode={uploadMode}
                      selectedModelId={uploader.selectedLoraId}
                      characters={characters}
                      disabled={isSubmitting}
                      onSelect={uploader.handleSelectLora}
                    />
                  </>
                )}
              </div>
            </div>

            {(uploadMode !== 'edit_existing' || uploader.editDetails) && (
              <>
                <CivitaiModelDetailsFields
                  mode={uploadMode}
                  form={form}
                  existingModels={context.existingModels}
                  modelTypes={
                    form.modelType && !context.modelTypes.includes(form.modelType)
                      ? [form.modelType, ...context.modelTypes]
                      : context.modelTypes
                  }
                  modelCategories={context.modelCategories}
                  baseModels={
                    form.baseModel && !context.baseModels.includes(form.baseModel)
                      ? [form.baseModel, ...context.baseModels]
                      : context.baseModels
                  }
                  baseModelTypes={context.baseModelTypes}
                  attestationRequiredBaseModels={context.attestationRequiredBaseModels}
                  commercialUseOptions={context.commercialUseOptions}
                  disabled={isSubmitting || isLoadingEditDetails}
                  onPatch={uploader.patchForm}
                />

                <div className="pt-3 border-t border-zinc-800/80">
                  <CivitaiSampleImagePicker
                    selectedLora={uploadMode === 'edit_existing' ? null : uploader.selectedLora}
                    selectedImageIds={uploader.sampleImageIds}
                    modelDescription={form.modelDescription}
                    showModelPostEditor={uploadMode !== 'new_version'}
                    sampleImageUploadMode={uploader.sampleImageUploadMode}
                    disabled={isSubmitting || isLoadingEditDetails}
                    isEditMode={uploadMode === 'edit_existing'}
                    editLinkedCharacter={uploader.editDetails?.linkedCharacter ?? null}
                    characters={characters}
                    existingPostImages={uploader.editDetails?.post?.images ?? []}
                    existingPostUrl={uploader.editDetails?.post?.url ?? null}
                    hasExistingPost={Boolean(uploader.editDetails?.post)}
                    onChangeSelectedIds={uploader.setSampleImageIds}
                    onChangeModelDescription={(val) =>
                      uploader.patchForm({ modelDescription: val })
                    }
                    onChangeUploadMode={uploader.setSampleImageUploadMode}
                  />
                </div>
              </>
            )}

            <CivitaiUploaderFooter
              uploadMode={uploadMode}
              publishMode={uploader.publishMode}
              scheduleLocalValue={uploader.scheduleLocalValue}
              drafts={uploader.drafts}
              scheduledImages={uploader.scheduledImages}
              selectedLora={uploader.selectedLora}
              editDetails={uploader.editDetails}
              editVersionId={uploader.editVersionId}
              sampleImageCount={uploader.sampleImageIds.length}
              isSubmitting={isSubmitting}
              isLoadingEditDetails={isLoadingEditDetails}
              validationError={uploader.validationError}
              editSaveSuccess={uploader.editSaveSuccess}
              onChangePublishMode={uploader.setPublishMode}
              onChangeScheduleValue={uploader.handleChangeScheduleValue}
            />
          </form>
        ) : null}
      </div>
    </section>
  );
};
