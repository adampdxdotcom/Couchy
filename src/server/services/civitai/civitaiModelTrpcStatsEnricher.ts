import { CivitaiTrpcClient } from './civitaiTrpcClient.ts';
import type { CivitaiDomain } from './civitaiUrlAndDomain.ts';

interface TrpcModelMetricPatch {
  collectedCount: number;
  generationCount: number;
}

const MAX_BY_ID_FALLBACKS = 24;
const BY_ID_CONCURRENCY = 4;

function readNumeric(...vals: unknown[]): number {
  for (const v of vals) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return Math.round(n);
  }
  return 0;
}

function extractMetricsFromTrpcModel(raw: any): TrpcModelMetricPatch | null {
  if (!raw || typeof raw !== 'object') return null;
  const rank = raw.rank && typeof raw.rank === 'object' ? raw.rank : {};
  const stats = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};

  let collectedCount = readNumeric(
    rank.collectedCountAllTime,
    stats.collectedCountAllTime,
    stats.collectedCount,
    raw.collectedCountAllTime,
    raw.collectedCount
  );
  let generationCount = readNumeric(
    rank.generationCountAllTime,
    stats.generationCountAllTime,
    stats.generationCount,
    raw.generationCountAllTime,
    raw.generationCount
  );

  // Sum per-version rank counts if model-level rank fields are absent
  if ((collectedCount === 0 || generationCount === 0) && Array.isArray(raw.modelVersions)) {
    let verCol = 0;
    let verGen = 0;
    for (const v of raw.modelVersions) {
      const vr = v?.rank && typeof v.rank === 'object' ? v.rank : {};
      const vs = v?.stats && typeof v.stats === 'object' ? v.stats : {};
      verCol += readNumeric(vr.collectedCountAllTime, vs.collectedCountAllTime, vs.collectedCount);
      verGen += readNumeric(
        vr.generationCountAllTime,
        vs.generationCountAllTime,
        vs.generationCount
      );
    }
    if (collectedCount === 0 && verCol > 0) collectedCount = verCol;
    if (generationCount === 0 && verGen > 0) generationCount = verGen;
  }

  return { collectedCount, generationCount };
}

function applyPatchToModel(model: any, patch: TrpcModelMetricPatch): void {
  if (!model || typeof model !== 'object') return;
  if (!model.stats || typeof model.stats !== 'object') model.stats = {};
  if (patch.collectedCount > 0) {
    model.stats.collectedCount = Math.max(
      Number(model.stats.collectedCount || 0),
      patch.collectedCount
    );
  }
  if (patch.generationCount > 0) {
    model.stats.generationCount = Math.max(
      Number(model.stats.generationCount || 0),
      patch.generationCount
    );
  }
}

/**
 * Enriches REST `/api/v1/models` records with `collectedCount` and `generationCount`
 * from authenticated Civitai tRPC (`model.getAll`, with `model.getById` fallback),
 * because the v1 REST API omits those two counters.
 */
export async function enrichCreatorModelsWithTrpcMetrics(params: {
  entries: Array<{ model: any; domain: CivitaiDomain }>;
  username: string;
  apiKey: string;
  fetchFn?: typeof fetch;
}): Promise<number> {
  const { entries, username, apiKey, fetchFn } = params;
  if (!apiKey || entries.length === 0) return 0;

  const entryById = new Map<string, { model: any; domain: CivitaiDomain }>();
  for (const e of entries) {
    const id = e.model?.id ? String(e.model.id) : '';
    if (id) entryById.set(id, e);
  }

  const matchedIds = new Set<string>();
  const trpc = new CivitaiTrpcClient(apiKey, { fetchFn, timeoutMs: 8_000 });

  // 1. Fast batch fetch via tRPC model.getAll (returns rank.collectedCountAllTime & generationCountAllTime)
  try {
    const res = await trpc.query<{ items?: any[] }>('model.getAll', {
      username,
      limit: 100,
      browsingLevel: 31,
    });
    for (const item of Array.isArray(res?.items) ? res.items : []) {
      const id = item?.id ? String(item.id) : '';
      const target = id ? entryById.get(id) : undefined;
      if (!target) continue;
      const patch = extractMetricsFromTrpcModel(item);
      if (patch) {
        applyPatchToModel(target.model, patch);
        matchedIds.add(id);
      }
    }
  } catch {
    // Best-effort enrichment; fall through to model.getById fallback
  }

  // 2. Bounded model.getById fallback for models missed by model.getAll (e.g. restricted/unlisted)
  const missing = entries
    .filter((e) => {
      const id = e.model?.id ? String(e.model.id) : '';
      return Boolean(id) && !matchedIds.has(id);
    })
    .slice(0, MAX_BY_ID_FALLBACKS);

  const byIdTrpc = new CivitaiTrpcClient(apiKey, { fetchFn, timeoutMs: 6_000 });
  for (let i = 0; i < missing.length; i += BY_ID_CONCURRENCY) {
    const batch = missing.slice(i, i + BY_ID_CONCURRENCY);
    await Promise.all(
      batch.map(async (entry) => {
        const idNum = Number(entry.model.id);
        if (!Number.isInteger(idNum) || idNum <= 0) return;
        try {
          const raw = await byIdTrpc.query<any>('model.getById', { id: idNum });
          const patch = extractMetricsFromTrpcModel(raw);
          if (patch) {
            applyPatchToModel(entry.model, patch);
            matchedIds.add(String(idNum));
          }
        } catch {
          // Non-fatal: keep REST stats intact
        }
      })
    );
  }

  return matchedIds.size;
}
