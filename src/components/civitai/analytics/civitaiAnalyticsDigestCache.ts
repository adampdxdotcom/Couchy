import { api } from '../../../api/client.ts';
import type {
  CivitaiAnalyticsDigestResponse,
  CivitaiDigestWindowDays,
} from '../../../shared/civitaiAnalyticsDigestTypes.ts';

interface CachedDigestEntry {
  data: CivitaiAnalyticsDigestResponse;
  fetchedAt: number;
}

const DIGEST_CACHE_TTL_MS = 30_000;
const digestCache = new Map<string, CachedDigestEntry>();
const inflightDigests = new Map<string, Promise<CivitaiAnalyticsDigestResponse>>();

function makeCacheKey(days: CivitaiDigestWindowDays, modelId: string | null): string {
  return `${days}:${modelId ?? ''}`;
}

/** Clears cached analytics digests (e.g., after an explicit refresh or telemetry sync). */
export function invalidateCivitaiAnalyticsDigestCache(): void {
  digestCache.clear();
}

/**
 * Fetches the local SQLite analytics digest with short TTL caching and in-flight
 * deduplication so Insights and Advisor share the same digest/model list without
 * recomputing twice when switching tabs.
 */
export async function getCachedCivitaiAnalyticsDigest(options: {
  days: CivitaiDigestWindowDays;
  modelId: string | null;
  force?: boolean;
}): Promise<CivitaiAnalyticsDigestResponse> {
  const key = makeCacheKey(options.days, options.modelId);
  if (!options.force) {
    const cached = digestCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < DIGEST_CACHE_TTL_MS) {
      return cached.data;
    }
    const inflight = inflightDigests.get(key);
    if (inflight) return inflight;
  }

  const req = api
    .getCivitaiAnalyticsDigest({
      days: options.days,
      modelId: options.modelId,
    })
    .then((data) => {
      digestCache.set(key, { data, fetchedAt: Date.now() });
      return data;
    })
    .finally(() => {
      if (inflightDigests.get(key) === req) {
        inflightDigests.delete(key);
      }
    });

  inflightDigests.set(key, req);
  return req;
}
