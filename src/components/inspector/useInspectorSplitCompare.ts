import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client.ts';
import type { ImageRecord } from '../../shared/types.ts';
import { pickDefaultCompareImageId } from './splitCompareUtils.ts';
import type { InspectorDetailData } from './useInspectorState.ts';

type SeriesStepItem = NonNullable<ImageRecord['seriesItems']>[number];

/** Builds an instant fallback ImageRecord from a lightweight series step before full detail loads. */
export function buildImageRecordFromSeriesStep(
  baseImage: ImageRecord,
  step: SeriesStepItem,
  knownSeriesItems: SeriesStepItem[]
): ImageRecord {
  return {
    ...baseImage,
    id: step.imageId,
    filename: step.filename,
    thumbnailUrl: step.thumbnailUrl,
    originalUrl: step.originalUrl,
    width: step.width || baseImage.width,
    height: step.height || baseImage.height,
    isFavorite: step.isFavorite,
    rating: step.rating,
    isRejected: Boolean(step.isRejected),
    isArchived: Boolean(step.isArchived),
    createdAt: step.createdAt || baseImage.createdAt,
    chatSnapshot: step.chatSnapshot || [],
    isUploadedReference: Boolean(step.isUploadedReference),
    seriesItems: knownSeriesItems,
  };
}

interface UseInspectorSplitCompareParams {
  image: ImageRecord;
  activeImage: ImageRecord;
  selectedIterationId: number;
  seriesContextId: number | null;
  slotASeriesContextId: number | null;
  knownSeriesItems: SeriesStepItem[];
  galleryCards: ImageRecord[];
  setSelectedIterationId: React.Dispatch<React.SetStateAction<number>>;
  setSlotASeriesContextId: React.Dispatch<React.SetStateAction<number | null>>;
  setDetailData: React.Dispatch<React.SetStateAction<InspectorDetailData | null>>;
  setIsFullScreen: React.Dispatch<React.SetStateAction<boolean>>;
  setShowSeriesMiniGallery: React.Dispatch<React.SetStateAction<boolean>>;
  refreshActiveDetail: (targetId?: number, explicitSeriesId?: number | null) => void;
  onUpdated: () => void | Promise<void>;
}

/**
 * Manages A/B split-compare selection, Slot B detail fetching, slot swapping,
 * and synchronized annotation refreshes.
 */
export function useInspectorSplitCompare({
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
}: UseInspectorSplitCompareParams) {
  const [isSplitMode, setIsSplitMode] = useState(false);
  const [compareSelection, setCompareSelection] = useState<{
    imageId: number;
    seriesId: number | null;
  } | null>(null);
  const [compareDetailImage, setCompareDetailImage] = useState<ImageRecord | null>(null);
  const [showComparePicker, setShowComparePicker] = useState(false);

  const matchingCompareStep = compareSelection
    ? knownSeriesItems.find((si) => si.imageId === compareSelection.imageId)
    : undefined;
  const compareImage: ImageRecord | null = compareSelection
    ? compareDetailImage && compareDetailImage.id === compareSelection.imageId
      ? compareDetailImage
      : galleryCards.find((img) => img.id === compareSelection.imageId) ||
        (matchingCompareStep
          ? buildImageRecordFromSeriesStep(image, matchingCompareStep, knownSeriesItems)
          : null)
    : null;

  const refreshCompareDetail = useCallback(
    (sel = compareSelection) => {
      if (!sel) {
        setCompareDetailImage(null);
        return;
      }
      api
        .getImageDetail(sel.imageId, sel.seriesId)
        .then((res) => {
          setCompareDetailImage(res.image);
        })
        .catch(() => {});
    },
    [compareSelection]
  );

  useEffect(() => {
    if (!isSplitMode || !compareSelection) return;
    refreshCompareDetail(compareSelection);
  }, [isSplitMode, compareSelection?.imageId, compareSelection?.seriesId]);

  const resetSplitCompare = useCallback(() => {
    setIsSplitMode(false);
    setCompareSelection(null);
    setCompareDetailImage(null);
    setShowComparePicker(false);
  }, []);

  const handleEnterSplitMode = () => {
    if (!compareSelection) {
      const smartBId = pickDefaultCompareImageId(activeImage);
      if (smartBId) {
        setCompareSelection({
          imageId: smartBId,
          seriesId: seriesContextId,
        });
      }
    }
    setIsFullScreen(false);
    setShowSeriesMiniGallery(false);
    setIsSplitMode(true);
  };

  const handleSwapSplitSlots = () => {
    if (!compareImage) return;
    const prevA = activeImage;
    const prevASeries = seriesContextId;
    const prevB = compareImage;
    const prevBSeries = compareSelection?.seriesId ?? prevB.seriesId ?? null;

    setSelectedIterationId(prevB.id);
    setSlotASeriesContextId(prevBSeries);
    setDetailData({
      image: prevB,
      rawMetadata: {},
      visualWorkflowJson: null,
      apiWorkflowJson: null,
    });

    setCompareSelection({ imageId: prevA.id, seriesId: prevASeries });
    setCompareDetailImage(prevA);
  };

  const handleSplitAnnotationRefresh = () => {
    refreshActiveDetail(selectedIterationId, slotASeriesContextId);
    refreshCompareDetail(compareSelection);
    onUpdated();
  };

  return {
    isSplitMode,
    setIsSplitMode,
    compareSelection,
    setCompareSelection,
    compareDetailImage,
    setCompareDetailImage,
    showComparePicker,
    setShowComparePicker,
    compareImage,
    resetSplitCompare,
    handleEnterSplitMode,
    handleSwapSplitSlots,
    handleSplitAnnotationRefresh,
  };
}
