import { appConfig } from '../../../config.ts';
import type {
  CivitaiTrendingBaseModelEntry,
  CivitaiTrendingTagEntry,
  CivitaiTrendsDomain,
  CivitaiTrendsModelType,
  CivitaiTrendsPeriod,
  CivitaiTrendsSummaryResponse,
} from '../../../../shared/civitaiTrendsTypes.ts';

const TRENDS_CACHE_TTL_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;
const SAMPLE_LIMIT = 100;
const MAX_TAGS = 30;
const MAX_BASE_MODELS = 12;

interface CacheEntry {
  expiresAt: number;
  data: CivitaiTrendsSummaryResponse;
}

const trendsCache = new Map<string, CacheEntry>();

export interface GetCivitaiTrendsDeps {
  fetchFn?: typeof fetch;
  apiKey?: string | null;
  nowMs?: () => number;
}

export function normalizeCivitaiTrendsPeriod(raw: unknown): CivitaiTrendsPeriod {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'day') return 'Day';
  if (s === 'month') return 'Month';
  return 'Week';
}

export function normalizeCivitaiTrendsModelType(raw: unknown): CivitaiTrendsModelType {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'lora') return 'LORA';
  if (s === 'checkpoint') return 'Checkpoint';
  return 'All';
}

export function normalizeCivitaiTrendsDomain(raw: unknown): CivitaiTrendsDomain {
  const s = String(raw || '').trim().toLowerCase();
  return s === 'civitai.red' || s === 'red' ? 'civitai.red' : 'civitai.com';
}

export function clearCivitaiTrendsCache(): void {
  trendsCache.clear();
}

/**
 * Aggregates raw Civitai `/api/v1/models` items into ranked hot base models and hot tags.
 * Pure helper exported for deterministic unit testing.
 */
export function aggregateCivitaiModelTrends(items: any[]): {
  sampledModels: number;
  baseModels: CivitaiTrendingBaseModelEntry[];
  tags: CivitaiTrendingTagEntry[];
} {
  const validItems = Array.isArray(items) ? items : [];
  const sampledModels = validItems.length;
  if (sampledModels === 0) {
    return { sampledModels: 0, baseModels: [], tags: [] };
  }

  const baseAcc = new Map<
    string,
    { count: number; totalDownloads: number; tagCounts: Map<string, number> }
  >();
  const tagAcc = new Map<
    string,
    {
      display: string;
      count: number;
      totalDownloads: number;
      totalThumbsUp: number;
      sampleModels: string[];
    }
  >();

  for (const item of validItems) {
    const modelName = typeof item?.name === 'string' ? item.name.trim() : '';
    const downloads = Math.max(0, Number(item?.stats?.downloadCount || 0));
    const thumbsUp = Math.max(
      0,
      Number(item?.stats?.thumbsUpCount ?? item?.stats?.favoriteCount ?? 0)
    );

    const primaryVersion = Array.isArray(item?.modelVersions) ? item.modelVersions[0] : null;
    const baseModel =
      typeof primaryVersion?.baseModel === 'string' && primaryVersion.baseModel.trim()
        ? primaryVersion.baseModel.trim()
        : 'Other';

    // Deduplicate tags case-insensitively per model so one model cannot double-count a tag
    const rawTags: string[] = Array.isArray(item?.tags) ? item.tags : [];
    const seenTags = new Set<string>();
    const cleanTags: Array<{ key: string; label: string }> = [];
    for (const rawTag of rawTags) {
      if (typeof rawTag !== 'string') continue;
      const trimmed = rawTag.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (seenTags.has(key)) continue;
      seenTags.add(key);
      cleanTags.push({ key, label: trimmed });
    }

    let baseEntry = baseAcc.get(baseModel);
    if (!baseEntry) {
      baseEntry = { count: 0, totalDownloads: 0, tagCounts: new Map() };
      baseAcc.set(baseModel, baseEntry);
    }
    baseEntry.count += 1;
    baseEntry.totalDownloads += downloads;

    for (const { key, label } of cleanTags) {
      baseEntry.tagCounts.set(label, (baseEntry.tagCounts.get(label) ?? 0) + 1);

      let tEntry = tagAcc.get(key);
      if (!tEntry) {
        tEntry = {
          display: label,
          count: 0,
          totalDownloads: 0,
          totalThumbsUp: 0,
          sampleModels: [],
        };
        tagAcc.set(key, tEntry);
      }
      tEntry.count += 1;
      tEntry.totalDownloads += downloads;
      tEntry.totalThumbsUp += thumbsUp;
      if (modelName && tEntry.sampleModels.length < 3 && !tEntry.sampleModels.includes(modelName)) {
        tEntry.sampleModels.push(modelName);
      }
    }
  }

  const toPct = (count: number) => Math.round((count / sampledModels) * 1000) / 10;

  const baseModels: CivitaiTrendingBaseModelEntry[] = Array.from(baseAcc.entries())
    .sort((a, b) => b[1].count - a[1].count || b[1].totalDownloads - a[1].totalDownloads)
    .slice(0, MAX_BASE_MODELS)
    .map(([baseModel, info]) => ({
      baseModel,
      count: info.count,
      pct: toPct(info.count),
      totalDownloads: info.totalDownloads,
      topTags: Array.from(info.tagCounts.entries())
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([tag]) => tag),
    }));

  const tags: CivitaiTrendingTagEntry[] = Array.from(tagAcc.values())
    .sort((a, b) => b.count - a.count || b.totalDownloads - a.totalDownloads)
    .slice(0, MAX_TAGS)
    .map((entry) => ({
      tag: entry.display,
      count: entry.count,
      pct: toPct(entry.count),
      totalDownloads: entry.totalDownloads,
      totalThumbsUp: entry.totalThumbsUp,
      sampleModels: entry.sampleModels,
    }));

  return { sampledModels, baseModels, tags };
}

/**
 * Fetches top trending models from Civitai `/api/v1/models` and aggregates hot tags
 * and base models, cached in memory for 15 minutes per filter combination.
 */
export async function getCivitaiTrendsSummary(params?: {
  period?: CivitaiTrendsPeriod;
  modelType?: CivitaiTrendsModelType;
  domain?: CivitaiTrendsDomain;
  forceRefresh?: boolean;
  deps?: GetCivitaiTrendsDeps;
}): Promise<CivitaiTrendsSummaryResponse> {
  const period = normalizeCivitaiTrendsPeriod(params?.period);
  const modelType = normalizeCivitaiTrendsModelType(params?.modelType);
  const domain = normalizeCivitaiTrendsDomain(params?.domain);
  const forceRefresh = Boolean(params?.forceRefresh);
  const nowMs = params?.deps?.nowMs ? params.deps.nowMs() : Date.now();
  const cacheKey = `${domain}:${period}:${modelType}`;

  if (!forceRefresh) {
    const existing = trendsCache.get(cacheKey);
    if (existing && existing.expiresAt > nowMs) {
      return { ...existing.data, cached: true };
    }
  }

  const fetchFn = params?.deps?.fetchFn || fetch;
  const apiKey = (params?.deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const qs = new URLSearchParams({
    limit: String(SAMPLE_LIMIT),
    sort: 'Most Downloaded',
    period,
    nsfw: domain === 'civitai.red' ? 'true' : 'false',
  });
  if (modelType !== 'All') {
    qs.set('types', modelType);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchFn(`https://${domain}/api/v1/models?${qs.toString()}`, {
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Civitai returned HTTP ${res.status} while loading trends.`);
    }
    const payload = (await res.json()) as { items?: any[] };
    const aggregated = aggregateCivitaiModelTrends(payload?.items || []);
    const result: CivitaiTrendsSummaryResponse = {
      period,
      modelType,
      domain,
      fetchedAt: new Date(nowMs).toISOString(),
      cached: false,
      sampledModels: aggregated.sampledModels,
      baseModels: aggregated.baseModels,
      tags: aggregated.tags,
    };

    trendsCache.set(cacheKey, {
      expiresAt: nowMs + TRENDS_CACHE_TTL_MS,
      data: result,
    });
    return result;
  } finally {
    clearTimeout(timer);
  }
}
