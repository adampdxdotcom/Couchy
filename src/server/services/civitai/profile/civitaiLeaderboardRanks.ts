import type { CivitaiDomain, CivitaiLeaderboardRank } from '../../../../shared/apiTypes.ts';

interface LeaderboardMeta {
  title: string;
  description: string | null;
}

function unwrapTrpcArray(raw: any): any[] {
  if (!raw || typeof raw !== 'object') return [];
  const data = raw?.result?.data;
  const payload = data && typeof data === 'object' && 'json' in data ? data.json : data;
  return Array.isArray(payload) ? payload : [];
}

function toFiniteNumberOrNull(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/** Converts a raw leaderboard slug (e.g. "krea2", "images-overall") into a readable label. */
export function formatLeaderboardSlug(slug: string): string {
  const spaced = slug
    .trim()
    .replace(/[-_]+/g, ' ')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .replace(/\s+/g, ' ');
  return spaced
    .split(' ')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** Builds a deep-linked Civitai leaderboard URL anchored directly to the user's rank row. */
export function buildLeaderboardRankUrl(
  domain: CivitaiDomain,
  leaderboardId: string,
  position: number
): string {
  const host: CivitaiDomain = domain === 'civitai.red' ? 'civitai.red' : 'civitai.com';
  return `https://${host}/leaderboard/${encodeURIComponent(leaderboardId)}#${position}`;
}

async function fetchTrpcJson(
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

export interface RawLeaderboardFetchResult {
  positions: any[];
  boardsById: Map<string, LeaderboardMeta>;
}

export interface DualDomainRawLeaderboardResult {
  com: RawLeaderboardFetchResult;
  red: RawLeaderboardFetchResult;
}

/**
 * Fetches all public Civitai leaderboard positions for a user alongside the board metadata
 * catalog (titles/descriptions) for a specific Civitai domain (`civitai.com` or `civitai.red`).
 */
export async function fetchRawCivitaiLeaderboardData(params: {
  userId: number;
  headers: Record<string, string>;
  fetchFn: typeof fetch;
  domain?: CivitaiDomain;
}): Promise<RawLeaderboardFetchResult> {
  const host: CivitaiDomain = params.domain === 'civitai.red' ? 'civitai.red' : 'civitai.com';
  const positionsInput = encodeURIComponent(JSON.stringify({ json: { userId: params.userId } }));
  const boardsInput = encodeURIComponent(JSON.stringify({ json: {} }));

  const [positionsRaw, boardsRaw] = await Promise.all([
    fetchTrpcJson(
      `https://${host}/api/trpc/leaderboard.getLeaderboardPositions?input=${positionsInput}`,
      params.headers,
      params.fetchFn
    ),
    fetchTrpcJson(
      `https://${host}/api/trpc/leaderboard.getLeaderboards?input=${boardsInput}`,
      params.headers,
      params.fetchFn
    ),
  ]);

  const boardsById = new Map<string, LeaderboardMeta>();
  for (const board of unwrapTrpcArray(boardsRaw)) {
    const id = typeof board?.id === 'string' ? board.id.trim() : '';
    if (!id) continue;
    const title =
      typeof board?.title === 'string' && board.title.trim()
        ? board.title.trim()
        : formatLeaderboardSlug(id);
    const description =
      typeof board?.description === 'string' && board.description.trim()
        ? board.description.trim()
        : null;
    boardsById.set(id.toLowerCase(), { title, description });
  }

  return {
    positions: unwrapTrpcArray(positionsRaw),
    boardsById,
  };
}

/**
 * Fetches leaderboard positions and catalogs from both `civitai.com` and `civitai.red` in parallel
 * so users can instantly switch between domains without triggering additional network requests.
 */
export async function fetchRawCivitaiLeaderboardDataBothDomains(params: {
  userId: number;
  headers: Record<string, string>;
  fetchFn: typeof fetch;
}): Promise<DualDomainRawLeaderboardResult> {
  const [com, red] = await Promise.all([
    fetchRawCivitaiLeaderboardData({ ...params, domain: 'civitai.com' }),
    fetchRawCivitaiLeaderboardData({ ...params, domain: 'civitai.red' }),
  ]);
  return { com, red };
}

/** Matches a leaderboard slug against the profile's featured board (accounting for `-red` variants). */
function matchesFeaturedLeaderboard(key: string, featuredKey: string | null): boolean {
  if (!featuredKey) return false;
  return key === featuredKey || key === `${featuredKey}-red`;
}

/**
 * Normalizes, enriches, deduplicates, and sorts a user's exposed Civitai leaderboard ranks
 * for a given domain, deep-linking every entry directly to `#<position>`.
 */
export function buildCivitaiLeaderboardRanks(params: {
  raw?: RawLeaderboardFetchResult | null;
  domain?: CivitaiDomain;
  featuredLeaderboardId?: string | null;
  featuredLeaderboardPosition?: number | null;
}): CivitaiLeaderboardRank[] {
  const domain: CivitaiDomain = params.domain === 'civitai.red' ? 'civitai.red' : 'civitai.com';
  const boardsById = params.raw?.boardsById ?? new Map<string, LeaderboardMeta>();
  const featuredKey = params.featuredLeaderboardId?.trim().toLowerCase() || null;
  const byId = new Map<string, CivitaiLeaderboardRank>();

  for (const row of params.raw?.positions ?? []) {
    const leaderboardId = typeof row?.leaderboardId === 'string' ? row.leaderboardId.trim() : '';
    const position = toFiniteNumberOrNull(row?.position);
    if (!leaderboardId || position === null || position <= 0) continue;

    const key = leaderboardId.toLowerCase();
    const existing = byId.get(key);
    if (existing && existing.position <= position) continue;

    const meta = boardsById.get(key);
    byId.set(key, {
      leaderboardId,
      title: meta?.title || formatLeaderboardSlug(leaderboardId),
      description: meta?.description ?? null,
      position,
      score: toFiniteNumberOrNull(row?.score),
      isFeatured: matchesFeaturedLeaderboard(key, featuredKey),
      url: buildLeaderboardRankUrl(domain, leaderboardId, position),
    });
  }

  // Fallback: preserve featured profile rank if leaderboard.getLeaderboardPositions failed
  if (
    featuredKey &&
    params.featuredLeaderboardId &&
    params.featuredLeaderboardPosition !== null &&
    params.featuredLeaderboardPosition !== undefined &&
    params.featuredLeaderboardPosition > 0 &&
    !byId.has(featuredKey) &&
    !byId.has(`${featuredKey}-red`)
  ) {
    const leaderboardId = params.featuredLeaderboardId.trim();
    const meta = boardsById.get(featuredKey);
    byId.set(featuredKey, {
      leaderboardId,
      title: meta?.title || formatLeaderboardSlug(leaderboardId),
      description: meta?.description ?? null,
      position: params.featuredLeaderboardPosition,
      score: null,
      isFeatured: true,
      url: buildLeaderboardRankUrl(domain, leaderboardId, params.featuredLeaderboardPosition),
    });
  }

  return Array.from(byId.values()).sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    if (a.isFeatured !== b.isFeatured) return a.isFeatured ? -1 : 1;
    return a.title.localeCompare(b.title);
  });
}
