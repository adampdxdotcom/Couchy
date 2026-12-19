import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../../api/client.ts';
import type { CivitaiShareUploadMode } from '../../../shared/apiTypes.ts';
import type {
  CivitaiDraftModelItem,
  CivitaiLocalLoraUploadCandidate,
  CivitaiModelEditDetailsResponse,
  CivitaiModelPublishMode,
  CivitaiModelUploadContextResponse,
  CivitaiModelUploadJob,
  CivitaiModelUploadMode,
  CivitaiScheduledImagePostItem,
} from '../../../shared/civitaiUploadTypes.ts';
import { invalidateCivitaiScheduleCache } from '../schedule/useCivitaiScheduleData.ts';
import type { CivitaiUploadFormFieldsState } from './CivitaiModelDetailsFields.tsx';
import { getDefaultScheduleLocalValue, isLoraAlreadyOnCivitai } from './civitaiUploadHelpers.ts';
import {
  INITIAL_FORM_FIELDS,
  applySavedEditToDetails,
  buildFormFromEditDetails,
  buildFormFromLocalLora,
  validateAndBuildEditSubmission,
  validateAndBuildUploadPayload,
  type EditSaveSuccessState,
} from './civitaiUploaderFormMapper.ts';

import type { AppToastMessage } from '../../../shared/types.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

export type UploaderSubTab = 'upload' | 'drafts';

interface UseCivitaiModelUploaderOptions {
  onRefreshWorkspaceProfile?: () => void;
  drafts?: CivitaiDraftModelItem[];
  scheduledImages?: CivitaiScheduledImagePostItem[];
  isLoadingDrafts?: boolean;
  draftsError?: string | null;
  onRefreshDrafts?: () => Promise<void> | void;
  externalActiveJob?: CivitaiModelUploadJob | null;
  onUploadStarted?: (job: CivitaiModelUploadJob, isRetry?: boolean) => void;
  onUploadJobUpdated?: (job: CivitaiModelUploadJob) => void;
  onClearUploadJob?: () => void;
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
}

/**
 * Manages data loading, form state, mode switching, and submit orchestration for
 * the Civitai Model Uploader & Drafts section.
 */
export function useCivitaiModelUploader({
  onRefreshWorkspaceProfile,
  drafts: externalDrafts,
  scheduledImages: externalScheduledImages,
  isLoadingDrafts: externalIsLoadingDrafts,
  draftsError: externalDraftsError,
  onRefreshDrafts,
  externalActiveJob,
  onUploadStarted,
  onUploadJobUpdated,
  onClearUploadJob,
  onPushToast,
}: UseCivitaiModelUploaderOptions) {
  const isDraftsControlled = externalDrafts !== undefined;
  const isJobControlled = externalActiveJob !== undefined;
  const [subTab, setSubTab] = useState<UploaderSubTab>('upload');
  const [context, setContext] = useState<CivitaiModelUploadContextResponse | null>(null);
  const [localDrafts, setLocalDrafts] = useState<CivitaiDraftModelItem[]>([]);
  const [localScheduledImages, setLocalScheduledImages] = useState<CivitaiScheduledImagePostItem[]>(
    []
  );
  const [isLoadingContext, setIsLoadingContext] = useState(true);
  const [localIsLoadingDrafts, setLocalIsLoadingDrafts] = useState(!isDraftsControlled);
  const [contextError, setContextError] = useState<string | null>(null);
  const [localDraftsError, setLocalDraftsError] = useState<string | null>(null);

  const drafts = externalDrafts ?? localDrafts;
  const scheduledImages = externalScheduledImages ?? localScheduledImages;
  const isLoadingDrafts = externalIsLoadingDrafts ?? localIsLoadingDrafts;
  const draftsError = externalDraftsError !== undefined ? externalDraftsError : localDraftsError;

  // Upload form state
  const [uploadMode, setUploadMode] = useState<CivitaiModelUploadMode>('new_model');
  const [selectedLoraId, setSelectedLoraId] = useState<number | null>(null);
  const [form, setForm] = useState<CivitaiUploadFormFieldsState>(INITIAL_FORM_FIELDS);
  const [sampleImageIds, setSampleImageIds] = useState<number[]>([]);
  const [descriptionPreservedBlocks, setDescriptionPreservedBlocks] = useState<
    Record<string, string>
  >({});
  const [sampleImageUploadMode, setSampleImageUploadMode] =
    useState<CivitaiShareUploadMode>('jpeg_exif');
  const [publishMode, setPublishMode] = useState<CivitaiModelPublishMode>('draft');
  const [scheduleLocalValue, setScheduleLocalValue] = useState<string>(
    getDefaultScheduleLocalValue
  );

  // Submission & live job state
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [localActiveJob, setLocalActiveJob] = useState<CivitaiModelUploadJob | null>(null);
  const activeJob = isJobControlled ? externalActiveJob : localActiveJob;

  const updateActiveJob = useCallback(
    (nextJob: CivitaiModelUploadJob | null) => {
      if (isJobControlled) {
        if (nextJob) {
          onUploadJobUpdated?.(nextJob);
        } else {
          onClearUploadJob?.();
        }
      } else {
        setLocalActiveJob(nextJob);
      }
    },
    [isJobControlled, onUploadJobUpdated, onClearUploadJob]
  );

  const notifyStartedJob = useCallback(
    (job: CivitaiModelUploadJob, isRetry = false) => {
      if (onUploadStarted) {
        onUploadStarted(job, isRetry);
      } else {
        setLocalActiveJob(job);
      }
    },
    [onUploadStarted]
  );

  // Edit Existing mode state
  const [editModelId, setEditModelId] = useState<number | null>(null);
  const [editVersionId, setEditVersionId] = useState<number | null>(null);
  const [editDetails, setEditDetails] = useState<CivitaiModelEditDetailsResponse | null>(null);
  const [isLoadingEditDetails, setIsLoadingEditDetails] = useState(false);
  const [editLoadError, setEditLoadError] = useState<string | null>(null);
  const [editSaveSuccess, setEditSaveSuccess] = useState<EditSaveSuccessState | null>(null);

  const loadUploadContext = useCallback(async () => {
    setIsLoadingContext(true);
    setContextError(null);
    try {
      const data = await api.getCivitaiModelUploadContext();
      setContext(data);
    } catch (err: unknown) {
      setContextError(getErrorMessage(err, 'Failed to load Civitai upload context.'));
    } finally {
      setIsLoadingContext(false);
    }
  }, []);

  const loadDrafts = useCallback(async () => {
    if (onRefreshDrafts) {
      await onRefreshDrafts();
      return;
    }
    setLocalIsLoadingDrafts(true);
    setLocalDraftsError(null);
    try {
      const data = await api.listCivitaiDraftAndScheduledModels();
      setLocalDrafts(data.items);
      setLocalScheduledImages(data.scheduledImages ?? []);
    } catch (err: unknown) {
      setLocalDraftsError(getErrorMessage(err, 'Failed to load Civitai drafts and scheduled releases.'));
    } finally {
      setLocalIsLoadingDrafts(false);
    }
  }, [onRefreshDrafts]);

  const reconnectActiveJob = useCallback(async () => {
    try {
      const res = await api.listCivitaiModelUploadJobs();
      const running = res.items.find((j) => j.status === 'running' || j.status === 'queued');
      if (running) updateActiveJob(running);
    } catch {
      // Ignore reconnect errors on initial mount
    }
  }, [updateActiveJob]);

  useEffect(() => {
    void loadUploadContext();
    if (!isDraftsControlled) {
      void loadDrafts();
    }
    if (!isJobControlled) {
      void reconnectActiveJob();
    }
  }, [loadUploadContext, loadDrafts, reconnectActiveJob, isDraftsControlled, isJobControlled]);

  // In New Model mode, only allow LoRAs not already on Civitai
  const availableLoras = useMemo<CivitaiLocalLoraUploadCandidate[]>(() => {
    const all = context?.localLoras ?? [];
    return uploadMode === 'new_model'
      ? all.filter((item) => !isLoraAlreadyOnCivitai(item))
      : all;
  }, [context, uploadMode]);

  const selectedLora = useMemo<CivitaiLocalLoraUploadCandidate | null>(
    () => availableLoras.find((item) => item.modelId === selectedLoraId) ?? null,
    [availableLoras, selectedLoraId]
  );

  // Clear selection if switching uploadMode makes the currently selected LoRA ineligible
  useEffect(() => {
    if (selectedLoraId !== null && !availableLoras.some((item) => item.modelId === selectedLoraId)) {
      setSelectedLoraId(null);
      setSampleImageIds([]);
    }
  }, [availableLoras, selectedLoraId]);

  const patchForm = useCallback((patch: Partial<CivitaiUploadFormFieldsState>) => {
    setForm((prev) => ({ ...prev, ...patch }));
    setValidationError(null);
  }, []);

  const handleSelectUploadMode = useCallback(
    (nextMode: CivitaiModelUploadMode) => {
      setUploadMode(nextMode);
      if (nextMode !== 'edit_existing') {
        setDescriptionPreservedBlocks({});
      }
      if (nextMode === 'new_model' && uploadMode === 'edit_existing') {
        setForm((prev) => ({ ...prev, modelDescription: '' }));
      }
      setValidationError(null);
      setEditSaveSuccess(null);
    },
    [uploadMode]
  );

  const handleSelectLora = useCallback(
    (lora: CivitaiLocalLoraUploadCandidate) => {
      setSelectedLoraId(lora.modelId);
      setSampleImageIds([]);
      setDescriptionPreservedBlocks({});
      setValidationError(null);
      setForm((prev) => buildFormFromLocalLora(prev, lora, context));
    },
    [context]
  );

  const loadEditDetails = useCallback(
    async (modelId: number, versionId?: number | null) => {
      setEditModelId(modelId);
      setEditVersionId(versionId ?? null);
      setIsLoadingEditDetails(true);
      setEditLoadError(null);
      setValidationError(null);
      setEditSaveSuccess(null);
      try {
        const details = await api.getCivitaiModelEditDetails(modelId, versionId ?? null);
        setEditDetails(details);
        setEditVersionId(details.selectedVersionId);
        setForm(buildFormFromEditDetails(details, context?.baseModels[0] ?? 'Krea 2'));
        setSampleImageIds([]);
        setDescriptionPreservedBlocks(details.descriptionPreservedBlocks ?? {});
      } catch (err: unknown) {
        setEditDetails(null);
        setEditLoadError(getErrorMessage(err, 'Failed to load Civitai model details.'));
      } finally {
        setIsLoadingEditDetails(false);
      }
    },
    [context?.baseModels]
  );

  const handleOpenDraftForEdit = useCallback(
    (modelId: number, versionId?: number | null) => {
      updateActiveJob(null);
      setSubTab('upload');
      setUploadMode('edit_existing');
      void loadEditDetails(modelId, versionId ?? null);
    },
    [loadEditDetails, updateActiveJob]
  );

  const handleUploadCompleted = useCallback(() => {
    invalidateCivitaiScheduleCache();
    void loadUploadContext();
    void loadDrafts();
    onRefreshWorkspaceProfile?.();
  }, [loadUploadContext, loadDrafts, onRefreshWorkspaceProfile]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);
    setEditSaveSuccess(null);

    const attestationRequiredBaseModels = context?.attestationRequiredBaseModels ?? [];

    if (uploadMode === 'edit_existing') {
      const check = validateAndBuildEditSubmission({
        form,
        editDetails,
        editModelId,
        editVersionId,
        descriptionPreservedBlocks,
        sampleImageIds,
        sampleImageUploadMode,
        attestationRequiredBaseModels,
      });
      if (check.error || !check.data || !editModelId || !editVersionId) {
        setValidationError(check.error || 'Select an existing Civitai model and version to edit.');
        return;
      }

      setIsSubmitting(true);
      try {
        const res = await api.updateCivitaiExistingModel(editModelId, check.data.payload);

        // Reload remote post images only when new sample images were appended; otherwise update
        // local state in place so a cached Civitai response cannot overwrite freshly saved edits.
        if (res.addedImageCount > 0) {
          await loadEditDetails(editModelId, editVersionId);
          setForm((prev) => ({ ...prev, modelDescription: check.data!.savedModelDescription }));
        } else {
          setEditDetails((prev) =>
            prev ? applySavedEditToDetails(prev, editVersionId, check.data!) : prev
          );
        }

        setEditSaveSuccess({
          message:
            res.addedImageCount > 0
              ? `Saved changes on Civitai and added ${res.addedImageCount} new sample ${
                  res.addedImageCount === 1 ? 'image' : 'images'
                }.`
              : 'Saved changes on Civitai.',
          modelUrl: res.modelUrl,
          postUrl: res.postUrl,
          warnings: res.warnings,
        });
        handleUploadCompleted();
      } catch (err: unknown) {
        setValidationError(getErrorMessage(err, 'Failed to save changes on Civitai.'));
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    const check = validateAndBuildUploadPayload({
      uploadMode,
      selectedLora,
      form,
      sampleImageIds,
      sampleImageUploadMode,
      publishMode,
      scheduleLocalValue,
      attestationRequiredBaseModels,
    });
    if (check.error || !check.payload) {
      setValidationError(check.error || 'Invalid upload settings.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await api.startCivitaiModelUploadJob(check.payload);
      notifyStartedJob(res.job, false);
    } catch (err: unknown) {
      const msg = getErrorMessage(err, 'Failed to start Civitai upload.');
      setValidationError(msg);
      onPushToast?.(`Civitai upload failed: ${msg}`, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResetForNewUpload = () => {
    updateActiveJob(null);
    setSelectedLoraId(null);
    setForm(INITIAL_FORM_FIELDS);
    setSampleImageIds([]);
    setDescriptionPreservedBlocks({});
    setValidationError(null);
    setScheduleLocalValue(getDefaultScheduleLocalValue());
  };

  const handleRefreshAll = () => {
    void loadUploadContext();
    void loadDrafts();
  };

  const handleChangeScheduleValue = useCallback((nextVal: string) => {
    setScheduleLocalValue(nextVal);
    setValidationError(null);
  }, []);

  return {
    subTab,
    setSubTab,
    context,
    drafts,
    scheduledImages,
    isLoadingContext,
    isLoadingDrafts,
    contextError,
    draftsError,
    uploadMode,
    selectedLoraId,
    availableLoras,
    selectedLora,
    form,
    sampleImageIds,
    setSampleImageIds,
    sampleImageUploadMode,
    setSampleImageUploadMode,
    publishMode,
    setPublishMode,
    scheduleLocalValue,
    handleChangeScheduleValue,
    isSubmitting,
    validationError,
    activeJob,
    setActiveJob: updateActiveJob,
    notifyStartedJob,
    isJobControlled,
    editModelId,
    editVersionId,
    editDetails,
    isLoadingEditDetails,
    editLoadError,
    editSaveSuccess,
    loadUploadContext,
    loadDrafts,
    loadEditDetails,
    patchForm,
    handleSelectUploadMode,
    handleSelectLora,
    handleOpenDraftForEdit,
    handleUploadCompleted,
    handleSubmit,
    handleResetForNewUpload,
    handleRefreshAll,
  };
}
