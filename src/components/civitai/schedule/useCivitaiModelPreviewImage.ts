import { useEffect, useState } from 'react';
import { api } from '../../../api/client.ts';

export interface CivitaiModelPreviewResult {
  url: string | null;
  imageCount: number;
  isLoading: boolean;
}

interface CacheEntry {
  url: string | null;
  imageCount: number;
  expiresAt: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const previewCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<{ url: string | null; imageCount: number }>>();

function buildCacheKey(modelId: number, versionId?: number | null): string {
  return `${modelId}:${versionId && versionId > 0 ? versionId : 'default'}`;
}

function getFreshCached(key: string): { url: string | null; imageCount: number } | null {
  const hit = previewCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    previewCache.delete(key);
    return null;
  }
  return { url: hit.url, imageCount: hit.imageCount };
}

async function fetchModelPreview(
  modelId: number,
  versionId?: number | null
): Promise<{ url: string | null; imageCount: number }> {
  const key = buildCacheKey(modelId, versionId);
  const cached = getFreshCached(key);
  if (cached) return cached;

  const existing = inFlightRequests.get(key);
  if (existing) return existing;

  const req = api
    .getCivitaiModelEditDetails(modelId, versionId ?? null)
    .then((details) => {
      const url = details.coverImageUrl || details.post?.images?.[0]?.url || null;
      const imageCount = details.coverImageCount ?? details.post?.images?.length ?? (url ? 1 : 0);
      previewCache.set(key, { url, imageCount, expiresAt: Date.now() + CACHE_TTL_MS });
      return { url, imageCount };
    })
    .finally(() => {
      inFlightRequests.delete(key);
    });

  inFlightRequests.set(key, req);
  return req;
}

/**
 * Lazily loads and caches the first showcase image for a selected scheduled or past Civitai model
 * so the Schedule Inspector can show a preview without slowing down initial calendar loads.
 */
export function useCivitaiModelPreviewImage(
  modelId: number | null | undefined,
  versionId: number | null | undefined,
  enabled: boolean
): CivitaiModelPreviewResult {
  const validId = enabled && modelId && modelId > 0 ? modelId : null;
  const cacheKey = validId ? buildCacheKey(validId, versionId) : null;
  const initialHit = cacheKey ? getFreshCached(cacheKey) : null;

  const [state, setState] = useState<CivitaiModelPreviewResult>(() => ({
    url: initialHit?.url ?? null,
    imageCount: initialHit?.imageCount ?? 0,
    isLoading: Boolean(validId && !initialHit),
  }));

  useEffect(() => {
    if (!validId || !cacheKey) {
      setState({ url: null, imageCount: 0, isLoading: false });
      return;
    }

    const hit = getFreshCached(cacheKey);
    if (hit) {
      setState({ url: hit.url, imageCount: hit.imageCount, isLoading: false });
      return;
    }

    let cancelled = false;
    setState({ url: null, imageCount: 0, isLoading: true });

    fetchModelPreview(validId, versionId)
      .then((result) => {
        if (!cancelled) {
          setState({ url: result.url, imageCount: result.imageCount, isLoading: false });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState({ url: null, imageCount: 0, isLoading: false });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [validId, versionId, cacheKey]);

  return state;
}
