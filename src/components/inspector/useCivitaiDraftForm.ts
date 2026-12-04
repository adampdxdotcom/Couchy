import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client.ts';
import type {
  CivitaiDomain,
  CivitaiDraftRecord,
  CivitaiModelVersionCandidate,
  CivitaiShareDraftResponse,
  CivitaiShareEligibilityResponse,
  CivitaiShareUploadMode,
} from '../../shared/apiTypes.ts';
import type { ImageRecord } from '../../shared/types.ts';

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
  const stack = eligibility.stack ?? null;
  const initialScope: 'single' | 'stack' =
    !eligibility.eligible && stack?.eligible ? 'stack' : 'single';

  const [shareScope, setShareScope] = useState<'single' | 'stack'>(initialScope);
  const [selectedStackIds, setSelectedStackIds] = useState<number[]>(
    () => stack?.eligibleItems.map((i) => i.imageId) ?? []
  );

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

  const activeCandidates =
    shareScope === 'stack' && stackDerived
      ? stackDerived.candidateModelVersions
      : eligibility.candidateModelVersions;
  const activeEmbeddedResources =
    shareScope === 'stack' && stackDerived
      ? stackDerived.embeddedResourceNames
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
  const [targetDomain, setTargetDomain] = useState<CivitaiDomain>(
    (initialScope === 'stack' && stack ? stack.recommendedDomain : eligibility.recommendedDomain) ||
      'civitai.com'
  );

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitMode, setSubmitMode] = useState<CivitaiShareUploadMode>('original_png');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [needsJpegFallback, setNeedsJpegFallback] = useState(false);
  const [createdResult, setCreatedResult] = useState<CivitaiShareDraftResponse | null>(null);

  // Keep unedited form fields synced when switching single/stack mode or toggling stack checkboxes
  useEffect(() => {
    const nextPrefills =
      shareScope === 'stack' && stackDerived
        ? stackDerived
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
    if (!hasEditedDomain) setTargetDomain(nextPrefills.recommendedDomain || 'civitai.com');
  }, [
    shareScope,
    stackDerived,
    eligibility,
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

  const handleChangeScope = (nextScope: 'single' | 'stack') => {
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
    if (nextVal !== '') {
      const picked = activeCandidates.find((c) => c.modelVersionId === nextVal);
      if (picked?.domain === 'civitai.red') {
        setTargetDomain('civitai.red');
      }
    }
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

  const handleSubmitDraft = async (mode: CivitaiShareUploadMode) => {
    if (isSubmitting) return;
    if (shareScope === 'stack' && selectedStackIds.length === 0) {
      setErrorMsg('Select at least 1 eligible stack image to upload.');
      return;
    }

    setIsSubmitting(true);
    setSubmitMode(mode);
    setErrorMsg(null);
    if (mode === 'jpeg_exif') {
      setNeedsJpegFallback(false);
    }

    try {
      const orderedSelectedIds =
        shareScope === 'stack' && stack
          ? stack.eligibleItems
              .filter((item) => selectedStackIds.includes(item.imageId))
              .map((item) => item.imageId)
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
      });

      setCreatedResult(res);
      onDraftCreated(res.draft);

      if (res.shareScope === 'stack') {
        const count = res.uploadedCount ?? orderedSelectedIds?.length ?? 1;
        const fb = res.jpegFallbackCount ? ` · ${res.jpegFallbackCount} JPEG+EXIF` : '';
        onPushToast?.(
          `Created Civitai stack draft #${res.postId} (${count} images${fb})`,
          'success'
        );
      } else {
        onPushToast?.(
          `Created Civitai draft #${res.postId} (${mode === 'jpeg_exif' ? 'JPEG+EXIF' : 'PNG'})`,
          'success'
        );
      }
    } catch (err: any) {
      const isTooLarge = err?.code === 'PAYLOAD_TOO_LARGE' || err?.status === 413;
      if (shareScope === 'single' && isTooLarge && mode === 'original_png') {
        setNeedsJpegFallback(true);
        setErrorMsg(
          err?.message ||
            'Original PNG exceeded Civitai upload size limits. You can retry with high-quality JPEG + EXIF generation parameters.'
        );
      } else {
        setErrorMsg(err?.message || 'Failed to create Civitai draft.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return {
    stack,
    shareScope,
    selectedStackIds,
    activeCandidates,
    activeEmbeddedResources,
    title,
    detail,
    tags,
    tagInput,
    setTagInput,
    modelVersionId,
    targetDomain,
    isSubmitting,
    submitMode,
    errorMsg,
    needsJpegFallback,
    createdResult,
    handleChangeScope,
    handleChangeTitle,
    handleChangeDetail,
    handleChangeModelVersion,
    handleChangeDomain,
    handleAddTag,
    handleRemoveTag,
    handleToggleStackId,
    handleSelectAllStackIds,
    handleSubmitDraft,
  };
}
