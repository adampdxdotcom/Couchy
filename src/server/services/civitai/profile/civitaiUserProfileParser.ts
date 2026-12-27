import { db } from '../../../db.ts';
import { toSafeHttpUrl } from '../core/civitaiUrlAndDomain.ts';
import type {
  CivitaiUserProfileBadge,
  CivitaiUserProfileLink,
  CivitaiUserProfileResponse,
} from '../../../../shared/apiTypes.ts';

const CIVITAI_IMAGE_CDN_BASE = 'https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA';

/** Resolves either a full Civitai URL or a bare Civitai CDN image UUID into a renderable image URL. */
export function resolveCivitaiImageUrl(
  raw: unknown,
  opts?: { original?: boolean }
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const direct = toSafeHttpUrl(trimmed);
  if (direct) return direct;
  // Civitai tRPC often returns bare image UUIDs for avatars, banners, and cosmetic badges
  if (/^[a-zA-Z0-9_-]{12,}$/.test(trimmed)) {
    return opts?.original
      ? `${CIVITAI_IMAGE_CDN_BASE}/${encodeURIComponent(trimmed)}/original=true/${encodeURIComponent(trimmed)}`
      : `${CIVITAI_IMAGE_CDN_BASE}/${encodeURIComponent(trimmed)}/width=450/${encodeURIComponent(trimmed)}.jpeg`;
  }
  return null;
}

/** Strips HTML tags cleanly into readable plain text for bios/descriptions. */
export function stripHtmlToText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cleaned || null;
}

export function toFiniteNumberOrNull(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/** Reads local Couchy counts (eligible characters, drafts, published posts, uploaded models). */
export function readCouchyCivitaiSummary(): CivitaiUserProfileResponse['couchySummary'] {
  const charRow = db
    .prepare(
      `SELECT
         COUNT(*) AS totalCount,
         SUM(CASE WHEN COALESCE(allow_civitai_share, 0) = 1 THEN 1 ELSE 0 END) AS eligibleCount
       FROM characters
       WHERE COALESCE(is_retired, 0) = 0`
    )
    .get() as { totalCount?: number; eligibleCount?: number } | undefined;

  const draftRow = db
    .prepare(
      `SELECT
         SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) AS draftCount
       FROM image_civitai_drafts`
    )
    .get() as { draftCount?: number } | undefined;

  const publishedPostsRow = db
    .prepare(
      `SELECT COUNT(*) AS publishedCount FROM (
         SELECT civitai_post_id FROM image_civitai_drafts WHERE status = 'published'
         UNION
         SELECT civitai_post_id FROM civitai_account_posts
       )`
    )
    .get() as { publishedCount?: number } | undefined;

  const modelRow = db
    .prepare(
      `SELECT COUNT(*) AS ownCount FROM models WHERE COALESCE(is_own_civitai_upload, 0) = 1`
    )
    .get() as { ownCount?: number } | undefined;

  return {
    eligibleCharacterCount: Number(charRow?.eligibleCount || 0),
    totalCharacterCount: Number(charRow?.totalCount || 0),
    sharedDraftCount: Number(draftRow?.draftCount || 0),
    publishedPostCount: Number(publishedPostsRow?.publishedCount || 0),
    ownUploadedModelsCount: Number(modelRow?.ownCount || 0),
  };
}

export async function fetchJsonWithTimeout(
  url: string,
  headers: Record<string, string>,
  fetchFn: typeof fetch,
  timeoutMs = 6000
): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { headers, signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function unwrapTrpcPayload(raw: any): any | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw?.result?.data;
  if (!data || typeof data !== 'object') return null;
  return data.json ?? data;
}

/** Extracts equipped badges (ordered newest-first) and nameplate cosmetics from a Civitai profile object. */
export function extractBadgesAndNameplate(profileObj: any): {
  badges: CivitaiUserProfileBadge[];
  nameplate: { name: string | null; color: string | null } | null;
} {
  const badgeEntries: Array<{
    badge: CivitaiUserProfileBadge;
    sortTimeMs: number;
    sortNumericId: number;
    originalIndex: number;
  }> = [];
  const seenBadgeKeys = new Set<string>();
  let nameplate: { name: string | null; color: string | null } | null = null;

  const cosmetics: any[] = Array.isArray(profileObj?.cosmetics) ? profileObj.cosmetics : [];
  for (let idx = 0; idx < cosmetics.length; idx++) {
    const entry = cosmetics[idx];
    const cosmetic = entry?.cosmetic ?? entry;
    if (!cosmetic || typeof cosmetic !== 'object') continue;
    const type = String(cosmetic.type || '').toLowerCase();
    const data = cosmetic.data && typeof cosmetic.data === 'object' ? cosmetic.data : {};

    if (type === 'badge') {
      const id = cosmetic.id ?? cosmetic.name ?? `badge-${badgeEntries.length}`;
      const name = String(cosmetic.name || data.name || 'Badge').trim();
      const dedupeKey = `${id}:${name.toLowerCase()}`;
      if (seenBadgeKeys.has(dedupeKey)) continue;
      seenBadgeKeys.add(dedupeKey);

      const rawDate =
        entry?.obtainedAt ??
        entry?.equippedAt ??
        cosmetic?.availableStart ??
        cosmetic?.createdAt ??
        null;
      const parsedTime = rawDate ? Date.parse(String(rawDate)) : NaN;
      const numericId = Number(cosmetic.id);

      badgeEntries.push({
        badge: {
          id,
          name,
          description: stripHtmlToText(cosmetic.description ?? data.description),
          imageUrl: resolveCivitaiImageUrl(data.url ?? cosmetic.url, { original: true }),
          animated: Boolean(data.animated),
        },
        sortTimeMs: Number.isFinite(parsedTime) ? parsedTime : 0,
        sortNumericId: Number.isFinite(numericId) ? numericId : 0,
        originalIndex: idx,
      });
    } else if (type === 'nameplate' && !nameplate) {
      const color =
        typeof data.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(data.color.trim())
          ? data.color.trim()
          : null;
      nameplate = {
        name: typeof cosmetic.name === 'string' ? cosmetic.name.trim() : null,
        color,
      };
    }
  }

  // Order badges newest-first (acquisition/equipped timestamp, then higher cosmetic ID)
  badgeEntries.sort((a, b) => {
    if (b.sortTimeMs !== a.sortTimeMs) return b.sortTimeMs - a.sortTimeMs;
    if (b.sortNumericId !== a.sortNumericId) return b.sortNumericId - a.sortNumericId;
    return a.originalIndex - b.originalIndex;
  });

  return { badges: badgeEntries.map((item) => item.badge), nameplate };
}

/** Extracts deduplicated safe HTTP(S) profile links. */
export function extractLinks(profileObj: any): CivitaiUserProfileLink[] {
  const rawLinks = Array.isArray(profileObj?.links) ? profileObj.links : [];
  const result: CivitaiUserProfileLink[] = [];
  const seen = new Set<string>();
  for (const item of rawLinks) {
    const safeUrl = toSafeHttpUrl(item?.url);
    if (!safeUrl || seen.has(safeUrl)) continue;
    seen.add(safeUrl);
    result.push({
      url: safeUrl,
      type: typeof item?.type === 'string' && item.type.trim() ? item.type.trim() : 'Website',
    });
  }
  return result;
}

/** Builds the disconnected response when CIVITAI_API_KEY is not configured. */
export function buildDisconnectedUserProfileResponse(
  couchySummary: CivitaiUserProfileResponse['couchySummary'],
  eligibleCharacterStats: CivitaiUserProfileResponse['eligibleCharacterStats']
): CivitaiUserProfileResponse {
  return {
    hasCivitaiKey: false,
    connected: false,
    error: 'CIVITAI_API_KEY is not configured.',
    syncedAt: new Date().toISOString(),
    userId: null,
    username: null,
    tier: null,
    status: null,
    isMember: false,
    subscriptions: [],
    isOnboarded: null,
    muted: false,
    isModerator: false,
    createdAt: null,
    avatarUrl: null,
    coverImageUrl: null,
    bio: null,
    location: null,
    nameplate: null,
    badges: [],
    leaderboardRanks: [],
    leaderboardRanksByDomain: {
      'civitai.com': [],
      'civitai.red': [],
    },
    links: [],
    stats: {
      uploadCount: null,
      followerCount: null,
      followingCount: null,
      downloadCount: null,
      thumbsUpCount: null,
      generationCount: null,
      tippedAmountCount: null,
      leaderboardPosition: null,
      leaderboardId: null,
    },
    profileUrl: null,
    accountSettingsUrl: 'https://civitai.com/user/account',
    couchySummary,
    eligibleCharacterStats,
  };
}
