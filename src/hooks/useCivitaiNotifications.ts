import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client.ts';
import type {
  CivitaiAccountPostAlertItem,
  CivitaiActivityAlertSummary,
  CivitaiUnseenActivityItem,
} from '../shared/apiTypes.ts';
import type { AppToastMessage } from '../shared/types.ts';
import { getErrorMessage } from '../shared/errorUtils.ts';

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

function getUnseenItemKey(item: CivitaiUnseenActivityItem): string {
  if (item.civitaiPostId && item.civitaiPostId > 0) {
    return `post:${item.civitaiPostId}`;
  }
  if (item.imageId !== null && item.imageId !== undefined) {
    return `img:${item.imageId}`;
  }
  return 'post:0';
}

/**
 * Fetches compact unseen Civitai activity (both local shared images and account-wide Civitai posts),
 * emits a toast on newly detected activity, polls once per minute as a fallback to workspaceVersion
 * updates, and handles opening or dismissing the persistent header alert.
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
  const prevCountsRef = useRef<Map<string, { reactions: number; comments: number }>>(new Map());
  const inFlightRef = useRef(false);

  const checkUnseenActivity = useCallback(async () => {
    if (!notificationsEnabled || inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const res = await api.getUnseenCivitaiActivity();
      const items = res.items || [];
      setUnseenItems(items);

      const nextMap = new Map<string, { reactions: number; comments: number }>();
      let newlyDetectedPosts = 0;

      for (const item of items) {
        const key = getUnseenItemKey(item);
        if (nextMap.has(key)) continue; // Avoid counting sibling images of the same post multiple times
        const reactions = Number(item.reactionCount || 0);
        const comments = Number(item.commentCount || 0);
        nextMap.set(key, { reactions, comments });

        if (baselineReadyRef.current) {
          const prev = prevCountsRef.current.get(key);
          if (!prev || reactions > prev.reactions || comments > prev.comments) {
            newlyDetectedPosts += 1;
          }
        }
      }

      if (baselineReadyRef.current && newlyDetectedPosts > 0) {
        pushToast(
          newlyDetectedPosts === 1
            ? 'New Civitai activity on a post'
            : `New Civitai activity on ${newlyDetectedPosts} Civitai posts`,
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

    // Deduplicate sibling local images that belong to the same Civitai post
    const countedPostIds = new Set<number>();
    let postCount = 0;
    let reactionCount = 0;
    let commentCount = 0;
    let newReactionCount = 0;
    let newCommentCount = 0;
    let localImageCount = 0;
    let firstLocalImageId: number | null = null;
    const accountPosts: CivitaiAccountPostAlertItem[] = [];

    for (const item of unseenItems) {
      if (item.imageId !== null && item.imageId !== undefined) {
        localImageCount += 1;
        if (firstLocalImageId === null) firstLocalImageId = item.imageId;
      } else if (item.civitaiPostId) {
        accountPosts.push({
          civitaiPostId: item.civitaiPostId,
          publishedUrl: item.publishedUrl || `https://civitai.com/posts/${item.civitaiPostId}`,
          thumbnailUrl: item.thumbnailUrl ?? null,
          reactionCount: Number(item.reactionCount || 0),
          commentCount: Number(item.commentCount || 0),
          newReactionCount: Math.max(0, Number(item.newReactionCount ?? 0)),
          newCommentCount: Math.max(0, Number(item.newCommentCount ?? 0)),
        });
      }

      const pid = item.civitaiPostId && item.civitaiPostId > 0 ? item.civitaiPostId : null;
      if (pid !== null) {
        if (countedPostIds.has(pid)) continue;
        countedPostIds.add(pid);
      }

      postCount += 1;
      reactionCount += Number(item.reactionCount || 0);
      commentCount += Number(item.commentCount || 0);
      newReactionCount += Math.max(0, Number(item.newReactionCount ?? 0));
      newCommentCount += Math.max(0, Number(item.newCommentCount ?? 0));
    }

    const singleImageId =
      postCount === 1 && localImageCount === 1 ? firstLocalImageId : null;
    const singleAccountPost =
      postCount === 1 && localImageCount === 0 && accountPosts.length === 1
        ? accountPosts[0]
        : null;

    return {
      imageCount: postCount,
      localImageCount,
      singleImageId,
      singlePostUrl: singleAccountPost?.publishedUrl ?? null,
      singleAccountPostId: singleAccountPost?.civitaiPostId ?? null,
      reactionCount,
      commentCount,
      newReactionCount,
      newCommentCount,
      accountPosts,
    };
  }, [notificationsEnabled, unseenItems]);

  const handleOpenCivitaiAlert = useCallback(() => {
    if (!civitaiAlert) return;
    if (civitaiAlert.localImageCount === 1 && civitaiAlert.singleImageId) {
      onOpenImage(civitaiAlert.singleImageId);
      return;
    }
    if (civitaiAlert.localImageCount > 0) {
      onFilterGalleryUnseen();
    }
  }, [civitaiAlert, onOpenImage, onFilterGalleryUnseen]);

  const handleMarkCivitaiAccountPostSeen = useCallback(async (postId: number) => {
    try {
      await api.markCivitaiAccountPostSeen(postId);
      setUnseenItems((prev) =>
        prev.filter((item) => !(item.imageId === null && item.civitaiPostId === postId))
      );
      prevCountsRef.current.delete(`post:${postId}`);
    } catch {
      // Next poll will reconcile
    }
  }, []);

  const handleDismissCivitaiAlert = useCallback(async () => {
    try {
      await api.markAllCivitaiShareSeen();
      setUnseenItems([]);
      prevCountsRef.current = new Map();
      // Clear the unseen-activity filter so the gallery returns to showing all images
      const clearedUnseenFilter = onClearGalleryUnseenFilter?.() ?? false;
      await onRefreshAll({ skipGalleryFetch: clearedUnseenFilter });
    } catch (err: unknown) {
      pushToast(getErrorMessage(err, 'Failed to mark Civitai activity as seen'), 'error');
    }
  }, [onClearGalleryUnseenFilter, onRefreshAll, pushToast]);

  return {
    civitaiAlert,
    handleOpenCivitaiAlert,
    handleMarkCivitaiAccountPostSeen,
    handleDismissCivitaiAlert,
  };
}
