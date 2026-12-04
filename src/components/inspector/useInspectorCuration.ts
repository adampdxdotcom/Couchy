import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client.ts';
import type { ImageRecord } from '../../shared/types.ts';
import {
  getOrderedVisibleSeriesItems,
  type InspectorVisibilityFilter,
} from './inspectorNavigation.ts';
import type { InspectorDetailData } from './useInspectorState.ts';

export interface InspectorCurationFeedback {
  text: string;
  tone?: 'info' | 'warning' | 'success';
  undoImageId?: number;
  undoWasStackStep?: boolean;
}

interface UseInspectorCurationParams {
  activeImage: ImageRecord;
  outerCardId: number;
  seriesContextId: number | null;
  slotASeriesContextId: number | null;
  effectiveGalleryFilter: InspectorVisibilityFilter;
  setDetailData: React.Dispatch<React.SetStateAction<InspectorDetailData | null>>;
  setSelectedIterationId: React.Dispatch<React.SetStateAction<number>>;
  refreshActiveDetail: (targetId?: number, explicitSeriesId?: number | null) => void;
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
 * Manages optimistic rating, favorite, reject (with stack-step vs. card auto-advance),
 * undo-reject, and transient curation feedback toasts inside the Image Inspector.
 */
export function useInspectorCuration({
  activeImage,
  outerCardId,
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
}: UseInspectorCurationParams) {
  const [curationFeedback, setCurationFeedback] = useState<InspectorCurationFeedback | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showCurationFeedback = useCallback((next: InspectorCurationFeedback) => {
    setCurationFeedback(next);
    if (feedbackTimerRef.current) {
      clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = setTimeout(() => {
      setCurationFeedback(null);
      feedbackTimerRef.current = null;
    }, next.undoImageId ? 4500 : 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) {
        clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const handleRateActiveImage = useCallback(
    async (targetRating: number) => {
      const nextRating =
        targetRating === 0 ? 0 : activeImage.rating === targetRating ? 0 : targetRating;

      setDetailData((prev) =>
        prev?.image
          ? {
              ...prev,
              image: {
                ...prev.image,
                rating: nextRating,
                seriesItems: prev.image.seriesItems?.map((si) =>
                  si.imageId === activeImage.id ? { ...si, rating: nextRating } : si
                ),
              },
            }
          : prev
      );
      showCurationFeedback({
        text: nextRating > 0 ? `Rated ★ ${nextRating}` : 'Rating cleared',
        tone: 'info',
      });

      if (onRateImage) {
        await onRateImage(activeImage.id, nextRating);
      } else {
        await api.updateImageAnnotations(activeImage.id, { rating: nextRating });
        await onUpdated();
      }
    },
    [activeImage.id, activeImage.rating, onRateImage, onUpdated, setDetailData, showCurationFeedback]
  );

  const handleToggleFavoriteActiveImage = useCallback(async () => {
    const nextFavorite = !activeImage.isFavorite;
    setDetailData((prev) =>
      prev?.image
        ? {
            ...prev,
            image: {
              ...prev.image,
              isFavorite: nextFavorite,
              seriesItems: prev.image.seriesItems?.map((si) => ({
                ...si,
                isFavorite:
                  si.imageId === activeImage.id
                    ? nextFavorite
                    : nextFavorite
                    ? false
                    : si.isFavorite,
              })),
            },
          }
        : prev
    );
    showCurationFeedback({
      text: nextFavorite ? 'Added to Favorites' : 'Removed from Favorites',
      tone: 'success',
    });

    if (onToggleFavoriteImage) {
      await onToggleFavoriteImage(activeImage.id, nextFavorite, seriesContextId);
    } else {
      await api.updateImageAnnotations(activeImage.id, {
        isFavorite: nextFavorite,
        ...(seriesContextId ? { seriesId: seriesContextId } : {}),
      });
      await onUpdated();
    }
    refreshActiveDetail(activeImage.id, seriesContextId);
  }, [
    activeImage.id,
    activeImage.isFavorite,
    onToggleFavoriteImage,
    onUpdated,
    refreshActiveDetail,
    seriesContextId,
    setDetailData,
    showCurationFeedback,
  ]);

  const handleRejectActiveImage = useCallback(
    async (autoAdvance: boolean) => {
      const targetId = activeImage.id;
      const nextRejected = !activeImage.isRejected;

      if (!nextRejected) {
        setDetailData((prev) =>
          prev?.image
            ? {
                ...prev,
                image: {
                  ...prev.image,
                  isRejected: false,
                  seriesItems: prev.image.seriesItems?.map((si) =>
                    si.imageId === targetId ? { ...si, isRejected: false } : si
                  ),
                },
              }
            : prev
        );
        showCurationFeedback({ text: 'Restored from Rejected', tone: 'success' });
        if (onRejectImage) {
          await onRejectImage(targetId, false);
        } else {
          await api.updateImageAnnotations(targetId, { isRejected: false });
          await onUpdated();
        }
        return;
      }

      const seriesItems = activeImage.seriesItems || [];
      const orderedVisible = getOrderedVisibleSeriesItems(seriesItems, effectiveGalleryFilter);
      const visibleIdx = orderedVisible.findIndex((it) => it.imageId === targetId);
      const remainingVisible = orderedVisible.filter((it) => it.imageId !== targetId);

      // Rejecting a step inside a multi-item stack advances to the next visible chronological step
      if (autoAdvance && remainingVisible.length > 0 && visibleIdx >= 0) {
        const nextStep =
          orderedVisible[visibleIdx + 1] || orderedVisible[visibleIdx - 1] || remainingVisible[0];
        const rawStepIdx = seriesItems.findIndex((it) => it.imageId === targetId);
        setDetailData((prev) =>
          prev?.image
            ? {
                ...prev,
                image: {
                  ...prev.image,
                  seriesItems: prev.image.seriesItems?.map((si) =>
                    si.imageId === targetId ? { ...si, isRejected: true } : si
                  ),
                },
              }
            : prev
        );
        showCurationFeedback({
          text: `Rejected Step #${rawStepIdx >= 0 ? rawStepIdx + 1 : visibleIdx + 1}`,
          tone: 'warning',
          undoImageId: targetId,
          undoWasStackStep: true,
        });
        await api.updateImageAnnotations(targetId, { isRejected: true });
        setSelectedIterationId(nextStep.imageId);
        await onUpdated();
        return;
      }

      // Rejecting a standalone image (or final visible step): auto-advance to next/prev gallery card
      if (autoAdvance && onAdvanceAfterReject) {
        showCurationFeedback({
          text: 'Image rejected',
          tone: 'warning',
          undoImageId: targetId,
          undoWasStackStep: false,
        });
        onAdvanceAfterReject(outerCardId);
        if (onRejectImage) {
          await onRejectImage(targetId, true);
        } else {
          await api.updateImageAnnotations(targetId, { isRejected: true });
          await onUpdated();
        }
        return;
      }

      setDetailData((prev) =>
        prev?.image
          ? {
              ...prev,
              image: {
                ...prev.image,
                isRejected: true,
                seriesItems: prev.image.seriesItems?.map((si) =>
                  si.imageId === targetId ? { ...si, isRejected: true } : si
                ),
              },
            }
          : prev
      );
      showCurationFeedback({
        text: 'Image rejected',
        tone: 'warning',
        undoImageId: targetId,
        undoWasStackStep: false,
      });
      if (onRejectImage) {
        await onRejectImage(targetId, true);
      } else {
        await api.updateImageAnnotations(targetId, { isRejected: true });
        await onUpdated();
      }
    },
    [
      activeImage.id,
      activeImage.isRejected,
      activeImage.seriesItems,
      effectiveGalleryFilter,
      onAdvanceAfterReject,
      onRejectImage,
      onUpdated,
      outerCardId,
      setDetailData,
      setSelectedIterationId,
      showCurationFeedback,
    ]
  );

  const handleUndoReject = useCallback(
    async (undoImageId: number, wasStackStep?: boolean) => {
      setCurationFeedback(null);
      if (onRejectImage) {
        await onRejectImage(undoImageId, false);
      } else {
        await api.updateImageAnnotations(undoImageId, { isRejected: false });
        await onUpdated();
      }
      if (wasStackStep) {
        setSelectedIterationId(undoImageId);
        refreshActiveDetail(undoImageId, slotASeriesContextId);
      } else if (onNavigateToImage) {
        onNavigateToImage(undoImageId);
      }
    },
    [
      onNavigateToImage,
      onRejectImage,
      onUpdated,
      refreshActiveDetail,
      setSelectedIterationId,
      slotASeriesContextId,
    ]
  );

  return {
    curationFeedback,
    setCurationFeedback,
    handleRateActiveImage,
    handleToggleFavoriteActiveImage,
    handleRejectActiveImage,
    handleUndoReject,
  };
}
