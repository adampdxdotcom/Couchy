import crypto from 'crypto';
import { appConfig } from '../../../config.ts';
import { CivitaiMcpClient } from '../core/civitaiMcpClient.ts';
import {
  getCivitaiAppSetting as getAppSetting,
  setCivitaiAppSetting as setAppSetting,
} from '../core/civitaiParseUtils.ts';
import type { ListCommentsFn } from '../core/civitaiCommentsService.ts';
import { resolveCivitaiDomain, type CivitaiDomain } from '../core/civitaiHttpAndParse.ts';
import { enrichCreatorModelsWithTrpcMetrics } from '../models/civitaiModelTrpcStatsEnricher.ts';

const WHOAMI_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 9000;

export interface CivitaiCreatorModelsDeps {
  apiKey?: string;
  fetchFn?: typeof fetch;
  listCommentsFn?: ListCommentsFn;
  whoAmIFn?: () => Promise<{ username: string | null }>;
}

function hashApiKeyShort(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 12);
}

/**
 * Resolves and caches the authenticated Civitai username via MCP `whoami`.
 */
export async function resolveAuthenticatedCivitaiUsername(options?: {
  forceRefresh?: boolean;
  deps?: CivitaiCreatorModelsDeps;
}): Promise<string | null> {
  const key = (options?.deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!key && !options?.deps?.whoAmIFn) {
    return null;
  }

  const keyTag = key ? hashApiKeyShort(key) : 'stub';
  const storedKeyTag = getAppSetting('civitai_account_key_tag');
  const storedUser = getAppSetting('civitai_account_username')?.trim() || null;
  const storedSyncedAt = Number(getAppSetting('civitai_account_username_ts') || 0);

  if (
    !options?.forceRefresh &&
    storedUser &&
    storedKeyTag === keyTag &&
    storedSyncedAt > 0 &&
    Date.now() - storedSyncedAt < WHOAMI_CACHE_TTL_MS
  ) {
    return storedUser;
  }

  try {
    let username: string | null = null;
    if (options?.deps?.whoAmIFn) {
      const res = await options.deps.whoAmIFn();
      username = res?.username?.trim() || null;
    } else {
      const client = new CivitaiMcpClient(key, { fetchFn: options?.deps?.fetchFn });
      await client.initialize();
      const res = await client.getWhoAmI();
      username = res.username;
    }

    if (username) {
      setAppSetting('civitai_account_username', username);
      setAppSetting('civitai_account_key_tag', keyTag);
      setAppSetting('civitai_account_username_ts', String(Date.now()));
    }
    return username;
  } catch {
    return storedKeyTag === keyTag ? storedUser : null;
  }
}

async function fetchRawCreatorModelsPage(
  domain: CivitaiDomain,
  username: string,
  headers: Record<string, string>,
  fetchFn: typeof fetch,
  cursor?: string | null
): Promise<{ items: any[]; nextCursor: string | null } | null> {
  const params = new URLSearchParams({
    username,
    limit: '100',
    nsfw: 'true',
  });
  if (cursor) params.set('cursor', cursor);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const res = await fetchFn(`https://${domain}/api/v1/models?${params.toString()}`, {
      headers,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as { items?: any[]; metadata?: { nextCursor?: string } };
    return {
      items: Array.isArray(data?.items) ? data.items : [],
      nextCursor:
        typeof data?.metadata?.nextCursor === 'string' && data.metadata.nextCursor.trim()
          ? data.metadata.nextCursor.trim()
          : null,
    };
  } catch {
    return null;
  }
}

/**
 * Fetches all raw model pages for a Civitai creator across civitai.com and civitai.red,
 * optionally enriching with live tRPC metrics when using real network transport.
 */
export async function fetchAllRawCreatorModels(
  username: string,
  deps?: CivitaiCreatorModelsDeps
): Promise<Array<{ model: any; domain: CivitaiDomain }>> {
  const fetchFn = deps?.fetchFn || fetch;
  const key = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;

  const byModelId = new Map<string, { model: any; domain: CivitaiDomain }>();

  for (const domain of ['civitai.com', 'civitai.red'] as CivitaiDomain[]) {
    let cursor: string | null = null;
    for (let page = 0; page < 4; page++) {
      const pageRes = await fetchRawCreatorModelsPage(domain, username, headers, fetchFn, cursor);
      if (!pageRes) break;

      for (const item of pageRes.items) {
        const idStr = item?.id ? String(item.id) : '';
        if (!idStr) continue;
        const resolvedDomain = resolveCivitaiDomain(item, null, domain);
        const existing = byModelId.get(idStr);
        // Prefer civitai.red entry if flagged NSFW/restricted on .red
        if (!existing || resolvedDomain === 'civitai.red') {
          byModelId.set(idStr, { model: item, domain: resolvedDomain });
        }
      }

      if (!pageRes.nextCursor || pageRes.items.length === 0) break;
      cursor = pageRes.nextCursor;
    }
  }

  const entries = Array.from(byModelId.values());
  if (key && entries.length > 0 && !deps?.fetchFn) {
    await enrichCreatorModelsWithTrpcMetrics({ entries, username, apiKey: key });
  }
  return entries;
}
