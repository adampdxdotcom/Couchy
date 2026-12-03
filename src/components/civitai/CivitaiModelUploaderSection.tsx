import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  FileArchive,
  Loader2,
  RefreshCw,
  Save,
  Send,
  Upload,
} from 'lucide-react';
import { api } from '../../api/client.ts';
import type { CharacterProfile } from '../../shared/types.ts';
import type { CivitaiShareUploadMode } from '../../shared/apiTypes.ts';
import type {
  CivitaiDraftModelItem,
  CivitaiLocalLoraUploadCandidate,
  CivitaiModelEditDetailsResponse,
  CivitaiModelPublishMode,
  CivitaiModelUploadContextResponse,
  CivitaiModelUploadJob,
  CivitaiModelUploadMode,
  CivitaiModelUploadRequest,
} from '../../shared/civitaiUploadTypes.ts';
import { CivitaiLoraSelectorDropdown } from './CivitaiLoraSelectorDropdown.tsx';
import { CivitaiEditTargetSelector } from './CivitaiEditTargetSelector.tsx';
import {
  CivitaiModelDetailsFields,
  type CivitaiUploadFormFieldsState,
} from './CivitaiModelDetailsFields.tsx';
import { CivitaiSampleImagePicker } from './CivitaiSampleImagePicker.tsx';
import { CivitaiUploadProgressView } from './CivitaiUploadProgressView.tsx';
import { CivitaiDraftsAndScheduledPanel } from './CivitaiDraftsAndScheduledPanel.tsx';
import {
  deriveDefaultModelName,
  deriveDefaultVersionName,
  getDefaultScheduleLocalValue,
  isLoraAlreadyOnCivitai,
  localDateTimeToIso,
  parseCommaList,
} from './civitaiUploadHelpers.ts';

type SectionSubTab = 'upload' | 'drafts';

interface CivitaiModelUploaderSectionProps {
  characters: CharacterProfile[];
  onRefreshWorkspaceProfile?: () => void;
}

const INITIAL_FORM_FIELDS: CivitaiUploadFormFieldsState = {
  existingCivitaiModelId: '',
  modelName: '',
  modelType: 'LORA',
  modelDescription: '',
  tagsText: '',
  nsfw: false,
  sfwOnly: false,
  poi: false,
  minor: false,
  allowNoCredit: true,
  allowCommercialUse: ['Image', 'RentCivit'],
  allowDerivatives: true,
  allowDifferentLicense: true,
  versionName: 'v1.0',
  baseModel: 'Krea 2',
  versionDescription: '',
  trainedWordsText: '',
  stepsText: '',
  clipSkipText: '',
  confirmBaseModelAttestation: false,
};

/** Treat TipTap's empty paragraph markup (<p></p>, <p><br></p>) as empty text. */
function normalizeRichTextHtml(html: string): string {
  const trimmed = html.trim();
  if (!trimmed) return '';
  const stripped = trimmed.replace(/<p>(?:\s|<br\s*\/?>|&nbsp;)*<\/p>/gi, '').trim();
  return stripped ? trimmed : '';
}

/**
 * Unified single-page Civitai Model & Version Uploader + Drafts & Scheduled Releases
 * section embedded on the Civitai workspace tab.
 */
export const CivitaiModelUploaderSection: React.FC<CivitaiModelUploaderSectionProps> = ({
  characters,
  onRefreshWorkspaceProfile,
}) => {
  const [subTab, setSubTab] = useState<SectionSubTab>('upload');
  const [context, setContext] = useState<CivitaiModelUploadContextResponse | null>(null);
  const [drafts, setDrafts] = useState<CivitaiDraftModelItem[]>([]);
  const [isLoadingContext, setIsLoadingContext] = useState(true);
  const [isLoadingDrafts, setIsLoadingDrafts] = useState(true);
  const [contextError, setContextError] = useState<string | null>(null);
  const [draftsError, setDraftsError] = useState<string | null>(null);

  // Upload form state
  const [uploadMode, setUploadMode] = useState<CivitaiModelUploadMode>('new_model');
  const [selectedLoraId, setSelectedLoraId] = useState<number | null>(null);
  const [form, setForm] = useState<CivitaiUploadFormFieldsState>(INITIAL_FORM_FIELDS);
  const [sampleImageIds, setSampleImageIds] = useState<number[]>([]);
  const [samplePostTitle, setSamplePostTitle] = useState('');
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
  const [activeJob, setActiveJob] = useState<CivitaiModelUploadJob | null>(null);

  // Edit Existing mode state
  const [editModelId, setEditModelId] = useState<number | null>(null);
  const [editVersionId, setEditVersionId] = useState<number | null>(null);
  const [editDetails, setEditDetails] = useState<CivitaiModelEditDetailsResponse | null>(null);
  const [isLoadingEditDetails, setIsLoadingEditDetails] = useState(false);
  const [editLoadError, setEditLoadError] = useState<string | null>(null);
  const [editSaveSuccess, setEditSaveSuccess] = useState<{
    message: string;
    modelUrl: string;
    postUrl: string | null;
    warnings: string[];
  } | null>(null);

  const loadUploadContext = useCallback(async () => {
    setIsLoadingContext(true);
    setContextError(null);
    try {
      const data = await api.getCivitaiModelUploadContext();
      setContext(data);
    } catch (err: any) {
      setContextError(err?.message || 'Failed to load Civitai upload context.');
    } finally {
      setIsLoadingContext(false);
    }
  }, []);

  const loadDrafts = useCallback(async () => {
    setIsLoadingDrafts(true);
    setDraftsError(null);
    try {
      const data = await api.listCivitaiDraftAndScheduledModels();
      setDrafts(data.items);
    } catch (err: any) {
      setDraftsError(err?.message || 'Failed to load Civitai drafts and scheduled releases.');
    } finally {
      setIsLoadingDrafts(false);
    }
  }, []);

  const reconnectActiveJob = useCallback(async () => {
    try {
      const res = await api.listCivitaiModelUploadJobs();
      const running = res.items.find((j) => j.status === 'running' || j.status === 'queued');
      if (running) {
        setActiveJob(running);
      }
    } catch {
      // Ignore reconnect errors on initial mount
    }
  }, []);

  useEffect(() => {
    void loadUploadContext();
    void loadDrafts();
    void reconnectActiveJob();
  }, [loadUploadContext, loadDrafts, reconnectActiveJob]);

  // In New Model mode, only allow LoRAs that are not already on Civitai.
  // Third-party Civitai LoRAs are already excluded by the backend context endpoint.
  const availableLoras = useMemo<CivitaiLocalLoraUploadCandidate[]>(() => {
    const all = context?.localLoras ?? [];
    if (uploadMode === 'new_model') {
      return all.filter((item) => !isLoraAlreadyOnCivitai(item));
    }
    return all;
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

  // Auto-prefill model & version metadata when the user picks a local LoRA (keep Model Post empty)
  const handleSelectLora = useCallback(
    (lora: CivitaiLocalLoraUploadCandidate) => {
      setSelectedLoraId(lora.modelId);
      setSampleImageIds([]);
      setSamplePostTitle('');
      setDescriptionPreservedBlocks({});
      setValidationError(null);

      const supportedBases = context?.baseModels ?? ['Krea 2'];
      const matchedBase =
        lora.baseModel && supportedBases.includes(lora.baseModel)
          ? lora.baseModel
          : supportedBases[0] || 'Krea 2';

      const inferredModelName = deriveDefaultModelName(lora);
      const inferredVersionName = deriveDefaultVersionName(lora);

      const tags: string[] = [];
      if (lora.loraCategory?.trim()) tags.push(lora.loraCategory.trim().toLowerCase());
      if (lora.linkedCharacter) tags.push('character');

      setForm((prev) => ({
        ...prev,
        existingCivitaiModelId:
          lora.isOwnCivitaiUpload && lora.civitaiId
            ? String(lora.civitaiId)
            : prev.existingCivitaiModelId,
        modelName: inferredModelName,
        modelDescription: '',
        tagsText: Array.from(new Set(tags)).join(', '),
        versionName: inferredVersionName,
        baseModel: matchedBase,
        trainedWordsText: lora.triggerWords.join(', '),
        confirmBaseModelAttestation: false,
      }));
    },
    [context?.baseModels]
  );

  const loadEditDetails = useCallback(async (modelId: number, versionId?: number | null) => {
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

      const ver =
        details.versions.find((v) => v.id === details.selectedVersionId) ??
        details.versions[0] ??
        null;

      setForm({
        existingCivitaiModelId: String(details.civitaiModelId),
        modelName: details.name,
        modelType: details.type,
        modelDescription: details.description,
        tagsText: details.tags.join(', '),
        nsfw: details.nsfw,
        sfwOnly: details.sfwOnly,
        poi: details.poi,
        minor: details.minor,
        allowNoCredit: details.allowNoCredit,
        allowCommercialUse: details.allowCommercialUse,
        allowDerivatives: details.allowDerivatives,
        allowDifferentLicense: details.allowDifferentLicense,
        versionName: ver?.name ?? 'v1.0',
        baseModel: ver?.baseModel ?? context?.baseModels[0] ?? 'Krea 2',
        versionDescription: ver?.description ?? '',
        trainedWordsText: (ver?.trainedWords ?? []).join(', '),
        stepsText: ver?.steps !== null && ver?.steps !== undefined ? String(ver.steps) : '',
        clipSkipText:
          ver?.clipSkip !== null && ver?.clipSkip !== undefined ? String(ver.clipSkip) : '',
        confirmBaseModelAttestation: false,
      });
      setSampleImageIds([]);
      setSamplePostTitle(details.post?.title ?? '');
      setDescriptionPreservedBlocks(details.descriptionPreservedBlocks ?? {});
    } catch (err: any) {
      setEditDetails(null);
      setEditLoadError(err?.message || 'Failed to load Civitai model details.');
    } finally {
      setIsLoadingEditDetails(false);
    }
  }, [context?.baseModels]);

  const handleOpenDraftForEdit = useCallback(
    (modelId: number, versionId?: number | null) => {
      setActiveJob(null);
      setSubTab('upload');
      setUploadMode('edit_existing');
      void loadEditDetails(modelId, versionId ?? null);
    },
    [loadEditDetails]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);
    setEditSaveSuccess(null);

    if (uploadMode === 'edit_existing') {
      if (!editDetails || !editModelId || !editVersionId) {
        setValidationError('Select an existing Civitai model and version to edit.');
        return;
      }
      if (!form.modelName.trim()) {
        setValidationError('Enter a model name.');
        return;
      }
      if (!form.versionName.trim()) {
        setValidationError('Enter a version name.');
        return;
      }
      const needsAttestation = (context?.attestationRequiredBaseModels ?? []).includes(
        form.baseModel
      );
      if (needsAttestation && !form.confirmBaseModelAttestation) {
        setValidationError(`Confirm the ${form.baseModel} training-rights attestation to continue.`);
        return;
      }

      const stepsNum = form.stepsText.trim() ? Number(form.stepsText.trim()) : null;
      const clipSkipNum = form.clipSkipText.trim() ? Number(form.clipSkipText.trim()) : null;

      const trimmedPostTitle = samplePostTitle.trim();
      const initialPostTitle = (editDetails.post?.title ?? '').trim();
      const shouldSendPostTitle =
        trimmedPostTitle !== initialPostTitle || sampleImageIds.length > 0;
      const savedModelDescription = normalizeRichTextHtml(form.modelDescription);
      const savedTags = parseCommaList(form.tagsText);
      const savedTrainedWords = parseCommaList(form.trainedWordsText);
      const savedSteps = stepsNum !== null && Number.isFinite(stepsNum) ? stepsNum : null;
      const savedClipSkip =
        clipSkipNum !== null && Number.isFinite(clipSkipNum) ? clipSkipNum : null;

      const selectedEditVersion =
        editDetails.versions.find((v) => v.id === editVersionId) ?? null;

      setIsSubmitting(true);
      try {
        const res = await api.updateCivitaiExistingModel(editModelId, {
          civitaiVersionId: editVersionId,
          civitaiPostId: editDetails.post?.id ?? null,
          modelName: form.modelName.trim(),
          modelType: form.modelType,
          uploadType: editDetails.uploadType,
          modelStatus: editDetails.status,
          modelDescription: savedModelDescription,
          descriptionPreservedBlocks,
          tags: savedTags,
          nsfw: form.nsfw,
          sfwOnly: form.sfwOnly,
          poi: form.poi,
          minor: form.minor,
          allowNoCredit: form.allowNoCredit,
          allowCommercialUse: form.allowCommercialUse,
          allowDerivatives: form.allowDerivatives,
          allowDifferentLicense: form.allowDifferentLicense,
          versionName: form.versionName.trim(),
          versionStatus: selectedEditVersion?.status,
          baseModel: form.baseModel,
          versionDescription: form.versionDescription.trim() || '',
          trainedWords: savedTrainedWords,
          steps: savedSteps,
          clipSkip: savedClipSkip,
          confirmBaseModelAttestation: needsAttestation ? form.confirmBaseModelAttestation : undefined,
          samplePostTitle: shouldSendPostTitle ? trimmedPostTitle || null : undefined,
          addSampleImageIds: sampleImageIds,
          sampleImageUploadMode,
        });

        // Reload remote post images only when new sample images were appended; otherwise update
        // local edit state in place so a cached Civitai model.getById response cannot overwrite
        // freshly saved edits.
        if (res.addedImageCount > 0) {
          await loadEditDetails(editModelId, editVersionId);
          setForm((prev) => ({ ...prev, modelDescription: savedModelDescription }));
        } else {
          setEditDetails((prev) =>
            prev
              ? {
                  ...prev,
                  name: form.modelName.trim(),
                  type: form.modelType,
                  description: savedModelDescription,
                  tags: savedTags,
                  nsfw: form.nsfw,
                  sfwOnly: form.sfwOnly,
                  poi: form.poi,
                  minor: form.minor,
                  allowNoCredit: form.allowNoCredit,
                  allowCommercialUse: form.allowCommercialUse,
                  allowDerivatives: form.allowDerivatives,
                  allowDifferentLicense: form.allowDifferentLicense,
                  versions: prev.versions.map((v) =>
                    v.id === editVersionId
                      ? {
                          ...v,
                          name: form.versionName.trim(),
                          baseModel: form.baseModel,
                          description: form.versionDescription.trim() || '',
                          trainedWords: savedTrainedWords,
                          steps: savedSteps,
                          clipSkip: savedClipSkip,
                        }
                      : v
                  ),
                  post: prev.post
                    ? {
                        ...prev.post,
                        title: shouldSendPostTitle ? trimmedPostTitle : prev.post.title,
                      }
                    : prev.post,
                }
              : prev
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
      } catch (err: any) {
        setValidationError(err?.message || 'Failed to save changes on Civitai.');
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (!selectedLora) {
      setValidationError('Select a local LoRA file to upload.');
      return;
    }
    if (!selectedLora.hasLocalFile) {
      setValidationError('The selected LoRA file was not found on disk.');
      return;
    }
    if (uploadMode === 'new_model' && !form.modelName.trim()) {
      setValidationError('Enter a model name.');
      return;
    }
    if (uploadMode === 'new_version' && !Number(form.existingCivitaiModelId)) {
      setValidationError('Select an existing Civitai model (or enter its numeric Model ID).');
      return;
    }
    if (!form.versionName.trim()) {
      setValidationError('Enter a version name (e.g. v1.0).');
      return;
    }

    const needsAttestation = (context?.attestationRequiredBaseModels ?? []).includes(
      form.baseModel
    );
    if (needsAttestation && !form.confirmBaseModelAttestation) {
      setValidationError(`Confirm the ${form.baseModel} training-rights attestation to continue.`);
      return;
    }

    let scheduledIso: string | null = null;
    if (publishMode === 'schedule') {
      scheduledIso = localDateTimeToIso(scheduleLocalValue);
      if (!scheduledIso || new Date(scheduledIso).getTime() <= Date.now()) {
        setValidationError('Choose a future date and time for a scheduled release.');
        return;
      }
    }

    const stepsNum = form.stepsText.trim() ? Number(form.stepsText.trim()) : null;
    const clipSkipNum = form.clipSkipText.trim() ? Number(form.clipSkipText.trim()) : null;

    const payload: CivitaiModelUploadRequest = {
      mode: uploadMode,
      localModelId: selectedLora.modelId,
      existingCivitaiModelId:
        uploadMode === 'new_version' ? Number(form.existingCivitaiModelId) : null,
      modelName: uploadMode === 'new_model' ? form.modelName.trim() : undefined,
      modelType: uploadMode === 'new_model' ? form.modelType : undefined,
      modelDescription:
        uploadMode === 'new_model'
          ? normalizeRichTextHtml(form.modelDescription) || null
          : undefined,
      tags: uploadMode === 'new_model' ? parseCommaList(form.tagsText) : undefined,
      nsfw: uploadMode === 'new_model' ? form.nsfw : undefined,
      sfwOnly: uploadMode === 'new_model' ? form.sfwOnly : undefined,
      poi: uploadMode === 'new_model' ? form.poi : undefined,
      minor: uploadMode === 'new_model' ? form.minor : undefined,
      allowNoCredit: uploadMode === 'new_model' ? form.allowNoCredit : undefined,
      allowCommercialUse: uploadMode === 'new_model' ? form.allowCommercialUse : undefined,
      allowDerivatives: uploadMode === 'new_model' ? form.allowDerivatives : undefined,
      allowDifferentLicense: uploadMode === 'new_model' ? form.allowDifferentLicense : undefined,
      versionName: form.versionName.trim(),
      baseModel: form.baseModel,
      versionDescription: form.versionDescription.trim() || null,
      trainedWords: parseCommaList(form.trainedWordsText),
      steps: stepsNum !== null && Number.isFinite(stepsNum) ? stepsNum : null,
      clipSkip: clipSkipNum !== null && Number.isFinite(clipSkipNum) ? clipSkipNum : null,
      confirmBaseModelAttestation: needsAttestation ? form.confirmBaseModelAttestation : undefined,
      sampleImageIds,
      samplePostTitle: samplePostTitle.trim() || null,
      sampleImageUploadMode,
      publishMode,
      scheduledAt: scheduledIso,
    };

    setIsSubmitting(true);
    try {
      const res = await api.startCivitaiModelUploadJob(payload);
      setActiveJob(res.job);
    } catch (err: any) {
      setValidationError(err?.message || 'Failed to start Civitai upload.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResetForNewUpload = () => {
    setActiveJob(null);
    setSelectedLoraId(null);
    setForm(INITIAL_FORM_FIELDS);
    setSampleImageIds([]);
    setSamplePostTitle('');
    setDescriptionPreservedBlocks({});
    setValidationError(null);
    setScheduleLocalValue(getDefaultScheduleLocalValue());
  };

  const handleRefreshAll = () => {
    void loadUploadContext();
    void loadDrafts();
  };

  const handleUploadCompleted = useCallback(() => {
    void loadUploadContext();
    void loadDrafts();
    onRefreshWorkspaceProfile?.();
  }, [loadUploadContext, loadDrafts, onRefreshWorkspaceProfile]);

  const submitButtonLabel =
    publishMode === 'schedule'
      ? 'Upload & Schedule Release'
      : publishMode === 'publish'
      ? 'Upload & Publish Now'
      : 'Upload as Civitai Draft';

  return (
    <section className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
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
              onClick={() => setSubTab('upload')}
              className={`px-3 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap ${
                subTab === 'upload'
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
              onClick={() => setSubTab('drafts')}
              className={`px-3 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap ${
                subTab === 'drafts'
                  ? 'bg-zinc-800 text-zinc-100 font-medium'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Drafts &amp; Scheduled
              <span className="ml-1 font-mono tabular-nums text-zinc-400">
                ({drafts.length})
              </span>
            </button>
          </div>

          <button
            type="button"
            disabled={isLoadingContext || isLoadingDrafts}
            onClick={handleRefreshAll}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 font-medium cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                isLoadingContext || isLoadingDrafts ? 'animate-spin' : ''
              }`}
            />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-5">
        {subTab === 'drafts' ? (
          <CivitaiDraftsAndScheduledPanel
            items={drafts}
            isLoading={isLoadingDrafts}
            error={draftsError}
            onRefresh={() => void loadDrafts()}
            onActionSuccess={handleUploadCompleted}
            onOpenUploader={() => setSubTab('upload')}
            onEditModel={handleOpenDraftForEdit}
          />
        ) : activeJob ? (
          <CivitaiUploadProgressView
            job={activeJob}
            onJobUpdated={setActiveJob}
            onCompleted={handleUploadCompleted}
            onStartNewUpload={handleResetForNewUpload}
            onBackToForm={() => setActiveJob(null)}
          />
        ) : isLoadingContext && !context ? (
          <div className="flex items-center justify-center gap-2 py-10 text-zinc-400">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
            <span>Loading local LoRAs and Civitai models…</span>
          </div>
        ) : contextError && !context ? (
          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{contextError}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadUploadContext()}
              className="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-zinc-100 font-medium cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : context ? (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {/* Top row: Upload Mode + Local LoRA or Existing Model Selector */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
              <div>
                <label className="block text-[11px] font-medium text-zinc-300 mb-1.5">
                  Upload Destination
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => {
                      setUploadMode('new_model');
                      setDescriptionPreservedBlocks({});
                      if (uploadMode === 'edit_existing') {
                        setForm((prev) => ({ ...prev, modelDescription: '' }));
                      }
                      setValidationError(null);
                      setEditSaveSuccess(null);
                    }}
                    className={`px-2 py-2 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                      uploadMode === 'new_model'
                        ? 'bg-indigo-600/20 border-indigo-500/60 text-indigo-200'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    New Model
                  </button>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => {
                      setUploadMode('new_version');
                      setDescriptionPreservedBlocks({});
                      setValidationError(null);
                      setEditSaveSuccess(null);
                    }}
                    className={`px-2 py-2 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                      uploadMode === 'new_version'
                        ? 'bg-indigo-600/20 border-indigo-500/60 text-indigo-200'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Add Version
                  </button>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => {
                      setUploadMode('edit_existing');
                      setValidationError(null);
                      setEditSaveSuccess(null);
                    }}
                    className={`px-2 py-2 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                      uploadMode === 'edit_existing'
                        ? 'bg-indigo-600/20 border-indigo-500/60 text-indigo-200'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Edit Existing
                  </button>
                </div>
              </div>

              <div className="lg:col-span-2">
                {uploadMode === 'edit_existing' ? (
                  <CivitaiEditTargetSelector
                    drafts={drafts}
                    existingModels={context.existingModels}
                    selectedModelId={editModelId}
                    selectedVersionId={editVersionId}
                    editDetails={editDetails}
                    isLoadingDetails={isLoadingEditDetails}
                    loadError={editLoadError}
                    disabled={isSubmitting}
                    onSelectModel={(id) => void loadEditDetails(id, null)}
                    onSelectVersion={(vid) => {
                      if (editModelId) void loadEditDetails(editModelId, vid);
                    }}
                  />
                ) : (
                  <>
                    <label className="block text-[11px] font-medium text-zinc-300 mb-1.5">
                      Local LoRA File <span className="text-rose-400">*</span>
                    </label>
                    <CivitaiLoraSelectorDropdown
                      loras={availableLoras}
                      uploadMode={uploadMode}
                      selectedModelId={selectedLoraId}
                      characters={characters}
                      disabled={isSubmitting}
                      onSelect={handleSelectLora}
                    />
                  </>
                )}
              </div>
            </div>

            {(uploadMode !== 'edit_existing' || editDetails) && (
              <>
                {/* Model + Version Metadata */}
                <CivitaiModelDetailsFields
                  mode={uploadMode}
                  form={form}
                  existingModels={context.existingModels}
                  baseModels={
                    form.baseModel && !context.baseModels.includes(form.baseModel)
                      ? [form.baseModel, ...context.baseModels]
                      : context.baseModels
                  }
                  attestationRequiredBaseModels={context.attestationRequiredBaseModels}
                  commercialUseOptions={context.commercialUseOptions}
                  disabled={isSubmitting || isLoadingEditDetails}
                  onPatch={patchForm}
                />

                {/* Character / LoRA Sample Image Picker & Model Post Rich-Text Editor */}
                <div className="pt-3 border-t border-zinc-800/80">
                  <CivitaiSampleImagePicker
                    selectedLora={uploadMode === 'edit_existing' ? null : selectedLora}
                    selectedImageIds={sampleImageIds}
                    samplePostTitle={samplePostTitle}
                    modelDescription={form.modelDescription}
                    showModelPostEditor={uploadMode !== 'new_version'}
                    sampleImageUploadMode={sampleImageUploadMode}
                    disabled={isSubmitting || isLoadingEditDetails}
                    isEditMode={uploadMode === 'edit_existing'}
                    editLinkedCharacter={editDetails?.linkedCharacter ?? null}
                    characters={characters}
                    existingPostImages={editDetails?.post?.images ?? []}
                    existingPostUrl={editDetails?.post?.url ?? null}
                    hasExistingPost={Boolean(editDetails?.post)}
                    onChangeSelectedIds={setSampleImageIds}
                    onChangePostTitle={setSamplePostTitle}
                    onChangeModelDescription={(val) => patchForm({ modelDescription: val })}
                    onChangeUploadMode={setSampleImageUploadMode}
                  />
                </div>
              </>
            )}

            {/* Release Mode / Save Footer */}
            <div className="pt-4 border-t border-zinc-800/80 space-y-3">
              {editSaveSuccess && (
                <div className="px-3 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>{editSaveSuccess.message}</span>
                    </div>
                    <div className="flex items-center gap-3 text-[11px]">
                      <a
                        href={editSaveSuccess.modelUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-100 font-medium"
                      >
                        <span>View Model</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      {editSaveSuccess.postUrl && (
                        <a
                          href={editSaveSuccess.postUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-100 font-medium"
                        >
                          <span>View Post</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                  {editSaveSuccess.warnings.map((w, idx) => (
                    <div key={idx} className="text-[11px] text-amber-200 pl-6">
                      {w}
                    </div>
                  ))}
                </div>
              )}

              {validationError && (
                <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{validationError}</span>
                </div>
              )}

              {uploadMode === 'edit_existing' ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-[11px] text-zinc-400">
                    {editDetails
                      ? `Saves model, version, and post edits directly to Civitai while keeping status "${editDetails.status}".`
                      : 'Choose an existing Civitai model above to load its details for editing.'}
                  </span>

                  <button
                    type="submit"
                    disabled={isSubmitting || isLoadingEditDetails || !editDetails || !editVersionId}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                  >
                    {isSubmitting ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Save className="w-4 h-4" />
                    )}
                    <span>
                      {isSubmitting
                        ? sampleImageIds.length > 0
                          ? 'Saving & Uploading Images…'
                          : 'Saving Changes…'
                        : sampleImageIds.length > 0
                        ? `Save & Append ${sampleImageIds.length} ${
                            sampleImageIds.length === 1 ? 'Image' : 'Images'
                          }`
                        : 'Save Changes on Civitai'}
                    </span>
                  </button>
                </div>
              ) : (
                <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
                  <div className="space-y-2">
                    <div className="text-[11px] font-medium text-zinc-300">Release Action</div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => setPublishMode('draft')}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                          publishMode === 'draft'
                            ? 'bg-indigo-600/20 border-indigo-500/60 text-indigo-200 font-medium'
                            : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        <FileArchive className="w-3.5 h-3.5" />
                        <span>Save Draft</span>
                      </button>

                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => setPublishMode('schedule')}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                          publishMode === 'schedule'
                            ? 'bg-amber-500/15 border-amber-500/60 text-amber-200 font-medium'
                            : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        <CalendarClock className="w-3.5 h-3.5" />
                        <span>Schedule Release</span>
                      </button>

                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => setPublishMode('publish')}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                          publishMode === 'publish'
                            ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-200 font-medium'
                            : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Publish Now</span>
                      </button>

                      {publishMode === 'schedule' && (
                        <input
                          type="datetime-local"
                          disabled={isSubmitting}
                          value={scheduleLocalValue}
                          onChange={(e) => {
                            setScheduleLocalValue(e.target.value);
                            setValidationError(null);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 focus:border-amber-500 focus:outline-none text-xs font-mono text-zinc-100"
                        />
                      )}
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isSubmitting || !selectedLora || !selectedLora.hasLocalFile}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                  >
                    {isSubmitting ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Upload className="w-4 h-4" />
                    )}
                    <span>{isSubmitting ? 'Starting Upload…' : submitButtonLabel}</span>
                  </button>
                </div>
              )}
            </div>
          </form>
        ) : null}
      </div>
    </section>
  );
};
