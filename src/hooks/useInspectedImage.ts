import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.ts';
import type { ImageRecord } from '../shared/types.ts';

interface UseInspectedImageOptions {
  images: ImageRecord[];
  infiniteScroll: boolean;
  currentGalleryPage: number;
  hasMoreGalleryImages: boolean;
  loadAdjacentPageForInspector: (direction: 'prev' | 'next') => Promise<ImageRecord | null>;
}

/**
 * Manages lightbox/inspector selection state, out-of-page fallback fetching,
 * parent-card resolution for series items, and prev/next gallery paging.
 */
export function useInspectedImage({
  images,
  infiniteScroll,
  currentGalleryPage,
  hasMoreGalleryImages,
  loadAdjacentPageForInspector,
}: UseInspectedImageOptions) {
  const [inspectedImageId, setInspectedImageId] = useState<number | null>(null);
  const [inspectedSeriesId, setInspectedSeriesId] = useState<number | null>(null);
  const [inspectedIterationId, setInspectedIterationId] = useState<number | null>(null);
  const [inspectedFallbackImage, setInspectedFallbackImage] = useState<ImageRecord | null>(null);

  const openInspectedImage = useCallback(
    (
      cardId: number | null,
      iterationId: number | null = null,
      seedRecord: ImageRecord | null = null,
      seriesId: number | null | undefined = undefined
    ) => {
      const resolvedSeriesId =
        cardId === null
          ? null
          : seriesId !== undefined
          ? seriesId
          : seedRecord?.seriesId ?? null;
      setInspectedImageId(cardId);
      setInspectedSeriesId(resolvedSeriesId);
      setInspectedIterationId(cardId === null ? null : iterationId);
      if (cardId === null) {
        setInspectedFallbackImage(null);
      } else if (seedRecord && seedRecord.id === cardId) {
        setInspectedFallbackImage(seedRecord);
      }
    },
    []
  );

  // Resolves either a top-level gallery card or a nested series iteration to open in the inspector
  const openImageById = useCallback(
    (targetId: number) => {
      const parentCard = images.find(
        (c) => c.id === targetId || c.seriesItems?.some((si) => si.imageId === targetId)
      );
      if (parentCard) {
        openInspectedImage(parentCard.id, parentCard.id === targetId ? null : targetId);
      } else {
        openInspectedImage(targetId, null);
      }
    },
    [images, openInspectedImage]
  );

  const matchesInspectedCard = useCallback(
    (img: ImageRecord) =>
      img.id === inspectedImageId &&
      (inspectedSeriesId === null || (img.seriesId ?? null) === inspectedSeriesId),
    [inspectedImageId, inspectedSeriesId]
  );

  const inspectedFromGallery = useMemo(() => {
    if (inspectedImageId === null) return null;
    return (
      images.find(matchesInspectedCard) ||
      images.find((i) => i.id === inspectedImageId) ||
      null
    );
  }, [images, inspectedImageId, matchesInspectedCard]);

  // Fetch full record on demand when opening an image ID outside the active gallery page
  useEffect(() => {
    if (inspectedImageId === null) {
      setInspectedFallbackImage(null);
      return;
    }
    if (inspectedFromGallery) return;
    if (
      inspectedFallbackImage?.id === inspectedImageId &&
      (inspectedSeriesId === null || (inspectedFallbackImage.seriesId ?? null) === inspectedSeriesId)
    ) {
      return;
    }

    let cancelled = false;
    api
      .getImageDetail(inspectedImageId, inspectedSeriesId)
      .then((res) => {
        if (!cancelled && res.image) {
          setInspectedFallbackImage(res.image);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setInspectedImageId(null);
          setInspectedSeriesId(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    inspectedImageId,
    inspectedSeriesId,
    inspectedFromGallery,
    inspectedFallbackImage?.id,
    inspectedFallbackImage?.seriesId,
  ]);

  const inspectedImage =
    inspectedFromGallery ||
    (inspectedFallbackImage && inspectedFallbackImage.id === inspectedImageId
      ? inspectedFallbackImage
      : null);

  const inspectedIdx = useMemo(() => {
    if (inspectedImageId === null) return -1;
    const exactIdx = images.findIndex(matchesInspectedCard);
    return exactIdx >= 0 ? exactIdx : images.findIndex((i) => i.id === inspectedImageId);
  }, [images, inspectedImageId, matchesInspectedCard]);

  const onPrev = useMemo(() => {
    if (inspectedIdx > 0) {
      return () => {
        const prevCard = images[inspectedIdx - 1];
        openInspectedImage(prevCard.id, null, prevCard, prevCard.seriesId ?? null);
      };
    }
    if (inspectedIdx === 0 && !infiniteScroll && currentGalleryPage > 1) {
      return () => {
        void loadAdjacentPageForInspector('prev').then((target) => {
          if (target) openInspectedImage(target.id, null, target, target.seriesId ?? null);
        });
      };
    }
    return undefined;
  }, [
    inspectedIdx,
    images,
    infiniteScroll,
    currentGalleryPage,
    loadAdjacentPageForInspector,
    openInspectedImage,
  ]);

  const onNext = useMemo(() => {
    if (inspectedIdx >= 0 && inspectedIdx < images.length - 1) {
      return () => {
        const nextCard = images[inspectedIdx + 1];
        openInspectedImage(nextCard.id, null, nextCard, nextCard.seriesId ?? null);
      };
    }
    if (inspectedIdx === images.length - 1 && hasMoreGalleryImages) {
      return () => {
        void loadAdjacentPageForInspector('next').then((target) => {
          if (target) openInspectedImage(target.id, null, target, target.seriesId ?? null);
        });
      };
    }
    return undefined;
  }, [
    inspectedIdx,
    images,
    hasMoreGalleryImages,
    loadAdjacentPageForInspector,
    openInspectedImage,
  ]);

  return {
    inspectedImageId,
    setInspectedImageId,
    inspectedIterationId,
    setInspectedIterationId,
    inspectedImage,
    openInspectedImage,
    openImageById,
    onPrev,
    onNext,
  };
}
