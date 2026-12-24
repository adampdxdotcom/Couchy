import type { LmStudioLiveStatusSummary, LmStudioStatus } from '../../../shared/types.ts';

export const LM_STATUS_CACHE_TTL_MS = 60_000;
export const LM_PROVIDER_CACHE_TTL_MS = 15 * 60_000;

export const lmStatusCache = new Map<string, { expiresAt: number; status: LmStudioStatus }>();
export const lmStatusInFlight = new Map<string, Promise<LmStudioStatus>>();
export const detectedProviderCache = new Map<
  string,
  { provider: NonNullable<LmStudioStatus['detectedProvider']>; expiresAt: number }
>();

let lastDefaultLmSummary: LmStudioLiveStatusSummary | null = null;

export function getLastDefaultLmSummary(): LmStudioLiveStatusSummary | null {
  return lastDefaultLmSummary;
}

export function setLastDefaultLmSummary(summary: LmStudioLiveStatusSummary | null): void {
  lastDefaultLmSummary = summary;
}

export function buildLmStatusCacheKey(
  baseUrl: string,
  selectedModel: string,
  followLoadedModel: boolean
): string {
  return `${baseUrl}|${selectedModel}|${followLoadedModel ? '1' : '0'}`;
}

/** Clears cached Local LLM health probes (called after settings or template edits). */
export function invalidateLmStudioStatusCache(options?: { clearProvider?: boolean }): void {
  lmStatusCache.clear();
  if (options?.clearProvider) {
    detectedProviderCache.clear();
    lastDefaultLmSummary = null;
  }
}
