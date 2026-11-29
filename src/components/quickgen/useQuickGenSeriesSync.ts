import React, { useEffect, useRef } from 'react';
import { api } from '../../api/client.ts';
import type { QuickGenChatMessage } from '../../shared/types.ts';

interface UseQuickGenSeriesSyncParams {
  isMinimized: boolean;
  agentEnabled: boolean;
  isChatting: boolean;
  isSubmitting: boolean;
  activeSeriesId: number | null;
  branchFromImageId: number | null;
  chatMessages: QuickGenChatMessage[];
  lastIndexedAt?: number | null;
  setChatMessages: React.Dispatch<React.SetStateAction<QuickGenChatMessage[]>>;
  setActiveSeriesId: React.Dispatch<React.SetStateAction<number | null>>;
  setBranchFromImageId: React.Dispatch<React.SetStateAction<number | null>>;
}

/**
 * Auto-syncs newly indexed Inspector / stack entries into Quick Gen's conversation history
 * while the dock is minimized on that stack, preserving any unsent Agent turns.
 */
export function useQuickGenSeriesSync({
  isMinimized,
  agentEnabled,
  isChatting,
  isSubmitting,
  activeSeriesId,
  branchFromImageId,
  chatMessages,
  lastIndexedAt,
  setChatMessages,
  setActiveSeriesId,
  setBranchFromImageId,
}: UseQuickGenSeriesSyncParams): void {
  const prevIndexedAtRef = useRef<number | null>(lastIndexedAt ?? null);
  const chatMessagesRef = useRef<QuickGenChatMessage[]>(chatMessages);
  chatMessagesRef.current = chatMessages;

  useEffect(() => {
    const nextIndexedAt = lastIndexedAt ?? null;
    const prevIndexedAt = prevIndexedAtRef.current;
    prevIndexedAtRef.current = nextIndexedAt;

    // Only react to newly indexed images while Quick Gen is minimized on an active stack thread
    if (!nextIndexedAt || nextIndexedAt === prevIndexedAt) return;
    if (!isMinimized || isChatting || isSubmitting) return;
    if (!agentEnabled && chatMessagesRef.current.length === 0) return;
    if (!branchFromImageId) return;

    let cancelled = false;
    api
      .getImageDetail(branchFromImageId, activeSeriesId)
      .then((res) => {
        if (cancelled) return;
        const img = res.image;
        const seriesItems = img?.seriesItems || [];
        if (seriesItems.length === 0) return;

        const latestItem = seriesItems[seriesItems.length - 1];
        if (!latestItem || !Array.isArray(latestItem.chatSnapshot) || latestItem.chatSnapshot.length === 0) {
          return;
        }

        const branchIdx = seriesItems.findIndex((it) => it.imageId === branchFromImageId);
        if (branchIdx < 0) return;

        // Only auto-advance if Quick Gen was tracking the head of the stack (not an intentional middle-step branch)
        const stepsAfterBranch = seriesItems.slice(branchIdx + 1);
        const allFollowingAreSyncedRuns =
          stepsAfterBranch.length > 0 &&
          stepsAfterBranch.every((step) =>
            step.chatSnapshot.some(
              (m) =>
                m.id.startsWith(`inspector-prompt-${step.imageId}`) ||
                m.id.startsWith(`inspector-stats-${step.imageId}`) ||
                m.id.startsWith(`quickgen-prompt-${step.imageId}`)
            )
          );

        if (stepsAfterBranch.length > 0 && !allFollowingAreSyncedRuns) {
          return;
        }

        setChatMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const newEntries = latestItem.chatSnapshot.filter((m) => !existingIds.has(m.id));
          if (newEntries.length === 0) return prev;
          return [...prev, ...newEntries];
        });

        if (img.seriesId && img.seriesId !== activeSeriesId) {
          setActiveSeriesId(img.seriesId);
        }
        if (latestItem.imageId !== branchFromImageId) {
          setBranchFromImageId(latestItem.imageId);
        }
      })
      .catch(() => {
        // Ignore transient fetch errors during background sync
      });

    return () => {
      cancelled = true;
    };
  }, [
    lastIndexedAt,
    isMinimized,
    agentEnabled,
    isChatting,
    isSubmitting,
    activeSeriesId,
    branchFromImageId,
    setChatMessages,
    setActiveSeriesId,
    setBranchFromImageId,
  ]);
}
