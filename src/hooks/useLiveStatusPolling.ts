import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client.ts';
import type { QuickGenPrefill } from '../components/FloatingQuickGenBar.tsx';
import type {
  AppToastMessage,
  CharacterProfile,
  ComfyUiLiveStatus,
  ImageRecord,
  QueuedGhostCardItem,
} from '../shared/types.ts';
import { getErrorMessage } from '../shared/errorUtils.ts';

interface UseLiveStatusPollingParams {
  visibleImages: ImageRecord[];
  characters: CharacterProfile[];
  pushToast: (text: string, type?: AppToastMessage['type']) => void;
  onRefreshWorkspace: () => Promise<void>;
  setQuickGenPrefill: React.Dispatch<React.SetStateAction<QuickGenPrefill | null>>;
}

/**
 * Polls ComfyUI live queue progress and Local LLM health, filters indexed ghost cards,
 * restores failed Conversation turns into Quick Gen, and syncs the browser tab title.
 */
export function useLiveStatusPolling({
  visibleImages,
  characters,
  pushToast,
  onRefreshWorkspace,
  setQuickGenPrefill,
}: UseLiveStatusPollingParams) {
  const [comfyStatus, setComfyStatus] = useState<ComfyUiLiveStatus>({
    online: false,
    runningCount: 0,
    queuedCount: 0,
    progressPercent: null,
    step: null,
    maxSteps: null,
    currentNode: null,
  });
  const [lmStudioStatus, setLmStudioStatus] = useState<{
    online: boolean;
    selectedModel: string;
    baseUrl: string;
  }>({
    online: false,
    selectedModel: '',
    baseUrl: '',
  });
  const [hasUnseenCompletion, setHasUnseenCompletion] = useState<boolean>(false);

  const prevLmStudioOnlineRef = useRef<boolean | null>(null);
  const prevBusyRef = useRef<boolean>(false);
  const lastIndexedAtRef = useRef<number | null>(null);
  const lastWorkspaceVersionRef = useRef<number | null>(null);
  const lastWakeRefreshAtRef = useRef<number>(Date.now());
  const visibleImageIdsRef = useRef<Set<number>>(new Set());
  const visibleImagesRef = useRef<ImageRecord[]>([]);
  const charactersRef = useRef<CharacterProfile[]>([]);
  const lastSeenErrorIdRef = useRef<string | null>(null);

  useEffect(() => {
    visibleImagesRef.current = visibleImages;
    const ids = new Set<number>();
    for (const img of visibleImages) {
      ids.add(img.id);
      if (img.seriesItems) {
        for (const si of img.seriesItems) {
          ids.add(si.imageId);
        }
      }
    }
    visibleImageIdsRef.current = ids;
  }, [visibleImages]);

  useEffect(() => {
    charactersRef.current = characters;
  }, [characters]);

  const syncLmStudioSummary = useCallback(
    (summary: ComfyUiLiveStatus['lmStudioStatus']) => {
      if (!summary) return;
      const nextOnline = Boolean(summary.online);
      setLmStudioStatus((prev) =>
        prev.online === nextOnline &&
        prev.selectedModel === (summary.selectedModel || '') &&
        prev.baseUrl === (summary.baseUrl || '')
          ? prev
          : {
              online: nextOnline,
              selectedModel: summary.selectedModel || '',
              baseUrl: summary.baseUrl || '',
            }
      );

      const prevOnline = prevLmStudioOnlineRef.current;
      if (prevOnline !== null) {
        if (prevOnline === true && !nextOnline) {
          pushToast('Local LLM Offline', 'warning');
        } else if (prevOnline === false && nextOnline) {
          pushToast('Local LLM Reconnected', 'success');
        }
      }
      prevLmStudioOnlineRef.current = nextOnline;
    },
    [pushToast]
  );

  const refreshComfyStatus = useCallback(() => {
    api
      .getComfyUiLiveStatus()
      .then((status) => {
        setComfyStatus(status);
        syncLmStudioSummary(status.lmStudioStatus);
      })
      .catch(() => {});
  }, [syncLmStudioSummary]);

  /** Immediately cancels an active ghost job (single shot or whole batch) and removes it optimistically. */
  const cancelGhostJob = useCallback(
    async (
      ghost: Pick<
        QueuedGhostCardItem,
        'itemId' | 'batchId' | 'comfyuiPromptId' | 'batchTotalCount'
      > & { scope?: 'item' | 'batch'; itemIndex?: number }
    ) => {
      const scope = ghost.scope === 'item' ? 'item' : 'batch';
      try {
        await api.cancelComfyUiJob({
          itemId: ghost.itemId,
          batchId: ghost.batchId,
          comfyuiPromptId: ghost.comfyuiPromptId,
          scope,
        });
        setComfyStatus((prev) => {
          const matchesTarget = (g: QueuedGhostCardItem) => {
            if (g.itemId === ghost.itemId) return true;
            if (
              scope === 'batch' &&
              ghost.batchId > 0 &&
              ghost.batchId < 1_000_000 &&
              g.batchId === ghost.batchId
            ) {
              return true;
            }
            if (ghost.comfyuiPromptId && g.comfyuiPromptId === ghost.comfyuiPromptId) {
              return true;
            }
            return false;
          };

          const nextQueueItems = (prev.queueItems || []).filter((g) => !matchesTarget(g));
          const remainingInBatch =
            scope === 'item' && ghost.batchId > 0 && ghost.batchId < 1_000_000
              ? nextQueueItems.some((g) => g.batchId === ghost.batchId)
              : false;
          const nextGhostItems = (prev.ghostItems || []).filter((g) => {
            if (scope === 'item' && remainingInBatch && g.batchId === ghost.batchId) {
              return true;
            }
            return !matchesTarget(g);
          });

          return {
            ...prev,
            ghostItems: nextGhostItems,
            queueItems: nextQueueItems,
          };
        });
        const isSeries = Number(ghost.batchTotalCount || 1) > 1;
        if (scope === 'item' && isSeries && ghost.itemIndex) {
          pushToast(`Cancelled shot ${ghost.itemIndex}/${ghost.batchTotalCount}`, 'info');
        } else if (scope === 'batch' && isSeries) {
          pushToast('Cancelled active series batch', 'info');
        } else {
          pushToast('Cancelled generation', 'info');
        }
        refreshComfyStatus();
        await onRefreshWorkspace();
      } catch (err: unknown) {
        pushToast(getErrorMessage(err, 'Failed to cancel generation.'), 'error');
      }
    },
    [pushToast, refreshComfyStatus, onRefreshWorkspace]
  );

  /** Cancels every active ComfyUI generation/reproduction/queue job and clears optimistic state. */
  const cancelAllGhostJobs = useCallback(async () => {
    try {
      const result = await api.cancelAllComfyUiJobs();
      setComfyStatus((prev) => ({
        ...prev,
        runningCount: 0,
        queuedCount: 0,
        progressPercent: null,
        step: null,
        maxSteps: null,
        currentNode: null,
        ghostItems: (prev.ghostItems || []).filter((g) => g.state === 'indexing'),
        queueItems: (prev.queueItems || []).filter((g) => g.state === 'indexing'),
      }));
      const totalCancelled = Math.max(result.cancelledItems, result.cancelledPrompts.length);
      pushToast(
        totalCancelled > 1
          ? `Cancelled ${totalCancelled} active jobs`
          : 'Cancelled active generation queue',
        'info'
      );
      refreshComfyStatus();
      await onRefreshWorkspace();
    } catch (err: unknown) {
      pushToast(getErrorMessage(err, 'Failed to cancel active jobs.'), 'error');
    }
  }, [pushToast, refreshComfyStatus, onRefreshWorkspace]);

  // Poll ComfyUI live queue & job progress
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const status = await api.getComfyUiLiveStatus();
        if (cancelled) return;
        setComfyStatus(status);
        syncLmStudioSummary(status.lmStudioStatus);

        // Surface ComfyUI execution failures and auto-restore failed Conversation turns
        if (status.lastError && status.lastError.id !== lastSeenErrorIdRef.current) {
          lastSeenErrorIdRef.current = status.lastError.id;
          const rec = status.lastError.recovery;
          if (rec && rec.chatMessages && rec.chatMessages.length > 0) {
            const recoveryCharIds =
              rec.characterIds && rec.characterIds.length > 0
                ? rec.characterIds
                : rec.characterId
                ? [rec.characterId]
                : [];
            const matchedChars = recoveryCharIds
              .map((cid) => charactersRef.current.find((c) => c.id === cid))
              .filter((c): c is CharacterProfile => Boolean(c));
            let sourceImg = rec.branchFromImageId
              ? visibleImagesRef.current.find((img) => img.id === rec.branchFromImageId) || null
              : null;
            if (!sourceImg && rec.branchFromImageId) {
              try {
                const detailRes = await api.getImageDetail(rec.branchFromImageId, rec.seriesId);
                sourceImg = detailRes.image || null;
              } catch {
                sourceImg = null;
              }
            }
            const latestExcludedMsg = [...rec.chatMessages]
              .reverse()
              .find((m) => Array.isArray(m.excludedLoras) && m.excludedLoras.length > 0);

            setQuickGenPrefill({
              prompt: '',
              character: matchedChars[0] ?? null,
              characters: matchedChars,
              checkpointName: sourceImg?.checkpointName || null,
              loras: sourceImg?.loras || [],
              excludedLoras: latestExcludedMsg?.excludedLoras || [],
              aspectRatio: rec.aspectRatio,
              megapixels: rec.megapixels,
              batchCount: 1,
              conversationMode: true,
              chatMessages: rec.chatMessages,
              seriesId: rec.seriesId,
              branchFromImageId: rec.branchFromImageId,
              timestamp: Date.now(),
            });
            pushToast(
              `ComfyUI error (${status.lastError.message}) — Conversation restored in Quick Gen`,
              'error'
            );
          } else {
            pushToast(`ComfyUI generation failed: ${status.lastError.message}`, 'error');
          }
          lastWakeRefreshAtRef.current = Date.now();
          onRefreshWorkspace();
        }

        const hasUnindexedGhost = (status.ghostItems || []).some(
          (g) =>
            g.state === 'indexing' &&
            (!g.outputImageId || !visibleImageIdsRef.current.has(g.outputImageId))
        );

        const isInitialPoll = lastWorkspaceVersionRef.current === null && lastIndexedAtRef.current === null;
        const versionChanged =
          typeof status.workspaceVersion === 'number' &&
          lastWorkspaceVersionRef.current !== null &&
          status.workspaceVersion !== lastWorkspaceVersionRef.current;
        const indexedChanged =
          Boolean(status.lastIndexedAt) &&
          lastIndexedAtRef.current !== null &&
          status.lastIndexedAt! > lastIndexedAtRef.current;

        if (typeof status.workspaceVersion === 'number') {
          lastWorkspaceVersionRef.current = status.workspaceVersion;
        }
        if (status.lastIndexedAt) {
          lastIndexedAtRef.current = status.lastIndexedAt;
        }

        // Silently refresh gallery when another device/tab mutates data or newly generated images are indexed
        if ((!isInitialPoll && (versionChanged || indexedChanged)) || hasUnindexedGhost) {
          lastWakeRefreshAtRef.current = Date.now();
          onRefreshWorkspace();
        }

        const isBusy =
          status.runningCount > 0 ||
          status.queuedCount > 0 ||
          (status.ghostItems && status.ghostItems.length > 0);
        if (status.runningCount > 0 || status.queuedCount > 0) {
          setHasUnseenCompletion(false);
        } else if (prevBusyRef.current && status.runningCount === 0 && status.queuedCount === 0) {
          if (document.hidden || !document.hasFocus()) {
            setHasUnseenCompletion(true);
          }
          lastWakeRefreshAtRef.current = Date.now();
          onRefreshWorkspace();
        }
        prevBusyRef.current = status.runningCount > 0 || status.queuedCount > 0;

        timer = setTimeout(poll, isBusy ? 1000 : 3500);
      } catch {
        if (!cancelled) {
          timer = setTimeout(poll, 5000);
        }
      }
    };

    poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [pushToast, onRefreshWorkspace, setQuickGenPrefill, syncLmStudioSummary]);

  // Clear "Couchy (Done)" and refresh stale workspace data when returning to a backgrounded tab or device
  useEffect(() => {
    const WAKE_REFRESH_COOLDOWN_MS = 5000;
    const handleWakeOrFocus = () => {
      if (document.hidden) return;
      setHasUnseenCompletion(false);
      const now = Date.now();
      if (now - lastWakeRefreshAtRef.current < WAKE_REFRESH_COOLDOWN_MS) {
        return;
      }
      lastWakeRefreshAtRef.current = now;
      refreshComfyStatus();
      onRefreshWorkspace();
    };

    window.addEventListener('focus', handleWakeOrFocus);
    window.addEventListener('pageshow', handleWakeOrFocus);
    document.addEventListener('visibilitychange', handleWakeOrFocus);
    return () => {
      window.removeEventListener('focus', handleWakeOrFocus);
      window.removeEventListener('pageshow', handleWakeOrFocus);
      document.removeEventListener('visibilitychange', handleWakeOrFocus);
    };
  }, [onRefreshWorkspace, refreshComfyStatus]);

  // Synchronize browser tab title with live generation progress and unseen completion state
  useEffect(() => {
    const isBusy = comfyStatus.runningCount > 0 || comfyStatus.queuedCount > 0;
    if (isBusy) {
      const total =
        comfyStatus.totalRunJobs ?? comfyStatus.runningCount + comfyStatus.queuedCount;
      const current = comfyStatus.currentJobIndex ?? 1;
      const pct = comfyStatus.progressPercent ?? 0;
      document.title = `Couchy (${current} of ${total} - ${pct}%)`;
    } else if (hasUnseenCompletion) {
      document.title = 'Couchy (Done)';
    } else {
      document.title = 'Couchy';
    }
  }, [comfyStatus, hasUnseenCompletion]);

  // Note: Local LLM status is piggybacked from /api/comfyui/live-status using a 60s shared backend cache.

  // Filter out ghost and queue items once their indexed image (or stacked iteration) exists in visibleImages
  const { activeGhostItems, activeQueueItems } = useMemo(() => {
    const rawGhosts = comfyStatus.ghostItems || [];
    const rawQueue = comfyStatus.queueItems ?? rawGhosts;
    if (rawGhosts.length === 0 && rawQueue.length === 0) {
      return { activeGhostItems: [] as QueuedGhostCardItem[], activeQueueItems: [] as QueuedGhostCardItem[] };
    }
    const knownIds = new Set<number>();
    for (const img of visibleImages) {
      knownIds.add(img.id);
      if (img.seriesItems) {
        for (const si of img.seriesItems) {
          knownIds.add(si.imageId);
        }
      }
    }
    const filterIndexed = (items: QueuedGhostCardItem[]) =>
      items.filter((g) => !g.outputImageId || !knownIds.has(g.outputImageId));
    return {
      activeGhostItems: filterIndexed(rawGhosts),
      activeQueueItems: filterIndexed(rawQueue),
    };
  }, [comfyStatus.ghostItems, comfyStatus.queueItems, visibleImages]);

  return {
    comfyStatus,
    lmStudioStatus,
    activeGhostItems,
    activeQueueItems,
    refreshComfyStatus,
    cancelGhostJob,
    cancelAllGhostJobs,
  };
}
