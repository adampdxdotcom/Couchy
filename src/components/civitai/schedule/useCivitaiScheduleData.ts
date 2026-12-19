import { useEffect, useState } from 'react';
import { api } from '../../../api/client.ts';
import type {
  CivitaiDraftModelItem,
  CivitaiScheduledImagePostItem,
} from '../../../shared/civitaiUploadTypes.ts';

interface CachedScheduleSnapshot {
  drafts: CivitaiDraftModelItem[];
  scheduledImages: CivitaiScheduledImagePostItem[];
  fetchedAt: number;
}

const CACHE_TTL_MS = 20_000;
let cachedSnapshot: CachedScheduleSnapshot | null = null;
let inflightRequest: Promise<CachedScheduleSnapshot> | null = null;

/** Clears cached scheduled releases after a user schedules, reschedules, or publishes an item. */
export function invalidateCivitaiScheduleCache(): void {
  cachedSnapshot = null;
}

async function fetchCombinedSchedule(): Promise<CachedScheduleSnapshot> {
  if (cachedSnapshot && Date.now() - cachedSnapshot.fetchedAt < CACHE_TTL_MS) {
    return cachedSnapshot;
  }
  if (inflightRequest) return inflightRequest;

  inflightRequest = (async () => {
    try {
      const res = await api.listCivitaiDraftAndScheduledModels();
      const snapshot: CachedScheduleSnapshot = {
        drafts: res.items ?? [],
        scheduledImages: res.scheduledImages ?? [],
        fetchedAt: Date.now(),
      };
      cachedSnapshot = snapshot;
      return snapshot;
    } catch {
      // Fall back to fast local-only scheduled images if remote Civitai drafts request fails
      try {
        const localRes = await api.listCivitaiScheduledImagePosts();
        const snapshot: CachedScheduleSnapshot = {
          drafts: cachedSnapshot?.drafts ?? [],
          scheduledImages: localRes.items ?? [],
          fetchedAt: Date.now(),
        };
        cachedSnapshot = snapshot;
        return snapshot;
      } catch {
        return cachedSnapshot ?? { drafts: [], scheduledImages: [], fetchedAt: Date.now() };
      }
    } finally {
      inflightRequest = null;
    }
  })();

  return inflightRequest;
}

/**
 * Loads combined scheduled models + scheduled image posts for calendar pickers rendered
 * outside the Civitai workspace (e.g. Image Share modal and Inspector Reschedule bar).
 */
export function useCivitaiScheduleData(enabled: boolean): {
  drafts: CivitaiDraftModelItem[];
  scheduledImages: CivitaiScheduledImagePostItem[];
  isLoading: boolean;
} {
  const [data, setData] = useState<{
    drafts: CivitaiDraftModelItem[];
    scheduledImages: CivitaiScheduledImagePostItem[];
  }>(() => ({
    drafts: cachedSnapshot?.drafts ?? [],
    scheduledImages: cachedSnapshot?.scheduledImages ?? [],
  }));
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setIsLoading(true);
    fetchCombinedSchedule()
      .then((snapshot) => {
        if (!cancelled) {
          setData({ drafts: snapshot.drafts, scheduledImages: snapshot.scheduledImages });
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return { ...data, isLoading };
}
