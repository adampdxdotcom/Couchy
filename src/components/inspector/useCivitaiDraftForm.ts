import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client.ts';
import {
  formatDefaultLocalSchedule,
  formatScheduledLabel,
  validateLocalScheduleInput,
} from './CivitaiPostScheduleControls.tsx';
import { invalidateCivitaiScheduleCache } from '../civitai/schedule/useCivitaiScheduleData.ts';
import { useCivitaiRedDomain } from '../civitai/civitaiDomainPref.ts';
import type {
  CivitaiDomain,
  CivitaiDraftRecord,
  CivitaiModelVersionCandidate,
  CivitaiPostPublishMode,
  CivitaiShareDraftResponse,
  CivitaiShareEligibilityResponse,
  CivitaiShareScope,
  CivitaiShareUploadMode,
} from '../../shared/apiTypes.ts';
import type { ImageRecord } from '../../shared/types.ts';
import type { CivitaiCustomSetItem } from './CivitaiCustomSetSelectedTray.tsx';
import { getErrorCode, getErrorMessage, getErrorStatus } from '../../shared/errorUtils.ts';

const MAX_CUSTOM_SET_IMAGES = 20;

function dedupeStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

interface UseCivitaiDraftFormParams {
  image: ImageRecord;
  eligibility: CivitaiShareEligibilityResponse;
  onClose: () => void;
  onDraftCreated: (draft: CivitaiDraftRecord) => void;
  onPushToast?: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

/**
 * Manages single-vs-stack draft scope, derived stack metadata, dirty-tracked form
 * prefills, tag editing, Escape dismissal, and draft submission with JPEG+EXIF fallback.
 */
export function useCivitaiDraftForm({
  image,
  eligibility,
  onClose,
  onDraftCreated,
  onPushToast,
}: UseCivitaiDraftFormParams) {
  const { activeDomain } = useCivitaiRedDomain();
  const stack = eligibility.stack ?? null;
  const initialScope: CivitaiShareScope =
    !eligibility.eligible && stack?.eligible ? 'stack' : 'single';

  const [shareScope, setShareScope] = useState<CivitaiShareScope>(initialScope);
  const [selectedStackIds, setSelectedStackIds] = useState<number[]>(
    () => stack?.eligibleItems.map((i) => i.imageId) ?? []
  );

  // Seed Custom Set with the current anchor image when eligible so the user can build from it
  const [customItems, setCustomItems] = useState<CivitaiCustomSetItem[]>(() => {
    if (!eligibility.eligible) return [];
    const latestStatus = eligibility.existingDrafts[0]?.status ?? null;
    return [
      {
        imageId: image.id,
        filename: image.filename,
        thumbnailUrl: image.thumbnailUrl,
        width: eligibility.width,
        height: eligibility.height,
        eligible: true,
        reason: null,
        prefilledTitle: eligibility.prefilledTitle,
        prefilledDescription: eligibility.prefilledDescription,
        tags: eligibility.prefilledTags,
        recommendedModelVersionId: eligibility.recommendedModelVersionId,
        recommendedDomain: eligibility.recommendedDomain,
        candidateModelVersions: eligibility.candidateModelVersions,
        embeddedResourceNames: eligibility.embeddedResourceNames,
        existingPostStatus:
          latestStatus === 'published' || latestStatus === 'scheduled' || latestStatus === 'draft'
            ? latestStatus
            : null,
        seriesId: image.seriesId ?? stack?.seriesId ?? null,
      },
    ];
  });

  // Derived stack metadata based on currently checked stack steps
  const stackDerived = useMemo(() => {
    if (!stack || shareScope !== 'stack') return null;
    const selectedSet = new Set(selectedStackIds);
    const selectedItems = stack.eligibleItems.filter((item) => selectedSet.has(item.imageId));
    const activeList = selectedItems.length > 0 ? selectedItems : stack.eligibleItems;

    const representative =
      activeList.find((item) => item.isPoster) ||
      [...activeList].sort((a, b) => b.stepOrder - a.stepOrder)[0] ||
      null;

    const orderedForMeta = representative
      ? [representative, ...activeList.filter((item) => item.imageId !== representative.imageId)]
      : activeList;

    const mergedCandidates: CivitaiModelVersionCandidate[] = [];
    const seenVerIds = new Set<number>();
    const resourceNamesSet = new Set<string>();
    let recommendedDomain: CivitaiDomain = 'civitai.com';

    for (const item of orderedForMeta) {
      if (item.recommendedDomain === 'civitai.red') {
        recommendedDomain = 'civitai.red';
      }
      for (const cand of item.candidateModelVersions) {
        if (!seenVerIds.has(cand.modelVersionId)) {
          seenVerIds.add(cand.modelVersionId);
          mergedCandidates.push(cand);
        }
      }
      for (const resName of item.embeddedResourceNames) {
        resourceNamesSet.add(resName);
      }
    }

    return {
      selectedItems,
      prefilledTitle: representative?.prefilledTitle ?? stack.prefilledTitle,
      prefilledDescription: representative?.prefilledDescription ?? stack.prefilledDescription,
      prefilledTags: dedupeStrings(activeList.flatMap((i) => i.tags)),
      recommendedModelVersionId:
        representative?.recommendedModelVersionId ?? mergedCandidates[0]?.modelVersionId ?? null,
      recommendedDomain,
      candidateModelVersions: mergedCandidates,
      embeddedResourceNames: Array.from(resourceNamesSet),
    };
  }, [stack, shareScope, selectedStackIds]);

  // Derived custom-set metadata using #1 Cover as representative and merging tags/models/domain
  const customDerived = useMemo(() => {
    if (shareScope !== 'custom' || customItems.length === 0) return null;
    const cover = customItems[0];
    const mergedCandidates: CivitaiModelVersionCandidate[] = [];
    const seenVerIds = new Set<number>();
    const resourceNamesSet = new Set<string>();
    let recommendedDomain: CivitaiDomain = 'civitai.com';

    for (const item of customItems) {
      if (item.recommendedDomain === 'civitai.red') {
        recommendedDomain = 'civitai.red';
      }
      for (const cand of item.candidateModelVersions) {
        if (!seenVerIds.has(cand.modelVersionId)) {
          seenVerIds.add(cand.modelVersionId);
          mergedCandidates.push(cand);
        }
      }
      for (const resName of item.embeddedResourceNames) {
        resourceNamesSet.add(resName);
      }
    }

    return {
      prefilledTitle: cover.prefilledTitle,
      prefilledDescription: cover.prefilledDescription,
      prefilledTags: dedupeStrings(customItems.flatMap((i) => i.tags)),
      recommendedModelVersionId:
        cover.recommendedModelVersionId ?? mergedCandidates[0]?.modelVersionId ?? null,
      recommendedDomain,
      candidateModelVersions: mergedCandidates,
      embeddedResourceNames: Array.from(resourceNamesSet),
    };
  }, [shareScope, customItems]);

  const activeCandidates =
    shareScope === 'stack' && stackDerived
      ? stackDerived.candidateModelVersions
      : shareScope === 'custom' && customDerived
      ? customDerived.candidateModelVersions
      : eligibility.candidateModelVersions;
  const activeEmbeddedResources =
    shareScope === 'stack' && stackDerived
      ? stackDerived.embeddedResourceNames
      : shareScope === 'custom' && customDerived
      ? customDerived.embeddedResourceNames
      : eligibility.embeddedResourceNames;

  const [hasEditedTitle, setHasEditedTitle] = useState(false);
  const [hasEditedDetail, setHasEditedDetail] = useState(false);
  const [hasEditedTags, setHasEditedTags] = useState(false);
  const [hasEditedModel, setHasEditedModel] = useState(false);
  const [hasEditedDomain, setHasEditedDomain] = useState(false);

  const [title, setTitle] = useState(
    initialScope === 'stack' && stack ? stack.prefilledTitle : eligibility.prefilledTitle
  );
  const [detail, setDetail] = useState(
    initialScope === 'stack' && stack
      ? stack.prefilledDescription
      : eligibility.prefilledDescription
  );
  const [tags, setTags] = useState<string[]>(
    initialScope === 'stack' && stack ? stack.prefilledTags : eligibility.prefilledTags
  );
  const [tagInput, setTagInput] = useState('');
  const [modelVersionId, setModelVersionId] = useState<number | ''>(
    (initialScope === 'stack' && stack
      ? stack.recommendedModelVersionId
      : eligibility.recommendedModelVersionId) ?? ''
  );
  // Default to the global .com/.red switch; manual dropdown edits override per submission
  const [targetDomain, setTargetDomain] = useState<CivitaiDomain>(activeDomain);

  const [publishMode, setPublishMode] = useState<CivitaiPostPublishMode>('draft');
  const [scheduledAtLocal, setScheduledAtLocal] = useState<string>(() =>
    formatDefaultLocalSchedule(60)
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRetryingPublish, setIsRetryingPublish] = useState(false);
  const [retryPublishError, setRetryPublishError] = useState<string | null>(null);
  const [submitMode, setSubmitMode] = useState<CivitaiShareUploadMode>('original_png');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [needsJpegFallback, setNeedsJpegFallback] = useState(false);
  const [createdResult, setCreatedResult] = useState<CivitaiShareDraftResponse | null>(null);

  // Keep unedited form fields synced when switching scope, toggling stack steps, or changing #1 cover
  useEffect(() => {
    const nextPrefills =
      shareScope === 'stack' && stackDerived
        ? stackDerived
        : shareScope === 'custom' && customDerived
        ? customDerived
        : {
            prefilledTitle: eligibility.prefilledTitle,
            prefilledDescription: eligibility.prefilledDescription,
            prefilledTags: eligibility.prefilledTags,
            recommendedModelVersionId: eligibility.recommendedModelVersionId,
            recommendedDomain: eligibility.recommendedDomain,
          };

    if (!hasEditedTitle) setTitle(nextPrefills.prefilledTitle);
    if (!hasEditedDetail) setDetail(nextPrefills.prefilledDescription);
    if (!hasEditedTags) setTags(nextPrefills.prefilledTags);
    if (!hasEditedModel) setModelVersionId(nextPrefills.recommendedModelVersionId ?? '');
    if (!hasEditedDomain) setTargetDomain(activeDomain);
  }, [
    shareScope,
    stackDerived,
    customDerived,
    eligibility,
    activeDomain,
    hasEditedTitle,
    hasEditedDetail,
    hasEditedTags,
    hasEditedModel,
    hasEditedDomain,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSubmitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isSubmitting, onClose]);

  const handleChangeScope = (nextScope: CivitaiShareScope) => {
    setShareScope(nextScope);
    setErrorMsg(null);
    setNeedsJpegFallback(false);
  };

  const handleChangeTitle = (nextTitle: string) => {
    setHasEditedTitle(true);
    setTitle(nextTitle);
  };

  const handleChangeDetail = (nextDetail: string) => {
    setHasEditedDetail(true);
    setDetail(nextDetail);
  };

  const handleChangeModelVersion = (nextVal: number | '') => {
    setHasEditedModel(true);
    setModelVersionId(nextVal);
  };

  const handleChangeDomain = (nextDomain: CivitaiDomain) => {
    setHasEditedDomain(true);
    setTargetDomain(nextDomain);
  };

  const handleAddTag = () => {
    const trimmed = tagInput.trim();
    if (!trimmed) return;
    if (!tags.some((t) => t.toLowerCase() === trimmed.toLowerCase())) {
      setHasEditedTags(true);
      setTags((prev) => [...prev, trimmed]);
    }
    setTagInput('');
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setHasEditedTags(true);
    setTags((prev) => prev.filter((item) => item !== tagToRemove));
  };

  const handleToggleStackId = (targetId: number) => {
    setErrorMsg(null);
    setSelectedStackIds((prev) =>
      prev.includes(targetId) ? prev.filter((id) => id !== targetId) : [...prev, targetId]
    );
  };

  const handleSelectAllStackIds = () => {
    if (!stack) return;
    setErrorMsg(null);
    setSelectedStackIds(stack.eligibleItems.map((i) => i.imageId));
  };

  const handleToggleCustomItem = (item: CivitaiCustomSetItem) => {
    setErrorMsg(null);
    setCustomItems((prev) => {
      const exists = prev.some((p) => p.imageId === item.imageId);
      if (exists) return prev.filter((p) => p.imageId !== item.imageId);
      if (prev.length >= MAX_CUSTOM_SET_IMAGES) return prev;
      return [...prev, item];
    });
  };

  const handleAddCustomItems = (items: CivitaiCustomSetItem[]) => {
    setErrorMsg(null);
    setCustomItems((prev) => {
      const seen = new Set(prev.map((p) => p.imageId));
      const next = [...prev];
      for (const item of items) {
        if (next.length >= MAX_CUSTOM_SET_IMAGES) break;
        if (!seen.has(item.imageId)) {
          seen.add(item.imageId);
          next.push(item);
        }
      }
      return next;
    });
  };

  const handleRemoveCustomIds = (imageIds: number[]) => {
    const removeSet = new Set(imageIds);
    setErrorMsg(null);
    setCustomItems((prev) => prev.filter((p) => !removeSet.has(p.imageId)));
  };

  const handleMoveCustomItem = (imageId: number, direction: -1 | 1) => {
    setCustomItems((prev) => {
      const idx = prev.findIndex((p) => p.imageId === imageId);
      const target = idx + direction;
      if (idx < 0 || target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const handleClearCustomItems = () => {
    setErrorMsg(null);
    setCustomItems([]);
  };

  const handleChangePublishMode = (nextMode: CivitaiPostPublishMode) => {
    setPublishMode(nextMode);
    setErrorMsg(null);
  };

  const handleChangeScheduledAtLocal = (nextVal: string) => {
    setScheduledAtLocal(nextVal);
    setErrorMsg(null);
  };

  const handleSubmitDraft = async (mode: CivitaiShareUploadMode) => {
    if (isSubmitting) return;
    if (shareScope === 'stack' && selectedStackIds.length === 0) {
      setErrorMsg('Select at least 1 eligible stack image to upload.');
      return;
    }
    if (shareScope === 'custom' && customItems.length === 0) {
      setErrorMsg('Select at least 1 eligible image for your custom set.');
      return;
    }

    let validatedScheduledIso: string | null = null;
    if (publishMode === 'schedule') {
      const check = validateLocalScheduleInput(scheduledAtLocal);
      if (!check.ok) {
        setErrorMsg(check.error);
        return;
      }
      validatedScheduledIso = check.iso;
    }

    setIsSubmitting(true);
    setSubmitMode(mode);
    setErrorMsg(null);
    setRetryPublishError(null);
    if (mode === 'jpeg_exif') {
      setNeedsJpegFallback(false);
    }

    try {
      const orderedSelectedIds =
        shareScope === 'stack' && stack
          ? stack.eligibleItems
              .filter((item) => selectedStackIds.includes(item.imageId))
              .map((item) => item.imageId)
          : shareScope === 'custom'
          ? customItems.map((item) => item.imageId)
          : undefined;

      const res = await api.shareImageCivitaiDraft(image.id, {
        title: title.trim(),
        detail: detail.trim(),
        tags,
        modelVersionId: modelVersionId === '' ? null : Number(modelVersionId),
        targetDomain,
        uploadMode: mode,
        shareScope,
        selectedImageIds: orderedSelectedIds,
        publishMode,
        scheduledAt: validatedScheduledIso,
      });

      setCreatedResult(res);
      invalidateCivitaiScheduleCache();
      onDraftCreated(res.draft);

      const isMulti = res.shareScope === 'stack' || res.shareScope === 'custom';
      const multiKind = res.shareScope === 'custom' ? 'custom set' : 'stack';
      const scopeLabel = isMulti
        ? `${multiKind} (${res.uploadedCount ?? orderedSelectedIds?.length ?? 1} images${
            res.jpegFallbackCount ? ` · ${res.jpegFallbackCount} JPEG+EXIF` : ''
          })`
        : mode === 'jpeg_exif'
        ? 'JPEG+EXIF'
        : 'PNG';

      if (res.publishFailed) {
        onPushToast?.(
          `Saved Civitai draft #${res.postId}, but publishing needs retry.`,
          'warning'
        );
      } else if (res.publishMode === 'publish') {
        onPushToast?.(`Published Civitai post #${res.postId} (${scopeLabel})`, 'success');
      } else if (res.publishMode === 'schedule') {
        const when = formatScheduledLabel(res.scheduledAt);
        onPushToast?.(
          `Scheduled Civitai post #${res.postId}${when ? ` for ${when}` : ''}`,
          'success'
        );
      } else {
        onPushToast?.(`Created Civitai draft #${res.postId} (${scopeLabel})`, 'success');
      }
    } catch (err: unknown) {
      const isTooLarge = getErrorCode(err) === 'PAYLOAD_TOO_LARGE' || getErrorStatus(err) === 413;
      if (shareScope === 'single' && isTooLarge && mode === 'original_png') {
        setNeedsJpegFallback(true);
        setErrorMsg(
          getErrorMessage(err, 'Original PNG exceeded Civitai upload size limits. You can retry with high-quality JPEG + EXIF generation parameters.')
        );
      } else {
        setErrorMsg(getErrorMessage(err, 'Failed to share to Civitai.'));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  /** Retries publishing or scheduling an already-uploaded draft post without re-uploading images. */
  const handleRetryPublishExisting = async (
    action: 'publish' | 'schedule',
    scheduledAtIso?: string | null
  ) => {
    if (!createdResult || isRetryingPublish) return;
    setIsRetryingPublish(true);
    setRetryPublishError(null);
    try {
      const res = await api.publishOrScheduleCivitaiPost(createdResult.postId, {
        action,
        scheduledAt: action === 'schedule' ? scheduledAtIso ?? null : null,
      });
      const updatedDraft = res.draft ?? {
        ...createdResult.draft,
        status: res.status,
        scheduledAt: res.scheduledAt,
        publishedUrl: res.publishedUrl,
      };
      setCreatedResult({
        ...createdResult,
        publishMode: action,
        publishedUrl: res.publishedUrl,
        scheduledAt: res.scheduledAt,
        publishFailed: false,
        publishWarning: undefined,
        draft: updatedDraft,
      });
      invalidateCivitaiScheduleCache();
      onDraftCreated(updatedDraft);
      if (action === 'publish') {
        onPushToast?.(`Published Civitai post #${createdResult.postId}`, 'success');
      } else {
        const when = formatScheduledLabel(res.scheduledAt);
        onPushToast?.(
          `Scheduled Civitai post #${createdResult.postId}${when ? ` for ${when}` : ''}`,
          'success'
        );
      }
    } catch (err: unknown) {
      setRetryPublishError(getErrorMessage(err, 'Failed to update Civitai post publish state.'));
    } finally {
      setIsRetryingPublish(false);
    }
  };

  return {
    stack,
    shareScope,
    selectedStackIds,
    customItems,
    activeCandidates,
    activeEmbeddedResources,
    title,
    detail,
    tags,
    tagInput,
    setTagInput,
    modelVersionId,
    targetDomain,
    publishMode,
    scheduledAtLocal,
    isSubmitting,
    isRetryingPublish,
    retryPublishError,
    submitMode,
    errorMsg,
    needsJpegFallback,
    createdResult,
    handleChangeScope,
    handleChangeTitle,
    handleChangeDetail,
    handleChangeModelVersion,
    handleChangeDomain,
    handleChangePublishMode,
    handleChangeScheduledAtLocal,
    handleAddTag,
    handleRemoveTag,
    handleToggleStackId,
    handleSelectAllStackIds,
    handleToggleCustomItem,
    handleAddCustomItems,
    handleRemoveCustomIds,
    handleMoveCustomItem,
    handleClearCustomItems,
    handleSubmitDraft,
    handleRetryPublishExisting,
  };
}
