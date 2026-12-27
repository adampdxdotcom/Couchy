import { appConfig } from '../../../config.ts';
import { getCivitaiHeaders } from '../core/civitaiHttpClient.ts';
import { CivitaiMcpClient } from '../core/civitaiMcpClient.ts';
import { readEligibleCharacterCivitaiStats } from './civitaiEligibleCharacterStats.ts';
import {
  buildCivitaiLeaderboardRanks,
  fetchRawCivitaiLeaderboardDataBothDomains,
  type DualDomainRawLeaderboardResult,
} from './civitaiLeaderboardRanks.ts';
import { recordCivitaiCreatorProfileSnapshots } from './civitaiCreatorGrowthService.ts';
import { readLatestCreatorScoreSummary } from './civitaiCreatorJourneyParser.ts';
import {
  getCivitaiAppSetting as getAppSetting,
  setCivitaiAppSetting as setAppSetting,
} from '../core/civitaiParseUtils.ts';
import {
  clearCivitaiUserProfileCache,
  DAILY_PROFILE_SYNC_HOUR_PT,
  DAILY_PROFILE_SYNC_MINUTE_PT,
  getInMemoryProfileCache,
  getLastDailyProfileSyncDate,
  getPacificClockParts,
  readPersistedProfileCache,
  setInMemoryProfileCache,
  setLastDailyProfileSyncDate,
  writePersistedProfileCache,
  type CivitaiUserProfileDeps,
} from './civitaiUserProfileCache.ts';
import {
  buildDisconnectedUserProfileResponse,
  extractBadgesAndNameplate,
  extractLinks,
  fetchJsonWithTimeout,
  readCouchyCivitaiSummary,
  resolveCivitaiImageUrl,
  stripHtmlToText,
  toFiniteNumberOrNull,
  unwrapTrpcPayload,
} from './civitaiUserProfileParser.ts';
import type {
  CivitaiUserProfileResponse,
  CivitaiUserProfileStats,
} from '../../../../shared/apiTypes.ts';

export {
  clearCivitaiUserProfileCache,
  DAILY_PROFILE_SYNC_HOUR_PT,
  DAILY_PROFILE_SYNC_MINUTE_PT,
  getPacificClockParts,
  type CivitaiUserProfileDeps,
};

/**
 * Checks whether the daily 5:45 PM PT profile/badges/leaderboard sync is due (or if no cached
 * snapshot exists yet) and refreshes it in the background when needed.
 */
export async function syncDailyCivitaiProfileIfDue(options?: {
  now?: Date;
  deps?: CivitaiUserProfileDeps;
}): Promise<{
  ran: boolean;
  connected: boolean;
  reason: 'initial' | 'daily_1745_pt' | 'cached' | 'no_key';
}> {
  const apiKey = (options?.deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    return { ran: false, connected: false, reason: 'no_key' };
  }

  const keyPrefix = apiKey.slice(0, 8);
  const now = options?.now ?? new Date();
  const pt = getPacificClockParts(now);
  const targetMinutes = DAILY_PROFILE_SYNC_HOUR_PT * 60 + DAILY_PROFILE_SYNC_MINUTE_PT;
  const hasCache = Boolean(readPersistedProfileCache(keyPrefix));
  const lastDailyDate = getLastDailyProfileSyncDate();
  const isPastDailySlot = pt.totalMinutes >= targetMinutes;
  const dailySlotDue = isPastDailySlot && lastDailyDate !== pt.dateKey;

  if (hasCache && !dailySlotDue) {
    return { ran: false, connected: true, reason: 'cached' };
  }

  const reason = dailySlotDue ? 'daily_1745_pt' : 'initial';
  const profile = await getCivitaiUserProfile({
    forceRefresh: true,
    deps: options?.deps,
  });

  if (profile.connected) {
    // Persist cache even when invoked with test deps so daily gate tests observe the cached snapshot
    if (options?.deps) {
      writePersistedProfileCache(keyPrefix, profile);
    }
    if (isPastDailySlot) {
      setLastDailyProfileSyncDate(pt.dateKey);
    }
  }

  return { ran: true, connected: profile.connected, reason };
}

/**
 * Fetches and aggregates the authenticated Civitai user's profile across MCP `whoami`,
 * REST `/api/v1/me`, and public/authenticated Civitai profile enrichment (avatar, cover,
 * bio, social links, equipped badges, and creator stats), plus local Couchy counts.
 */
export async function getCivitaiUserProfile(options?: {
  forceRefresh?: boolean;
  deps?: CivitaiUserProfileDeps;
}): Promise<CivitaiUserProfileResponse> {
  const apiKey = (options?.deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  const hasCivitaiKey = Boolean(apiKey);
  const couchySummary = readCouchyCivitaiSummary();
  const eligibleCharacterStats = readEligibleCharacterCivitaiStats();
  const creatorScoreSummary = readLatestCreatorScoreSummary();
  const creatorScoreFields = {
    creatorScore: creatorScoreSummary.score,
    creatorScoreTier: creatorScoreSummary.tierName,
    creatorScoreTierAccent: creatorScoreSummary.tierAccent,
  };

  if (!hasCivitaiKey) {
    return buildDisconnectedUserProfileResponse(couchySummary, eligibleCharacterStats);
  }

  const keyPrefix = apiKey.slice(0, 8);
  if (!options?.forceRefresh && !options?.deps) {
    const inMemory = getInMemoryProfileCache(keyPrefix);
    if (inMemory) {
      return { ...inMemory, ...creatorScoreFields, couchySummary, eligibleCharacterStats };
    }
    const persisted = readPersistedProfileCache(keyPrefix);
    if (persisted) {
      setInMemoryProfileCache(keyPrefix, persisted);
      return { ...persisted, ...creatorScoreFields, couchySummary, eligibleCharacterStats };
    }
  }

  const fetchFn = options?.deps?.fetchFn ?? fetch;
  const headers: Record<string, string> = {
    ...getCivitaiHeaders(),
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
  };

  // Run MCP whoami and REST /api/v1/me in parallel for core identity & membership
  const whoamiPromise = (async () => {
    try {
      if (options?.deps?.whoamiFn) {
        return await options.deps.whoamiFn();
      }
      const mcp = new CivitaiMcpClient(apiKey, { fetchFn });
      return await mcp.getWhoAmI();
    } catch {
      return null;
    }
  })();

  const restMePromise = fetchJsonWithTimeout('https://civitai.com/api/v1/me', headers, fetchFn);
  const [whoami, restMe] = await Promise.all([whoamiPromise, restMePromise]);

  const storedUsername = getAppSetting('civitai_account_username')?.trim() || null;
  const username =
    (typeof whoami?.username === 'string' && whoami.username.trim()) ||
    (typeof restMe?.username === 'string' && restMe.username.trim()) ||
    storedUsername ||
    null;

  if (username && username !== storedUsername && !options?.deps) {
    setAppSetting('civitai_account_username', username);
    setAppSetting('civitai_account_username_ts', String(Date.now()));
  }

  const userId =
    toFiniteNumberOrNull(whoami?.userId) ?? toFiniteNumberOrNull(restMe?.id) ?? null;

  // Enrich with Civitai profile data (avatar, cover, bio, links, badges, stats) and leaderboard ranks in parallel
  let richProfile: any = null;
  let creatorObj: any = null;
  let rawLeaderboardData: DualDomainRawLeaderboardResult | null = null;
  const leaderboardPromise =
    userId !== null
      ? fetchRawCivitaiLeaderboardDataBothDomains({ userId, headers, fetchFn })
      : Promise.resolve(null);

  if (username) {
    const trpcInput = encodeURIComponent(JSON.stringify({ json: { username } }));
    const [profileRaw, creatorRaw, lbData] = await Promise.all([
      fetchJsonWithTimeout(
        `https://civitai.com/api/trpc/userProfile.get?input=${trpcInput}`,
        headers,
        fetchFn
      ),
      fetchJsonWithTimeout(
        `https://civitai.com/api/trpc/user.getCreator?input=${trpcInput}`,
        headers,
        fetchFn
      ),
      leaderboardPromise,
    ]);
    richProfile = unwrapTrpcPayload(profileRaw);
    creatorObj = unwrapTrpcPayload(creatorRaw);
    rawLeaderboardData = lbData;
  } else {
    rawLeaderboardData = await leaderboardPromise;
  }

  const mergedProfile = richProfile || creatorObj || {};
  const resolvedUserId = userId ?? toFiniteNumberOrNull(mergedProfile?.id);
  if (!rawLeaderboardData && resolvedUserId !== null) {
    rawLeaderboardData = await fetchRawCivitaiLeaderboardDataBothDomains({
      userId: resolvedUserId,
      headers,
      fetchFn,
    });
  }

  const profileSub = mergedProfile?.profile || {};
  const statsObj = mergedProfile?.stats || creatorObj?.stats || {};
  const rankObj = mergedProfile?.rank || creatorObj?.rank || {};

  const { badges, nameplate } = extractBadgesAndNameplate(
    richProfile?.cosmetics ? richProfile : creatorObj || {}
  );
  const links = extractLinks(richProfile?.links ? richProfile : creatorObj || {});

  const subscriptions: string[] = Array.isArray(restMe?.subscriptions)
    ? restMe.subscriptions.map((s: unknown) => String(s)).filter(Boolean)
    : [];

  const tier =
    (typeof restMe?.tier === 'string' && restMe.tier.trim()) ||
    (typeof whoami?.tier === 'string' && whoami.tier.trim()) ||
    (typeof mergedProfile?.tier === 'string' && mergedProfile.tier.trim()) ||
    null;

  const connected = Boolean(whoami || restMe || richProfile || creatorObj);
  const stats: CivitaiUserProfileStats = {
    uploadCount: toFiniteNumberOrNull(
      statsObj.uploadCountAllTime ?? statsObj.uploadCount ?? mergedProfile?._count?.models
    ),
    followerCount: toFiniteNumberOrNull(
      statsObj.followerCountAllTime ?? statsObj.followerCount
    ),
    followingCount: toFiniteNumberOrNull(
      statsObj.followingCountAllTime ?? statsObj.followingCount
    ),
    downloadCount: toFiniteNumberOrNull(
      statsObj.downloadCountAllTime ?? statsObj.downloadCount
    ),
    thumbsUpCount: toFiniteNumberOrNull(
      statsObj.thumbsUpCountAllTime ?? statsObj.thumbsUpCount ?? statsObj.favoriteCountAllTime
    ),
    generationCount: toFiniteNumberOrNull(
      statsObj.generationCountAllTime ?? statsObj.generationCount
    ),
    tippedAmountCount: toFiniteNumberOrNull(
      statsObj.tippedAmountCountAllTime ?? statsObj.tippedAmountCount
    ),
    leaderboardPosition: toFiniteNumberOrNull(
      rankObj.leaderboardRank ?? rankObj.leaderboardPosition
    ),
    leaderboardId:
      typeof rankObj.leaderboardId === 'string' && rankObj.leaderboardId.trim()
        ? rankObj.leaderboardId.trim()
        : null,
  };

  const comLeaderboardRanks = buildCivitaiLeaderboardRanks({
    raw: rawLeaderboardData?.com,
    domain: 'civitai.com',
    featuredLeaderboardId: stats.leaderboardId,
    featuredLeaderboardPosition: stats.leaderboardPosition,
  });
  const redLeaderboardRanks = buildCivitaiLeaderboardRanks({
    raw: rawLeaderboardData?.red,
    domain: 'civitai.red',
    featuredLeaderboardId: stats.leaderboardId,
    // Do not fabricate a .com featured rank into .red if .red returned no positions
    featuredLeaderboardPosition: null,
  });

  const response: CivitaiUserProfileResponse = {
    hasCivitaiKey: true,
    connected,
    error: connected
      ? null
      : 'Could not reach Civitai right now. Verify your CIVITAI_API_KEY and internet access.',
    syncedAt: new Date().toISOString(),
    userId: resolvedUserId,
    username,
    tier,
    status:
      typeof restMe?.status === 'string' && restMe.status.trim() ? restMe.status.trim() : null,
    isMember: Boolean(restMe?.isMember || (tier && tier.toLowerCase() !== 'free')),
    subscriptions,
    isOnboarded: whoami ? Boolean(whoami.isOnboarded) : null,
    muted: Boolean(whoami?.muted),
    isModerator: Boolean(whoami?.isModerator || mergedProfile?.isModerator),
    createdAt:
      typeof mergedProfile?.createdAt === 'string'
        ? mergedProfile.createdAt
        : typeof creatorObj?.createdAt === 'string'
        ? creatorObj.createdAt
        : null,
    avatarUrl:
      resolveCivitaiImageUrl(mergedProfile?.profilePicture?.url) ??
      resolveCivitaiImageUrl(mergedProfile?.image) ??
      resolveCivitaiImageUrl(creatorObj?.image) ??
      null,
    coverImageUrl:
      resolveCivitaiImageUrl(profileSub?.coverImage?.url) ??
      resolveCivitaiImageUrl(mergedProfile?.coverImage?.url) ??
      null,
    bio: stripHtmlToText(profileSub?.bio ?? profileSub?.message ?? mergedProfile?.bio),
    location:
      typeof profileSub?.location === 'string' && profileSub.location.trim()
        ? profileSub.location.trim()
        : null,
    nameplate,
    badges,
    leaderboardRanks: comLeaderboardRanks,
    leaderboardRanksByDomain: {
      'civitai.com': comLeaderboardRanks,
      'civitai.red': redLeaderboardRanks,
    },
    links,
    stats,
    ...creatorScoreFields,
    profileUrl: username ? `https://civitai.com/user/${encodeURIComponent(username)}` : null,
    accountSettingsUrl: 'https://civitai.com/user/account',
    couchySummary,
    eligibleCharacterStats,
  };

  if (connected) {
    try {
      recordCivitaiCreatorProfileSnapshots(response, response.syncedAt);
    } catch {
      // Non-fatal if snapshot persistence fails
    }
  }

  if (!options?.deps && connected) {
    setInMemoryProfileCache(keyPrefix, response);
    writePersistedProfileCache(keyPrefix, response);
  }

  return response;
}
