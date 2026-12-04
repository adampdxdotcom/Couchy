import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client.ts';
import { findAttachedGhostsForImage, getGalleryCardKey } from '../../shared/utils.ts';
import {
  DEFAULT_INSPECTOR_VISIBILITY_FILTER,
  resolveInspectorNavigationTargets,
  type InspectorPhotoNavTarget,
  type InspectorVisibilityFilter,
} from './inspectorNavigation.ts';
import type { ImageRecord, QueuedGhostCardItem } from '../../shared/types.ts';
import { useInspectorCuration, type InspectorCurationFeedback } from './useInspectorCuration.ts';
import {
  buildEditableGenParamsFromImage,
  useInspectorReproduction,
  type InspectorEditableGenParams,
} from './useInspectorReproduction.ts';
import {
  buildImageRecordFromSeriesStep,
  useInspectorSplitCompare,
} from './useInspectorSplitCompare.ts';
import { useInspectorKeyboardShortcuts } from './useInspectorKeyboardShortcuts.ts';

export { buildEditableGenParamsFromImage };
export type { InspectorCurationFeedback, InspectorEditableGenParams };

export interface InspectorDetailData {
  image?: ImageRecord;
  rawMetadata: Record<string, string>;
  visualWorkflowJson: string | null;
  apiWorkflowJson: string | null;
}

interface UseInspectorStateParams {
  image: ImageRecord;
  initialIterationId?: number | null;
  galleryCards?: ImageRecord[];
  galleryFilter?: InspectorVisibilityFilter;
  ghostItems: QueuedGhostCardItem[];
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  onSelectGalleryCard?: (
    cardId: number,
    iterationId?: number | null,
    seriesId?: number | null
  ) => void;
  onUpdated: () => void | Promise<void>;
  onRateImage?: (imageId: number, rating: number) => Promise<void> | void;
  onToggleFavoriteImage?: (
    imageId: number,
    nextFavorite: boolean,
    seriesId?: number | null
  ) => Promise<void> | void;
  onRejectImage?: (imageId: number, nextRejected: boolean) => Promise<void> | void;
  onAdvanceAfterReject?: (rejectedCardId: number) => void;
  onNavigateToImage?: (imageId: number) => void;
}

/**
 * Coordinates inspector active-image detail fetching, navigation & preloading,
 * pending-ghost refresh, and composes focused curation, reproduction,
 * split-compare, and keyboard shortcut hooks.
 */
export function useInspectorState({
  image,
  initialIterationId = null,
  galleryCards = [],
  galleryFilter,
  ghostItems,
  onClose,
  onPrev,
  onNext,
  onSelectGalleryCard,
  onUpdated,
  onRateImage,
  onToggleFavoriteImage,
  onRejectImage,
  onAdvanceAfterReject,
  onNavigateToImage,
}: UseInspectorStateParams) {
  const sortBy = galleryFilter?.sortBy ?? DEFAULT_INSPECTOR_VISIBILITY_FILTER.sortBy;
  const rejectedMode =
    galleryFilter?.rejectedMode ?? DEFAULT_INSPECTOR_VISIBILITY_FILTER.rejectedMode;
  const archivedMode =
    galleryFilter?.archivedMode ?? DEFAULT_INSPECTOR_VISIBILITY_FILTER.archivedMode;
  const effectiveGalleryFilter = useMemo<InspectorVisibilityFilter>(
    () => ({ sortBy, rejectedMode, archivedMode }),
    [sortBy, rejectedMode, archivedMode]
  );

  const [isFullScreen, setIsFullScreen] = useState(false);
  const [loupeEnabled, setLoupeEnabled] = useState(false);
  const [showShortcutsHelp, setShowShortcutsHelp] = useState(false);
  const [showSeriesMiniGallery, setShowSeriesMiniGallery] = useState(false);

  const [selectedIterationId, setSelectedIterationId] = useState<number>(
    initialIterationId ?? image.id
  );
  const prevOuterCardKeyRef = useRef<string>(getGalleryCardKey(image));
  const [slotASeriesContextId, setSlotASeriesContextId] = useState<number | null>(
    image.seriesId ?? null
  );
  const [detailData, setDetailData] = useState<InspectorDetailData | null>(null);
  const detailCacheRef = useRef<Map<number, InspectorDetailData>>(new Map());
  const detailFetchSeqRef = useRef<number>(0);

  const knownSeriesItems =
    detailData?.image?.seriesItems && detailData.image.seriesItems.length > 0
      ? detailData.image.seriesItems
      : image.seriesItems || [];

  const cachedSelectedDetail = detailCacheRef.current.get(selectedIterationId);
  const matchingSeriesStep = knownSeriesItems.find((si) => si.imageId === selectedIterationId);

  // Never flash back to the original poster image while switching between steps in a series stack
  const activeImage: ImageRecord =
    detailData?.image && detailData.image.id === selectedIterationId
      ? detailData.image
      : cachedSelectedDetail?.image && cachedSelectedDetail.image.id === selectedIterationId
      ? cachedSelectedDetail.image
      : galleryCards.find((img) => img.id === selectedIterationId) ||
        (matchingSeriesStep
          ? buildImageRecordFromSeriesStep(
              detailData?.image || image,
              matchingSeriesStep,
              knownSeriesItems
            )
          : image);
  const seriesContextId = slotASeriesContextId ?? activeImage.seriesId ?? null;

  const syncFromDetailImageRef = useRef<(img: ImageRecord) => void>(() => {});

  const refreshActiveDetail = useCallback(
    (
      targetId = selectedIterationId,
      explicitSeriesId: number | null = seriesContextId
    ) => {
      const seq = ++detailFetchSeqRef.current;
      api
        .getImageDetail(targetId, explicitSeriesId)
        .then((res) => {
          const nextDetail: InspectorDetailData = {
            image: res.image,
            rawMetadata: res.rawMetadata,
            visualWorkflowJson: res.visualWorkflowJson,
            apiWorkflowJson: res.apiWorkflowJson,
          };
          detailCacheRef.current.set(res.image.id, nextDetail);
          // Ignore stale responses if the user already switched to another step
          if (seq !== detailFetchSeqRef.current) return;

          setDetailData(nextDetail);
          if (res.image.seriesId && res.image.seriesId !== explicitSeriesId) {
            setSlotASeriesContextId(res.image.seriesId);
          }
          syncFromDetailImageRef.current(res.image);
        })
        .catch(() => {});
    },
    [selectedIterationId, seriesContextId]
  );

  const reproduction = useInspectorReproduction({
    initialImage: image,
    activeImage,
    refreshActiveDetail,
    onUpdated,
  });
  syncFromDetailImageRef.current = reproduction.syncFromDetailImage;

  const splitCompare = useInspectorSplitCompare({
    image,
    activeImage,
    selectedIterationId,
    seriesContextId,
    slotASeriesContextId,
    knownSeriesItems,
    galleryCards,
    setSelectedIterationId,
    setSlotASeriesContextId,
    setDetailData,
    setIsFullScreen,
    setShowSeriesMiniGallery,
    refreshActiveDetail,
    onUpdated,
  });

  const curation = useInspectorCuration({
    activeImage,
    outerCardId: image.id,
    seriesContextId,
    slotASeriesContextId,
    effectiveGalleryFilter,
    setDetailData,
    setSelectedIterationId,
    refreshActiveDetail,
    onUpdated,
    onRateImage,
    onToggleFavoriteImage,
    onRejectImage,
    onAdvanceAfterReject,
    onNavigateToImage,
  });

  // Sync selectedIterationId and reset per-card state when outer card or initial step changes
  useEffect(() => {
    const outerCardKey = getGalleryCardKey(image);
    const outerChanged = prevOuterCardKeyRef.current !== outerCardKey;
    prevOuterCardKeyRef.current = outerCardKey;
    const targetId = initialIterationId ?? image.id;

    if (outerChanged) {
      detailCacheRef.current.clear();
      setDetailData(null);
      setSlotASeriesContextId(image.seriesId ?? null);
      reproduction.resetFromOuterImage(image);
      setShowSeriesMiniGallery(false);
      splitCompare.resetSplitCompare();
    }
    setSelectedIterationId(targetId);
  }, [image.id, image.seriesId, initialIterationId]);

  const navTargets = useMemo(
    () =>
      resolveInspectorNavigationTargets({
        activeImageId: activeImage.id,
        activeSeriesItems: knownSeriesItems,
        cardImageId: image.id,
        cardSeriesId: image.seriesId ?? null,
        galleryCards,
        filter: effectiveGalleryFilter,
      }),
    [
      activeImage.id,
      effectiveGalleryFilter,
      galleryCards,
      image.id,
      image.seriesId,
      knownSeriesItems,
    ]
  );

  const applyPhotoNavTarget = useCallback(
    (target: InspectorPhotoNavTarget) => {
      if (target.type === 'step') {
        setSelectedIterationId(target.imageId);
      } else if (onSelectGalleryCard) {
        onSelectGalleryCard(target.cardId, target.iterationId, target.seriesId ?? null);
      }
    },
    [onSelectGalleryCard]
  );

  const handlePrevPhoto = useMemo(() => {
    if (navTargets.prevPhoto) {
      const target = navTargets.prevPhoto;
      return () => applyPhotoNavTarget(target);
    }
    return onPrev;
  }, [applyPhotoNavTarget, navTargets.prevPhoto, onPrev]);

  const handleNextPhoto = useMemo(() => {
    if (navTargets.nextPhoto) {
      const target = navTargets.nextPhoto;
      return () => applyPhotoNavTarget(target);
    }
    return onNext;
  }, [applyPhotoNavTarget, navTargets.nextPhoto, onNext]);

  const handlePrevStack = useMemo(() => {
    if (navTargets.prevStackCardId !== null && onSelectGalleryCard) {
      const cardId = navTargets.prevStackCardId;
      const seriesId = navTargets.prevStackSeriesId ?? null;
      return () => onSelectGalleryCard(cardId, null, seriesId);
    }
    return onPrev;
  }, [navTargets.prevStackCardId, navTargets.prevStackSeriesId, onPrev, onSelectGalleryCard]);

  const handleNextStack = useMemo(() => {
    if (navTargets.nextStackCardId !== null && onSelectGalleryCard) {
      const cardId = navTargets.nextStackCardId;
      const seriesId = navTargets.nextStackSeriesId ?? null;
      return () => onSelectGalleryCard(cardId, null, seriesId);
    }
    return onNext;
  }, [navTargets.nextStackCardId, navTargets.nextStackSeriesId, onNext, onSelectGalleryCard]);

  // Background-prefetch adjacent chronological photos (in-stack or cross-stack) for snappy navigation
  useEffect(() => {
    const neighborUrls = [
      navTargets.prevPhoto?.originalUrl,
      navTargets.nextPhoto?.originalUrl,
    ].filter((url): url is string => Boolean(url));
    if (neighborUrls.length === 0) return;

    const preloaders = neighborUrls.map((url) => {
      const preloadImg = new Image();
      preloadImg.referrerPolicy = 'no-referrer';
      preloadImg.src = url;
      return preloadImg;
    });
    return () => {
      preloaders.forEach((preloadImg) => {
        preloadImg.src = '';
      });
    };
  }, [navTargets.prevPhoto?.originalUrl, navTargets.nextPhoto?.originalUrl]);

  const matchingPendingGhosts = findAttachedGhostsForImage(activeImage, ghostItems);
  const prevPendingCountRef = useRef<number>(matchingPendingGhosts.length);

  useEffect(() => {
    reproduction.clearReproStatus();
    refreshActiveDetail(selectedIterationId, slotASeriesContextId);
  }, [selectedIterationId, slotASeriesContextId, image.id, image.seriesId, image.seriesCount]);

  // Refresh active detail immediately when a pending series iteration completes and leaves the queue
  useEffect(() => {
    if (
      prevPendingCountRef.current > 0 &&
      matchingPendingGhosts.length < prevPendingCountRef.current
    ) {
      const nextSeriesPreference =
        activeImage.seriesKind === 'multi_shot' ? null : slotASeriesContextId;
      refreshActiveDetail(selectedIterationId, nextSeriesPreference);
    }
    prevPendingCountRef.current = matchingPendingGhosts.length;
  }, [
    activeImage.seriesKind,
    matchingPendingGhosts.length,
    refreshActiveDetail,
    selectedIterationId,
    slotASeriesContextId,
  ]);

  useInspectorKeyboardShortcuts({
    seriesItemCount: activeImage.seriesItems?.length || 0,
    pendingGhostCount: matchingPendingGhosts.length,
    isFullScreen,
    isSplitMode: splitCompare.isSplitMode,
    showComparePicker: splitCompare.showComparePicker,
    showSeriesMiniGallery,
    showShortcutsHelp,
    setIsFullScreen,
    setLoupeEnabled,
    setIsSplitMode: splitCompare.setIsSplitMode,
    setShowComparePicker: splitCompare.setShowComparePicker,
    setShowSeriesMiniGallery,
    setShowShortcutsHelp,
    onClose,
    handlePrevPhoto,
    handleNextPhoto,
    handlePrevStack,
    handleNextStack,
    handleRateActiveImage: curation.handleRateActiveImage,
    handleToggleFavoriteActiveImage: curation.handleToggleFavoriteActiveImage,
    handleRejectActiveImage: curation.handleRejectActiveImage,
  });

  return {
    isFullScreen,
    setIsFullScreen,
    loupeEnabled,
    setLoupeEnabled,
    showShortcutsHelp,
    setShowShortcutsHelp,
    ...curation,
    selectedIterationId,
    setSelectedIterationId,
    detailData,
    setDetailData,
    editablePositivePrompt: reproduction.editablePositivePrompt,
    setEditablePositivePrompt: reproduction.setEditablePositivePrompt,
    editableLoras: reproduction.editableLoras,
    setEditableLoras: reproduction.setEditableLoras,
    editableGenParams: reproduction.editableGenParams,
    setEditableGenParams: reproduction.setEditableGenParams,
    notes: reproduction.notes,
    setNotes: reproduction.setNotes,
    isRunningWorkflow: reproduction.isRunningWorkflow,
    isUpscalingImage: reproduction.isUpscalingImage,
    reproStatusMsg: reproduction.reproStatusMsg,
    reproStatusIsError: reproduction.reproStatusIsError,
    showSeriesMiniGallery,
    setShowSeriesMiniGallery,
    isSplitMode: splitCompare.isSplitMode,
    setIsSplitMode: splitCompare.setIsSplitMode,
    compareSelection: splitCompare.compareSelection,
    setCompareSelection: splitCompare.setCompareSelection,
    compareDetailImage: splitCompare.compareDetailImage,
    setCompareDetailImage: splitCompare.setCompareDetailImage,
    showComparePicker: splitCompare.showComparePicker,
    setShowComparePicker: splitCompare.setShowComparePicker,
    activeImage,
    seriesContextId,
    compareImage: splitCompare.compareImage,
    currentMegapixels: reproduction.currentMegapixels,
    upscaleTargetMp: reproduction.upscaleTargetMp,
    setUpscaleTargetMp: reproduction.setUpscaleTargetMp,
    estimatedUpscaleDims: reproduction.estimatedUpscaleDims,
    matchingPendingGhosts,
    refreshActiveDetail,
    handleSaveNotes: reproduction.handleSaveNotes,
    handleRunWorkflow: reproduction.handleRunWorkflow,
    handleUpscaleImage: reproduction.handleUpscaleImage,
    handleEnterSplitMode: splitCompare.handleEnterSplitMode,
    handleSwapSplitSlots: splitCompare.handleSwapSplitSlots,
    handleSplitAnnotationRefresh: splitCompare.handleSplitAnnotationRefresh,
    handlePrevPhoto,
    handleNextPhoto,
    handlePrevStack,
    handleNextStack,
  };
}
