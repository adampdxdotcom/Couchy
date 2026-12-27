import { appConfig } from '../../../config.ts';
import { getCivitaiHeaders } from '../core/civitaiHttpClient.ts';
import { recordCivitaiCreatorProfileSnapshots } from './civitaiCreatorGrowthService.ts';
import { getCivitaiAppSetting as getAppSetting } from '../core/civitaiParseUtils.ts';
import {
  getInMemoryProfileCache,
  readPersistedProfileCache,
  setInMemoryProfileCache,
  writePersistedProfileCache,
  type CivitaiUserProfileDeps,
} from './civitaiUserProfileCache.ts';
import {
  fetchJsonWithTimeout,
  toFiniteNumberOrNull,
  unwrapTrpcPayload,
} from './civitaiUserProfileParser.ts';
import { syncDailyCivitaiProfileIfDue } from './civitaiUserProfileService.ts';
import type { CivitaiUserProfileResponse, CivitaiUserProfileStats } from '../../../../shared/apiTypes.ts';

export interface LiveProfileStatsSyncResult {
  ran: boolean;
  changed: boolean;
  followerCount: number | null;
  reason: 'updated' | 'unchanged' | 'seeded_full' | 'no_key' | 'no_username' | 'failed';
}

let inFlightLiveStatsSync: Promise<LiveProfileStatsSyncResult> | null = null;

function mergeLiveStats(
  prev: CivitaiUserProfileStats,
  rawStats: Record<string, unknown>,
  rawProfile: Record<string, unknown>
): CivitaiUserProfileStats {
  const num = (val: unknown, fallback: number | null): number | null =>
    toFiniteNumberOrNull(val) ?? fallback;
  const countObj =
    rawProfile._count && typeof rawProfile._count === 'object'
      ? (rawProfile._count as Record<string, unknown>)
      : {};

  return {
    ...prev,
    uploadCount: num(
      rawStats.uploadCountAllTime ?? rawStats.uploadCount ?? countObj.models,
      prev.uploadCount
    ),
    followerCount: num(
      rawStats.followerCountAllTime ?? rawStats.followerCount,
      prev.followerCount
    ),
    followingCount: num(
      rawStats.followingCountAllTime ?? rawStats.followingCount,
      prev.followingCount
    ),
    downloadCount: num(
      rawStats.downloadCountAllTime ?? rawStats.downloadCount,
      prev.downloadCount
    ),
    thumbsUpCount: num(
      rawStats.thumbsUpCountAllTime ?? rawStats.thumbsUpCount ?? rawStats.favoriteCountAllTime,
      prev.thumbsUpCount
    ),
    generationCount: num(
      rawStats.generationCountAllTime ?? rawStats.generationCount,
      prev.generationCount
    ),
    tippedAmountCount: num(
      rawStats.tippedAmountCountAllTime ?? rawStats.tippedAmountCount,
      prev.tippedAmountCount
    ),
  };
}

function didCoreStatsChange(a: CivitaiUserProfileStats, b: CivitaiUserProfileStats): boolean {
  return (
    a.followerCount !== b.followerCount ||
    a.followingCount !== b.followingCount ||
    a.uploadCount !== b.uploadCount ||
    a.downloadCount !== b.downloadCount ||
    a.thumbsUpCount !== b.thumbsUpCount ||
    a.generationCount !== b.generationCount ||
    a.tippedAmountCount !== b.tippedAmountCount
  );
}

/**
 * Lightweight 1-request live pulse for creator profile stats (followers, downloads,
 * thumbs up, generations, uploads) via `trpc/userProfile.get`.
 * Preserves daily-cached leaderboards, badges, and cosmetic metadata without re-scraping them.
 */
export async function syncLiveCivitaiProfileStats(options?: {
  deps?: CivitaiUserProfileDeps;
}): Promise<LiveProfileStatsSyncResult> {
  if (inFlightLiveStatsSync && !options?.deps) {
    return inFlightLiveStatsSync;
  }

  const run = async (): Promise<LiveProfileStatsSyncResult> => {
    const apiKey = (options?.deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
    if (!apiKey) {
      return { ran: false, changed: false, followerCount: null, reason: 'no_key' };
    }

    const keyPrefix = apiKey.slice(0, 8);
    let cached: CivitaiUserProfileResponse | null =
      getInMemoryProfileCache(keyPrefix) ?? readPersistedProfileCache(keyPrefix);

    // Seed full profile once if no cached snapshot exists yet
    if (!cached) {
      const seedRes = await syncDailyCivitaiProfileIfDue({ deps: options?.deps });
      const seeded = getInMemoryProfileCache(keyPrefix) ?? readPersistedProfileCache(keyPrefix);
      return {
        ran: seedRes.ran,
        changed: seedRes.ran && seedRes.connected,
        followerCount: seeded?.stats.followerCount ?? null,
        reason: seedRes.connected ? 'seeded_full' : 'failed',
      };
    }

    const username =
      cached.username?.trim() || getAppSetting('civitai_account_username')?.trim() || null;
    if (!username) {
      return {
        ran: false,
        changed: false,
        followerCount: cached.stats.followerCount ?? null,
        reason: 'no_username',
      };
    }

    const fetchFn = options?.deps?.fetchFn ?? fetch;
    const headers: Record<string, string> = {
      ...getCivitaiHeaders(),
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    };

    const trpcInput = encodeURIComponent(JSON.stringify({ json: { username } }));
    const raw = await fetchJsonWithTimeout(
      `https://civitai.com/api/trpc/userProfile.get?input=${trpcInput}`,
      headers,
      fetchFn
    );
    const profileObj = unwrapTrpcPayload(raw) as Record<string, unknown> | null;
    const rawStats =
      profileObj?.stats && typeof profileObj.stats === 'object'
        ? (profileObj.stats as Record<string, unknown>)
        : null;

    if (!profileObj || !rawStats) {
      return {
        ran: true,
        changed: false,
        followerCount: cached.stats.followerCount ?? null,
        reason: 'failed',
      };
    }

    const nextStats = mergeLiveStats(cached.stats, rawStats, profileObj);
    const changed = didCoreStatsChange(cached.stats, nextStats);
    const nowIso = new Date().toISOString();
    const updated: CivitaiUserProfileResponse = {
      ...cached,
      syncedAt: nowIso,
      stats: nextStats,
    };

    try {
      recordCivitaiCreatorProfileSnapshots(updated, nowIso);
    } catch {
      // Non-fatal if snapshot persistence fails
    }

    setInMemoryProfileCache(keyPrefix, updated);
    writePersistedProfileCache(keyPrefix, updated);

    return {
      ran: true,
      changed,
      followerCount: nextStats.followerCount,
      reason: changed ? 'updated' : 'unchanged',
    };
  };

  if (options?.deps) {
    return run();
  }

  inFlightLiveStatsSync = run().finally(() => {
    inFlightLiveStatsSync = null;
  });
  return inFlightLiveStatsSync;
}
