import type React from 'react';
import { useState } from 'react';
import { api } from '../../api/client.ts';
import {
  formatUnlockLocalTime,
  getSuggestedScheduledIso,
  toLocalDateTimeInputValue,
} from './earlyAccessUtils.ts';
import {
  buildStartDownloadPayload,
  COMFY_SUBFOLDER_OPTIONS,
  getDefaultSubfolderForItem,
  getDownloaderCardKey,
} from './downloaderUtils.ts';
import { DEFAULT_LORA_MENTION_AUTOMATION } from './LoraMentionDownloadOptions.tsx';
import type {
  CharacterDownloadAutomation,
  ComfyModelSubfolder,
  ExternalModelFileOption,
  ExternalModelSearchResult,
  LoraCategory,
  LoraMentionAutomation,
  ModelType,
} from '../../shared/types.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

export type RegisterStartedDownloadFn = (
  jobId: number,
  item: ExternalModelSearchResult,
  targetFilename: string,
  targetSubfolder: string,
  isScheduled?: boolean,
  meta?: {
    removeCardFromSearch?: boolean;
    selectedModelType?: ModelType;
    selectedFileSize?: number | null;
    selectedSha256?: string | null;
  }
) => void;

interface UseModelDownloadModalParams {
  setExtQuery: (q: string) => void;
  setSearchResults: React.Dispatch<React.SetStateAction<ExternalModelSearchResult[]>>;
  onRefreshDownloads: () => Promise<void>;
  onPushToast?: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  getEffectiveCardCategory: (item: ExternalModelSearchResult, cardKey: string) => LoraCategory;
  getEffectiveCharacterAutomation: (
    item: ExternalModelSearchResult,
    cardKey: string
  ) => CharacterDownloadAutomation;
  getEffectiveMentionAutomation: (
    item: ExternalModelSearchResult,
    cardKey: string
  ) => LoraMentionAutomation;
  registerStartedDownload: RegisterStartedDownloadFn;
}

function buildInitialSubfolderMap(
  files: ExternalModelFileOption[]
): Record<string, ComfyModelSubfolder> {
  const map: Record<string, ComfyModelSubfolder> = {};
  for (const f of files) {
    map[f.rfilename] = f.suggestedSubfolder;
  }
  return map;
}

/**
 * Manages the Model Download confirmation modal: multi-file Hugging Face repo loading,
 * per-file subfolder overrides, scheduling/overwrite controls, and single/multi-file submission.
 */
export function useModelDownloadModal({
  setExtQuery,
  setSearchResults,
  onRefreshDownloads,
  onPushToast,
  getEffectiveCardCategory,
  getEffectiveCharacterAutomation,
  getEffectiveMentionAutomation,
  registerStartedDownload,
}: UseModelDownloadModalParams) {
  const [pendingDownload, setPendingDownload] = useState<ExternalModelSearchResult | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<ExternalModelFileOption[]>([]);
  const [fileSubfolders, setFileSubfolders] = useState<Record<string, ComfyModelSubfolder>>({});
  const [isLoadingRepoFiles, setIsLoadingRepoFiles] = useState(false);
  const [dlSubfolder, setDlSubfolder] = useState<ComfyModelSubfolder>('loras');
  const [pendingLoraCategory, setPendingLoraCategory] = useState<LoraCategory>('unclassified');
  const [customFilename, setCustomFilename] = useState('');
  const [allowOverwrite, setAllowOverwrite] = useState(false);
  const [scheduleDownload, setScheduleDownload] = useState(false);
  const [scheduledForInput, setScheduledForInput] = useState('');
  const [dlError, setDlError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingCharacterAutomation, setPendingCharacterAutomation] =
    useState<CharacterDownloadAutomation>({
      addCharacter: true,
      generateHeadshot: true,
      characterName: '',
      triggerWord: '',
    });
  const [pendingMentionAutomation, setPendingMentionAutomation] =
    useState<LoraMentionAutomation>({ ...DEFAULT_LORA_MENTION_AUTOMATION });

  const openDownloadModal = async (
    item: ExternalModelSearchResult,
    preferSchedule?: boolean,
    initialError: string | null = null,
    preferOverwrite = false
  ) => {
    const isMultiFileHf =
      item.provider === 'huggingface' &&
      (item.totalRepoFilesCount || item.availableFiles?.length || 0) > 1;
    const initialFile = !isMultiFileHf ? item.availableFiles?.[0] || null : null;
    const initialFolder = initialFile?.suggestedSubfolder || getDefaultSubfolderForItem(item);
    const shouldSchedule =
      preferSchedule !== undefined ? preferSchedule : Boolean(item.isEarlyAccessActive);
    const defaultIso = getSuggestedScheduledIso(item.earlyAccessEndsAt);
    const cardKey = getDownloaderCardKey(item);

    setPendingDownload(item);
    setSelectedFiles(initialFile ? [initialFile] : []);
    setFileSubfolders(buildInitialSubfolderMap(item.availableFiles || []));
    setDlSubfolder(initialFolder);
    setPendingLoraCategory(getEffectiveCardCategory(item, cardKey));
    setPendingCharacterAutomation(getEffectiveCharacterAutomation(item, cardKey));
    setPendingMentionAutomation(getEffectiveMentionAutomation(item, cardKey));
    setCustomFilename(initialFile?.filename || item.filename);
    setAllowOverwrite(preferOverwrite);
    setScheduleDownload(shouldSchedule);
    setScheduledForInput(toLocalDateTimeInputValue(defaultIso));
    setDlError(initialError);

    // Fetch full recursive tree + LFS SHA-256 hashes for Hugging Face repos
    if (item.provider === 'huggingface' && item.id) {
      setIsLoadingRepoFiles(true);
      try {
        const repoTree = await api.listHuggingFaceRepoFiles(item.id);
        if (repoTree.files.length > 0) {
          const installedMatches = repoTree.files.filter((f) => f.isInstalled);
          const installedFilesCount = installedMatches.length;
          const totalFilesCount = repoTree.files.length;
          const firstInstalled = installedMatches[0] || null;
          const isFullyInstalled = totalFilesCount > 0 && installedFilesCount === totalFilesCount;
          const isPartiallyInstalled = installedFilesCount > 0 && !isFullyInstalled;

          const repoPatch: Partial<ExternalModelSearchResult> = {
            availableFiles: repoTree.files,
            totalRepoFilesCount: totalFilesCount,
            totalFilesCount,
            installedFilesCount,
            isInstalled: isFullyInstalled,
            isPartiallyInstalled,
            installedModelId: firstInstalled?.installedModelId ?? null,
            installedFilename: firstInstalled?.installedFilename ?? null,
            installedModelType: firstInstalled?.installedModelType ?? null,
            installedMatchReason: firstInstalled?.installedMatchReason ?? null,
          };

          setPendingDownload((prev) =>
            prev && prev.id === item.id ? { ...prev, ...repoPatch } : prev
          );
          setSearchResults((prev) =>
            prev.map((r) =>
              r.provider === 'huggingface' && r.id === item.id ? { ...r, ...repoPatch } : r
            )
          );
          setFileSubfolders((prev) => ({
            ...buildInitialSubfolderMap(repoTree.files),
            ...prev,
          }));

          if (repoTree.files.length === 1) {
            const onlyFile = repoTree.files[0];
            setSelectedFiles([onlyFile]);
            setDlSubfolder(onlyFile.suggestedSubfolder);
            setCustomFilename(onlyFile.filename);
          } else {
            // Preserve files checked while loading; do not auto-pick a random file
            setSelectedFiles((prev) => {
              const prevSet = new Set(prev.map((f) => f.rfilename));
              return repoTree.files.filter((f) => prevSet.has(f.rfilename));
            });
          }
        }
      } catch {
        // Keep existing sibling list if tree endpoint fails
      } finally {
        setIsLoadingRepoFiles(false);
      }
    }
  };

  const syncSingleFileFields = (file: ExternalModelFileOption) => {
    setDlSubfolder(fileSubfolders[file.rfilename] || file.suggestedSubfolder);
    setCustomFilename(file.filename);
  };

  const handleToggleFile = (file: ExternalModelFileOption) => {
    setDlError(null);
    const availableCount = pendingDownload?.availableFiles?.length || 0;
    if (availableCount <= 1) {
      setSelectedFiles([file]);
      syncSingleFileFields(file);
      return;
    }

    setSelectedFiles((prev) => {
      const exists = prev.some((f) => f.rfilename === file.rfilename);
      const next = exists
        ? prev.filter((f) => f.rfilename !== file.rfilename)
        : [...prev, file];
      if (next.length === 1) {
        syncSingleFileFields(next[0]);
      }
      return next;
    });
  };

  const handleSelectMissingFiles = () => {
    if (!pendingDownload?.availableFiles) return;
    setDlError(null);
    const missing = pendingDownload.availableFiles.filter((f) => !f.isInstalled);
    setSelectedFiles(missing);
    if (missing.length === 1) {
      syncSingleFileFields(missing[0]);
    }
  };

  const handleClearFileSelection = () => {
    setDlError(null);
    setSelectedFiles([]);
  };

  const handleChangeFileSubfolder = (rfilename: string, subfolder: ComfyModelSubfolder) => {
    setFileSubfolders((prev) => ({ ...prev, [rfilename]: subfolder }));
    if (selectedFiles.length === 1 && selectedFiles[0].rfilename === rfilename) {
      setDlSubfolder(subfolder);
    }
  };

  const handleConfirmDownload = async () => {
    if (!pendingDownload) return;
    setDlError(null);
    setIsSubmitting(true);
    try {
      let scheduledForIso: string | null = null;
      if (scheduleDownload && scheduledForInput) {
        const parsedMs = new Date(scheduledForInput).getTime();
        if (!Number.isFinite(parsedMs) || parsedMs <= Date.now() + 5000) {
          throw new Error('Please choose a future date/time for scheduled downloads.');
        }
        scheduledForIso = new Date(parsedMs).toISOString();
      }

      if (selectedFiles.length > 1) {
        let startedCount = 0;
        let scheduledCount = 0;
        const failedFiles: ExternalModelFileOption[] = [];
        const errors: string[] = [];

        for (const file of selectedFiles) {
          const targetFolder = fileSubfolders[file.rfilename] || file.suggestedSubfolder;
          const folderMeta = COMFY_SUBFOLDER_OPTIONS.find((o) => o.value === targetFolder);
          const effectiveType: ModelType = folderMeta?.modelType || file.modelType;
          const isLora = effectiveType === 'lora' || targetFolder === 'loras';

          try {
            const res = await api.startModelDownload(
              buildStartDownloadPayload({
                item: pendingDownload,
                selectedFile: file,
                targetFilename: file.filename,
                effectiveType,
                subfolder: targetFolder,
                allowOverwrite,
                loraCategory: isLora ? pendingLoraCategory : null,
                characterAutomation: null,
                mentionAutomation: isLora ? pendingMentionAutomation : null,
                scheduledFor: scheduledForIso,
              })
            );
            if (res?.job?.id) {
              const isScheduled = res.job.status === 'scheduled';
              registerStartedDownload(
                Number(res.job.id),
                pendingDownload,
                file.filename,
                targetFolder,
                isScheduled,
                {
                  removeCardFromSearch: false,
                  selectedModelType: effectiveType,
                  selectedFileSize: file.fileSize,
                  selectedSha256: file.sha256Hash,
                }
              );
              if (isScheduled) scheduledCount += 1;
              else startedCount += 1;
            }
          } catch (err: unknown) {
            failedFiles.push(file);
            errors.push(`${file.filename}: ${getErrorMessage(err, 'Download could not start')}`);
          }
        }

        const totalStarted = startedCount + scheduledCount;
        if (totalStarted > 0) {
          const cardKey = getDownloaderCardKey(pendingDownload);
          setSearchResults((prev) => {
            const remaining = prev.filter((r) => getDownloaderCardKey(r) !== cardKey);
            if (remaining.length === 0) setExtQuery('');
            return remaining;
          });
          await onRefreshDownloads();
        }

        if (failedFiles.length === 0) {
          onPushToast?.(
            scheduledCount > 0
              ? `Scheduled ${scheduledCount} file(s) from ${pendingDownload.name}`
              : `Started downloading ${startedCount} file(s) from ${pendingDownload.name}`,
            'success'
          );
          setPendingDownload(null);
          setSelectedFiles([]);
        } else {
          setSelectedFiles(failedFiles);
          setDlError(errors.join(' · '));
        }
        return;
      }

      const singleFile = selectedFiles[0] || null;
      const folderMeta = COMFY_SUBFOLDER_OPTIONS.find((o) => o.value === dlSubfolder);
      const effectiveType: ModelType =
        folderMeta?.modelType || singleFile?.modelType || pendingDownload.modelType;
      const targetFilename =
        customFilename.trim() || singleFile?.filename || pendingDownload.filename;

      const res = await api.startModelDownload(
        buildStartDownloadPayload({
          item: pendingDownload,
          selectedFile: singleFile,
          targetFilename,
          effectiveType,
          subfolder: dlSubfolder,
          allowOverwrite,
          loraCategory: effectiveType === 'lora' ? pendingLoraCategory : null,
          characterAutomation:
            effectiveType === 'lora' &&
            pendingLoraCategory === 'character' &&
            !pendingDownload.isInstalled &&
            !singleFile?.isInstalled
              ? pendingCharacterAutomation
              : null,
          mentionAutomation: effectiveType === 'lora' ? pendingMentionAutomation : null,
          scheduledFor: scheduledForIso,
        })
      );
      if (res?.job?.id) {
        registerStartedDownload(
          Number(res.job.id),
          pendingDownload,
          targetFilename,
          dlSubfolder,
          res.job.status === 'scheduled',
          {
            selectedModelType: effectiveType,
            selectedFileSize: singleFile?.fileSize ?? pendingDownload.fileSize,
            selectedSha256: singleFile?.sha256Hash ?? pendingDownload.sha256Hash,
          }
        );
      }
      if (res?.job?.status === 'scheduled') {
        onPushToast?.(
          `Scheduled ${targetFilename} for ${formatUnlockLocalTime(res.job.scheduled_for)}`,
          'success'
        );
      }
      setPendingDownload(null);
      setSelectedFiles([]);
      await onRefreshDownloads();
    } catch (err: unknown) {
      setDlError(getErrorMessage(err, 'Download could not start'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return {
    pendingDownload,
    setPendingDownload,
    selectedFiles,
    setSelectedFiles,
    fileSubfolders,
    isLoadingRepoFiles,
    dlSubfolder,
    setDlSubfolder,
    pendingLoraCategory,
    setPendingLoraCategory,
    pendingCharacterAutomation,
    setPendingCharacterAutomation,
    pendingMentionAutomation,
    setPendingMentionAutomation,
    customFilename,
    setCustomFilename,
    allowOverwrite,
    setAllowOverwrite,
    scheduleDownload,
    setScheduleDownload,
    scheduledForInput,
    setScheduledForInput,
    dlError,
    isSubmitting,
    openDownloadModal,
    handleToggleFile,
    handleSelectMissingFiles,
    handleClearFileSelection,
    handleChangeFileSubfolder,
    handleConfirmDownload,
  };
}
