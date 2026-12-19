import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client.ts';
import type {
  CivitaiCommentRecord,
  CivitaiReactionBreakdown,
  CivitaiShareEligibilityResponse,
} from '../../shared/apiTypes.ts';
import type { CharacterProfile, ImageRecord } from '../../shared/types.ts';

import {
  maxCivitaiNsfwLevel,
  normalizeCivitaiNsfwLevel,
} from '../../shared/civitaiNsfwRating.ts';

export interface InspectorCivitaiVisualState {
  hasShare: boolean;
  status: 'draft' | 'scheduled' | 'published' | null;
  primaryPostId: number | null;
  primaryCivitaiImageId: number | null;
  scheduledAt: string | null;
  nsfwLevel: number | null;
  totalDrafts: number;
  reactionCount: number;
  reactionBreakdown: CivitaiReactionBreakdown;
  commentCount: number;
  comments: CivitaiCommentRecord[];
  hasUnseenActivity: boolean;
  primaryUrl: string | null;
}

interface UseInspectorCivitaiShareParams {
  activeImage: ImageRecord;
  seriesContextId: number | null;
  characters: CharacterProfile[];
  onUpdated: () => void | Promise<void>;
  onPushToast?: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

/**
 * Manages Civitai draft share eligibility, unseen-activity acknowledgement,
 * manual feedback refresh, and deduplicated reaction/comment aggregation for the active image.
 */
export function useInspectorCivitaiShare({
  activeImage,
  seriesContextId,
  characters,
  onUpdated,
  onPushToast,
}: UseInspectorCivitaiShareParams) {
  const [civitaiShareStatus, setCivitaiShareStatus] =
    useState<CivitaiShareEligibilityResponse | null>(null);
  const [isLoadingShareStatus, setIsLoadingShareStatus] = useState(false);
  const [isRefreshingFeedback, setIsRefreshingFeedback] = useState(false);
  const [showCivitaiDraftModal, setShowCivitaiDraftModal] = useState(false);
  const [unseenCivitaiImageId, setUnseenCivitaiImageId] = useState<number | null>(null);

  // Re-check eligibility whenever character links, tags, or character sharing permissions change
  const characterTagSig = useMemo(
    () =>
      [
        (activeImage.characters || []).map((c) => `${c.characterId}:${c.status}`).join(','),
        (activeImage.tags || []).map((t) => t.name).join(','),
        characters.map((c) => `${c.id}:${c.allowCivitaiShare ? 1 : 0}`).join(','),
      ].join('|'),
    [activeImage.characters, activeImage.tags, characters]
  );

  const refreshCivitaiShareStatus = useCallback(async () => {
    setIsLoadingShareStatus(true);
    try {
      const res = await api.getImageCivitaiShareStatus(activeImage.id, seriesContextId);
      setCivitaiShareStatus(res);
      if (res.existingDrafts.some((d) => d.hasUnseenActivity)) {
        setUnseenCivitaiImageId(activeImage.id);
        const seenRes = await api.markImageCivitaiShareSeen(activeImage.id).catch(() => null);
        if (seenRes?.updated) {
          void onUpdated();
        }
      }
    } catch {
      setCivitaiShareStatus(null);
    } finally {
      setIsLoadingShareStatus(false);
    }
  }, [activeImage.id, seriesContextId, onUpdated]);

  useEffect(() => {
    let cancelled = false;
    const prevSummary = activeImage.civitaiShareSummary;
    setIsLoadingShareStatus(true);
    setShowCivitaiDraftModal(false);
    setUnseenCivitaiImageId(prevSummary?.hasUnseenActivity ? activeImage.id : null);

    api
      .getImageCivitaiShareStatus(activeImage.id, seriesContextId)
      .then(async (res) => {
        if (cancelled) return;
        setCivitaiShareStatus(res);

        const drafts = res.existingDrafts || [];
        const hasUnseen = drafts.some((d) => d.hasUnseenActivity);
        if (hasUnseen) {
          setUnseenCivitaiImageId(activeImage.id);
          const seenRes = await api.markImageCivitaiShareSeen(activeImage.id).catch(() => null);
          if (!cancelled && seenRes?.updated) {
            void onUpdated();
          }
        } else {
          // Refresh gallery if background/lazy sync discovered a newly published post or updated counts
          const hasPublished = drafts.some((d) => d.status === 'published');
          const nextReactions = drafts.reduce(
            (sum, d) => sum + (d.status === 'published' ? d.reactionCount : 0),
            0
          );
          const nextComments = drafts.reduce(
            (sum, d) => sum + (d.status === 'published' ? d.commentCount : 0),
            0
          );
          if (
            (hasPublished && prevSummary?.status !== 'published') ||
            (prevSummary &&
              (prevSummary.reactionCount !== nextReactions ||
                prevSummary.commentCount !== nextComments))
          ) {
            void onUpdated();
          }
        }
      })
      .catch(() => {
        if (!cancelled) setCivitaiShareStatus(null);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingShareStatus(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeImage.id, seriesContextId, characterTagSig]);

  const handleRefreshCivitaiFeedback = useCallback(async () => {
    if (isRefreshingFeedback) return;
    setIsRefreshingFeedback(true);
    try {
      const res = await api.getImageCivitaiShareStatus(activeImage.id, seriesContextId, true);
      setCivitaiShareStatus(res);
      void onUpdated();
    } catch {
      onPushToast?.('Failed to refresh Civitai feedback.', 'warning');
    } finally {
      setIsRefreshingFeedback(false);
    }
  }, [activeImage.id, isRefreshingFeedback, onPushToast, onUpdated, seriesContextId]);

  // Aggregate unique published Civitai posts' reaction breakdowns and comments
  const civitaiVisualState = useMemo<InspectorCivitaiVisualState>(() => {
    const emptyBreakdown: CivitaiReactionBreakdown = {
      heartCount: 0,
      likeCount: 0,
      laughCount: 0,
      cryCount: 0,
    };
    const drafts = civitaiShareStatus?.existingDrafts;
    const summary = activeImage.civitaiShareSummary ?? null;
    if (drafts && drafts.length > 0) {
      const publishedDrafts = drafts.filter((d) => d.status === 'published');
      const scheduledDrafts = drafts.filter((d) => d.status === 'scheduled');
      const resolvedStatus: 'published' | 'scheduled' | 'draft' =
        publishedDrafts.length > 0
          ? 'published'
          : scheduledDrafts.length > 0
          ? 'scheduled'
          : 'draft';
      const seenPostIds = new Set<number>();
      const seenCommentKeys = new Set<string>();
      const comments: CivitaiCommentRecord[] = [];
      let reactionCount = 0;
      let commentCount = 0;
      let heartCount = 0;
      let likeCount = 0;
      let laughCount = 0;
      let cryCount = 0;

      for (const d of publishedDrafts) {
        if (!seenPostIds.has(d.civitaiPostId)) {
          seenPostIds.add(d.civitaiPostId);
          reactionCount += d.reactionCount;
          commentCount += d.commentCount;
          heartCount += d.reactionBreakdown?.heartCount || 0;
          likeCount += d.reactionBreakdown?.likeCount || 0;
          laughCount += d.reactionBreakdown?.laughCount || 0;
          cryCount += d.reactionBreakdown?.cryCount || 0;
          for (const c of d.comments || []) {
            const key = `${c.targetType}:${c.id}`;
            if (!seenCommentKeys.has(key)) {
              seenCommentKeys.add(key);
              comments.push(c);
            }
          }
        }
      }
      const primary = publishedDrafts[0] || scheduledDrafts[0] || drafts[0];
      const matchedPostImage = primary.postImages?.find(
        (pi) => pi.localImageId === activeImage.id || pi.civitaiImageId === primary.civitaiImageId
      );
      const primaryCivitaiImageId =
        resolvedStatus === 'published'
          ? matchedPostImage?.civitaiImageId ?? primary.civitaiImageId ?? null
          : null;
      const matchedImageRating = matchedPostImage?.nsfwLevel;
      const resolvedNsfwLevel =
        normalizeCivitaiNsfwLevel(primary.nsfwLevel) ??
        normalizeCivitaiNsfwLevel(matchedImageRating) ??
        maxCivitaiNsfwLevel(drafts.map((d) => d.nsfwLevel)) ??
        normalizeCivitaiNsfwLevel(summary?.nsfwLevel);

      return {
        hasShare: true,
        status: resolvedStatus,
        primaryPostId: primary.civitaiPostId ?? null,
        primaryCivitaiImageId,
        scheduledAt: resolvedStatus === 'scheduled' ? primary.scheduledAt ?? null : null,
        nsfwLevel: resolvedNsfwLevel,
        totalDrafts: drafts.length,
        reactionCount,
        reactionBreakdown: { heartCount, likeCount, laughCount, cryCount },
        commentCount,
        comments,
        hasUnseenActivity:
          unseenCivitaiImageId === activeImage.id || drafts.some((d) => d.hasUnseenActivity),
        primaryUrl: primary.publishedUrl || primary.draftUrl,
      };
    }
    if (summary) {
      return {
        hasShare: true,
        status: summary.status,
        primaryPostId: null,
        primaryCivitaiImageId: null,
        scheduledAt: summary.scheduledAt ?? null,
        nsfwLevel: normalizeCivitaiNsfwLevel(summary.nsfwLevel),
        totalDrafts: summary.totalDrafts,
        reactionCount: summary.reactionCount,
        reactionBreakdown: summary.reactionBreakdown ?? emptyBreakdown,
        commentCount: summary.commentCount,
        comments: [],
        hasUnseenActivity:
          unseenCivitaiImageId === activeImage.id || summary.hasUnseenActivity,
        primaryUrl: summary.primaryUrl,
      };
    }
    return {
      hasShare: false,
      status: null,
      primaryPostId: null,
      primaryCivitaiImageId: null,
      scheduledAt: null,
      nsfwLevel: null,
      totalDrafts: 0,
      reactionCount: 0,
      reactionBreakdown: emptyBreakdown,
      commentCount: 0,
      comments: [],
      hasUnseenActivity: false,
      primaryUrl: null,
    };
  }, [civitaiShareStatus, activeImage.civitaiShareSummary, activeImage.id, unseenCivitaiImageId]);

  const hasCivitaiFeedback =
    civitaiVisualState.reactionCount > 0 ||
    civitaiVisualState.commentCount > 0 ||
    civitaiVisualState.comments.length > 0;

  const canOpenShareModal = Boolean(
    civitaiShareStatus?.eligible || civitaiShareStatus?.stack?.eligible
  );

  return {
    civitaiShareStatus,
    isLoadingShareStatus,
    isRefreshingFeedback,
    showCivitaiDraftModal,
    setShowCivitaiDraftModal,
    civitaiVisualState,
    hasCivitaiFeedback,
    canOpenShareModal,
    refreshCivitaiShareStatus,
    handleRefreshCivitaiFeedback,
  };
}
