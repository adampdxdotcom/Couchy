import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client.ts';
import type {
  CivitaiActivityAlertSummary,
  CivitaiUnseenActivityItem,
} from '../shared/apiTypes.ts';
import type { AppToastMessage } from '../shared/types.ts';

interface UseCivitaiNotificationsParams {
  refreshVersion: number;
  notificationsEnabled: boolean;
  pushToast: (text: string, type?: AppToastMessage['type']) => void;
  onRefreshAll: (options?: { skipGalleryFetch?: boolean }) => Promise<void>;
  onOpenImage: (imageId: number) => void;
  onFilterGalleryUnseen: () => void;
  onClearGalleryUnseenFilter?: () => boolean;
}

const UNSEEN_POLL_INTERVAL_MS = 60_000;

/**
 * Fetches compact unseen Civitai activity directly from `/api/images/civitai-share/unseen`
 * without scanning the full gallery image list, emits a toast on newly detected activity,
 * polls once per minute as a fallback to workspaceVersion updates, and handles opening or
 * dismissing the persistent header alert.
 */
export function useCivitaiNotifications({
  refreshVersion,
  notificationsEnabled,
  pushToast,
  onRefreshAll,
  onOpenImage,
  onFilterGalleryUnseen,
  onClearGalleryUnseenFilter,
}: UseCivitaiNotificationsParams) {
  const [unseenItems, setUnseenItems] = useState<CivitaiUnseenActivityItem[]>([]);
  const baselineReadyRef = useRef(false);
  const prevCountsRef = useRef<Map<number, { reactions: number; comments: number }>>(new Map());
  const inFlightRef = useRef(false);

  const checkUnseenActivity = useCallback(async () => {
    if (!notificationsEnabled || inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const res = await api.getUnseenCivitaiActivity();
      const items = res.items || [];
      setUnseenItems(items);

      const nextMap = new Map<number, { reactions: number; comments: number }>();
      let newlyDetectedPosts = 0;

      for (const item of items) {
        const reactions = Number(item.reactionCount || 0);
        const comments = Number(item.commentCount || 0);
        nextMap.set(item.imageId, { reactions, comments });

        if (baselineReadyRef.current) {
          const prev = prevCountsRef.current.get(item.imageId);
          if (!prev || reactions > prev.reactions || comments > prev.comments) {
            newlyDetectedPosts += 1;
          }
        }
      }

      if (baselineReadyRef.current && newlyDetectedPosts > 0) {
        pushToast(
          newlyDetectedPosts === 1
            ? 'New Civitai activity on a shared post'
            : `New Civitai activity on ${newlyDetectedPosts} shared posts`,
          'warning'
        );
      }

      baselineReadyRef.current = true;
      prevCountsRef.current = nextMap;
    } catch {
      // Ignore transient network errors; next 1-minute tick or refreshVersion will retry
    } finally {
      inFlightRef.current = false;
    }
  }, [notificationsEnabled, pushToast]);

  // Re-check immediately whenever workspace data refreshes or notifications are enabled
  useEffect(() => {
    if (!notificationsEnabled) {
      setUnseenItems([]);
      baselineReadyRef.current = false;
      prevCountsRef.current = new Map();
      return;
    }
    void checkUnseenActivity();
  }, [notificationsEnabled, refreshVersion, checkUnseenActivity]);

  // Poll once per minute while the tab is visible so alerts stay live even if a version signal was missed
  useEffect(() => {
    if (!notificationsEnabled) return;

    const timer = window.setInterval(() => {
      if (!document.hidden) {
        void checkUnseenActivity();
      }
    }, UNSEEN_POLL_INTERVAL_MS);

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        void checkUnseenActivity();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [notificationsEnabled, checkUnseenActivity]);

  const civitaiAlert: CivitaiActivityAlertSummary | null = useMemo(() => {
    if (!notificationsEnabled || unseenItems.length === 0) return null;

    let reactionCount = 0;
    let commentCount = 0;
    for (const item of unseenItems) {
      reactionCount += Number(item.reactionCount || 0);
      commentCount += Number(item.commentCount || 0);
    }

    return {
      imageCount: unseenItems.length,
      singleImageId: unseenItems.length === 1 ? unseenItems[0].imageId : null,
      reactionCount,
      commentCount,
    };
  }, [notificationsEnabled, unseenItems]);

  const handleOpenCivitaiAlert = useCallback(() => {
    if (!civitaiAlert) return;
    if (civitaiAlert.imageCount === 1 && civitaiAlert.singleImageId) {
      onOpenImage(civitaiAlert.singleImageId);
      return;
    }
    onFilterGalleryUnseen();
  }, [civitaiAlert, onOpenImage, onFilterGalleryUnseen]);

  const handleDismissCivitaiAlert = useCallback(async () => {
    try {
      await api.markAllCivitaiShareSeen();
      setUnseenItems([]);
      prevCountsRef.current = new Map();
      // Clear the unseen-activity filter so the gallery returns to showing all images
      const clearedUnseenFilter = onClearGalleryUnseenFilter?.() ?? false;
      await onRefreshAll({ skipGalleryFetch: clearedUnseenFilter });
    } catch (err: any) {
      pushToast(err?.message || 'Failed to mark Civitai activity as seen', 'error');
    }
  }, [onClearGalleryUnseenFilter, onRefreshAll, pushToast]);

  return {
    civitaiAlert,
    handleOpenCivitaiAlert,
    handleDismissCivitaiAlert,
  };
}
