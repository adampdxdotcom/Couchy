import { db } from '../../db.ts';
import { extractEarnPotentialMetrics } from './civitaiTelemetryCollectorService.ts';
import type {
  CivitaiAnalyticsDigestResponse,
  CivitaiDigestModelRow,
  CivitaiDigestVersionRow,
  CivitaiDigestWindowDays,
} from '../../../shared/civitaiAnalyticsDigestTypes.ts';

function roundRatio(numerator: number, denominator: number, decimals = 4): number | null {
  if (!Number.isFinite(denominator) || denominator <= 0) return null;
  const factor = 10 ** decimals;
  return Math.round((numerator / denominator) * factor) / factor;
}

function parseUtcMs(raw: string | null | undefined): number {
  if (!raw || !String(raw).trim()) return 0;
  const s = String(raw).trim();
  const normalized = s.includes('T') ? (s.endsWith('Z') ? s : `${s}Z`) : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

export interface ModelMetadataLookup {
  name: string;
  characterName: string | null;
  baseModel: string | null;
  versionIds: Set<string>;
}

/**
 * Maps `civitai_model_id` -> friendly model name, linked character, and known version IDs
 * using local `models`, `character_loras`, and `civitai_model_version_metric_snapshots`.
 */
export function buildModelMetadataLookup(): {
  byModelId: Map<string, ModelMetadataLookup>;
  modelIdByVersionId: Map<string, string>;
} {
  const byModelId = new Map<string, ModelMetadataLookup>();
  const modelIdByVersionId = new Map<string, string>();

  const localRows = db
    .prepare(
      `SELECT
         m.civitai_id AS civitaiId,
         m.civitai_version_id AS versionId,
         m.base_model AS baseModel,
         COALESCE(NULLIF(TRIM(m.nickname), ''), NULLIF(TRIM(m.name), ''), m.filename) AS displayName,
         c.name AS characterName
       FROM models m
       LEFT JOIN character_loras cl ON cl.model_id = m.id OR LOWER(cl.lora_name) = LOWER(m.filename)
       LEFT JOIN characters c ON c.id = cl.character_id
       WHERE m.civitai_id IS NOT NULL AND TRIM(m.civitai_id) != ''`
    )
    .all() as Array<{
    civitaiId: string;
    versionId: string | null;
    baseModel: string | null;
    displayName: string;
    characterName: string | null;
  }>;

  for (const row of localRows) {
    const mid = String(row.civitaiId).trim();
    const existing = byModelId.get(mid) || {
      name: row.displayName,
      characterName: row.characterName ?? null,
      baseModel: row.baseModel?.trim() || null,
      versionIds: new Set<string>(),
    };
    if (!existing.characterName && row.characterName) {
      existing.characterName = row.characterName;
    }
    if (!existing.baseModel && row.baseModel?.trim()) {
      existing.baseModel = row.baseModel.trim();
    }
    if (row.versionId && String(row.versionId).trim()) {
      const vid = String(row.versionId).trim();
      existing.versionIds.add(vid);
      modelIdByVersionId.set(vid, mid);
    }
    byModelId.set(mid, existing);
  }

  // Fill in any version IDs observed in per-version snapshots or Buzz compensation
  const verRows = db
    .prepare(
      `SELECT DISTINCT civitai_model_id, civitai_version_id
       FROM civitai_model_version_metric_snapshots`
    )
    .all() as Array<{ civitai_model_id: string; civitai_version_id: string }>;

  for (const vr of verRows) {
    const mid = String(vr.civitai_model_id).trim();
    const vid = String(vr.civitai_version_id).trim();
    if (!mid || !vid) continue;
    modelIdByVersionId.set(vid, mid);
    const entry = byModelId.get(mid) || {
      name: `Model #${mid}`,
      characterName: null,
      baseModel: null,
      versionIds: new Set<string>(),
    };
    entry.versionIds.add(vid);
    byModelId.set(mid, entry);
  }

  // Enrich model names from Buzz compensation if still generic
  const compNames = db
    .prepare(
      `SELECT DISTINCT civitai_version_id, model_name
       FROM civitai_buzz_compensation_daily
       WHERE model_name IS NOT NULL AND TRIM(model_name) != ''`
    )
    .all() as Array<{ civitai_version_id: string; model_name: string }>;
  for (const cn of compNames) {
    const mid = modelIdByVersionId.get(String(cn.civitai_version_id).trim());
    if (!mid) continue;
    const entry = byModelId.get(mid);
    if (entry && entry.name.startsWith('Model #')) {
      entry.name = cn.model_name.trim();
    }
  }

  return { byModelId, modelIdByVersionId };
}

/**
 * Computes portfolio-level headline totals and deltas over the selected window.
 */
export function computePortfolioDigest(
  windowDays: CivitaiDigestWindowDays,
  cutoffIso: string,
  cutoffDate: string
): CivitaiAnalyticsDigestResponse['portfolio'] {
  const creatorLatest = db
    .prepare(
      `SELECT follower_count, download_count, generation_count
       FROM civitai_creator_metric_snapshots
       ORDER BY captured_at DESC, id DESC LIMIT 1`
    )
    .get() as { follower_count: number; download_count: number; generation_count: number } | undefined;

  // Baseline = last snapshot at or before cutoff, else earliest snapshot in window
  const creatorBaseline =
    (db
      .prepare(
        `SELECT follower_count, download_count, generation_count
         FROM civitai_creator_metric_snapshots
         WHERE captured_at <= ?
         ORDER BY captured_at DESC, id DESC LIMIT 1`
      )
      .get(cutoffIso) as
      | { follower_count: number; download_count: number; generation_count: number }
      | undefined) ??
    (db
      .prepare(
        `SELECT follower_count, download_count, generation_count
         FROM civitai_creator_metric_snapshots
         ORDER BY captured_at ASC, id ASC LIMIT 1`
      )
      .get() as
      | { follower_count: number; download_count: number; generation_count: number }
      | undefined);

  const scoreLatest = db
    .prepare(
      `SELECT total_score FROM civitai_creator_score_snapshots
       ORDER BY captured_at DESC, id DESC LIMIT 1`
    )
    .get() as { total_score: number } | undefined;
  const scoreBaseline =
    (db
      .prepare(
        `SELECT total_score FROM civitai_creator_score_snapshots
         WHERE captured_at <= ?
         ORDER BY captured_at DESC, id DESC LIMIT 1`
      )
      .get(cutoffIso) as { total_score: number } | undefined) ??
    (db
      .prepare(
        `SELECT total_score FROM civitai_creator_score_snapshots
         ORDER BY captured_at ASC, id ASC LIMIT 1`
      )
      .get() as { total_score: number } | undefined);

  const earnLatest = db
    .prepare(
      `SELECT users_30d, jobs_30d, avg_job_cost, raw_json
       FROM civitai_earn_potential_snapshots
       ORDER BY captured_at DESC, id DESC LIMIT 1`
    )
    .get() as
    | { users_30d: number; jobs_30d: number; avg_job_cost: number; raw_json: string | null }
    | undefined;

  let resolvedUsers30d = earnLatest ? Number(earnLatest.users_30d) : null;
  let resolvedJobs30d = earnLatest ? Number(earnLatest.jobs_30d) : null;
  let resolvedAvgJobCost = earnLatest ? Number(earnLatest.avg_job_cost || 0) : null;

  // Recover values from stored raw_json if an earlier collector run stored 0 from an unwrapped ClickHouse array
  if (
    earnLatest &&
    resolvedUsers30d === 0 &&
    resolvedJobs30d === 0 &&
    earnLatest.raw_json
  ) {
    try {
      const reparsed = extractEarnPotentialMetrics(JSON.parse(earnLatest.raw_json));
      if (reparsed.users30d > 0 || reparsed.jobs30d > 0 || reparsed.avgJobCost > 0) {
        resolvedUsers30d = reparsed.users30d;
        resolvedJobs30d = reparsed.jobs30d;
        resolvedAvgJobCost = reparsed.avgJobCost;
      }
    } catch {
      // ignore malformed raw_json
    }
  }

  const buzzCompRow = db
    .prepare(
      `SELECT COALESCE(SUM(total_buzz), 0) AS total
       FROM civitai_buzz_compensation_daily
       WHERE comp_date >= ? AND account_type != 'cash_cents'`
    )
    .get(cutoffDate) as { total: number } | undefined;

  const buzzFlowRow = db
    .prepare(
      `SELECT COALESCE(SUM(gained_buzz), 0) AS gained, COALESCE(SUM(spent_buzz), 0) AS spent
       FROM civitai_buzz_report_buckets
       WHERE bucket_date >= ? AND window_type = 'day'`
    )
    .get(cutoffDate) as { gained: number; spent: number } | undefined;

  const buzzCompWindow = Number(buzzCompRow?.total || 0);
  const generationsDelta =
    creatorLatest && creatorBaseline
      ? Number(creatorLatest.generation_count) - Number(creatorBaseline.generation_count)
      : null;

  // If Civitai returned 0/0 for earnPotential despite active Buzz comp or on-site gen growth,
  // treat those fields as unavailable (null) so neither the UI nor LLM mistakes them for zero usage.
  if (
    resolvedUsers30d === 0 &&
    resolvedJobs30d === 0 &&
    (buzzCompWindow > 0 || (generationsDelta !== null && generationsDelta > 0))
  ) {
    resolvedUsers30d = null;
    resolvedJobs30d = null;
    resolvedAvgJobCost = null;
  }

  void windowDays;
  return {
    followers: creatorLatest ? Number(creatorLatest.follower_count) : null,
    followersDelta:
      creatorLatest && creatorBaseline
        ? Number(creatorLatest.follower_count) - Number(creatorBaseline.follower_count)
        : null,
    downloads: creatorLatest ? Number(creatorLatest.download_count) : null,
    downloadsDelta:
      creatorLatest && creatorBaseline
        ? Number(creatorLatest.download_count) - Number(creatorBaseline.download_count)
        : null,
    generations: creatorLatest ? Number(creatorLatest.generation_count) : null,
    generationsDelta,
    creatorScore: scoreLatest ? Number(scoreLatest.total_score) : null,
    creatorScoreDelta:
      scoreLatest && scoreBaseline
        ? Number(scoreLatest.total_score) - Number(scoreBaseline.total_score)
        : null,
    users30d: resolvedUsers30d,
    jobs30d: resolvedJobs30d,
    avgJobCost:
      resolvedAvgJobCost !== null ? Math.round(resolvedAvgJobCost * 100) / 100 : null,
    buzzCompWindow,
    buzzGainedWindow: Number(buzzFlowRow?.gained || 0),
    buzzSpentWindow: Number(buzzFlowRow?.spent || 0),
  };
}

/**
 * Computes per-model conversion ratios, window deltas, Buzz compensation, and per-version splits.
 */
export function computeModelDigestRows(params: {
  cutoffIso: string;
  cutoffDate: string;
  nowMs: number;
  modelIdFilter: string | null;
  lookup: Map<string, ModelMetadataLookup>;
  earliestShowcaseMsByModel?: Map<string, number>;
  modelPublishedMsOut?: Map<string, number>;
}): CivitaiDigestModelRow[] {
  const {
    cutoffIso,
    cutoffDate,
    nowMs,
    modelIdFilter,
    lookup,
    earliestShowcaseMsByModel,
    modelPublishedMsOut,
  } = params;

  // Buzz compensation summed per version over the active window
  const compByVersion = new Map<string, number>();
  const compRows = db
    .prepare(
      `SELECT civitai_version_id, COALESCE(SUM(total_buzz), 0) AS total
       FROM civitai_buzz_compensation_daily
       WHERE comp_date >= ? AND account_type != 'cash_cents'
       GROUP BY civitai_version_id`
    )
    .all(cutoffDate) as Array<{ civitai_version_id: string; total: number }>;
  for (const r of compRows) {
    compByVersion.set(String(r.civitai_version_id).trim(), Number(r.total || 0));
  }

  // Group per-version snapshots by modelId
  const versionsByModel = new Map<string, CivitaiDigestVersionRow[]>();
  const verIds = db
    .prepare(
      `SELECT DISTINCT civitai_model_id, civitai_version_id
       FROM civitai_model_version_metric_snapshots
       ${modelIdFilter ? 'WHERE civitai_model_id = ?' : ''}`
    )
    .all(...(modelIdFilter ? [modelIdFilter] : [])) as Array<{
    civitai_model_id: string;
    civitai_version_id: string;
  }>;

  const latestVerStmt = db.prepare(
    `SELECT version_name, base_model, download_count, thumbs_up_count
     FROM civitai_model_version_metric_snapshots
     WHERE civitai_version_id = ?
     ORDER BY captured_at DESC, id DESC LIMIT 1`
  );
  const baseVerBeforeStmt = db.prepare(
    `SELECT download_count FROM civitai_model_version_metric_snapshots
     WHERE civitai_version_id = ? AND captured_at <= ?
     ORDER BY captured_at DESC, id DESC LIMIT 1`
  );
  const baseVerEarliestStmt = db.prepare(
    `SELECT download_count FROM civitai_model_version_metric_snapshots
     WHERE civitai_version_id = ?
     ORDER BY captured_at ASC, id ASC LIMIT 1`
  );

  for (const { civitai_model_id, civitai_version_id } of verIds) {
    const latest = latestVerStmt.get(civitai_version_id) as
      | {
          version_name: string | null;
          base_model: string | null;
          download_count: number;
          thumbs_up_count: number;
        }
      | undefined;
    if (!latest) continue;
    const base =
      (baseVerBeforeStmt.get(civitai_version_id, cutoffIso) as { download_count: number } | undefined) ??
      (baseVerEarliestStmt.get(civitai_version_id) as { download_count: number } | undefined);

    const row: CivitaiDigestVersionRow = {
      versionId: String(civitai_version_id),
      versionName: latest.version_name || `v${civitai_version_id}`,
      baseModel: latest.base_model ?? null,
      downloadsTotal: Number(latest.download_count || 0),
      downloadsDelta: Math.max(0, Number(latest.download_count || 0) - Number(base?.download_count || 0)),
      thumbsUpTotal: Number(latest.thumbs_up_count || 0),
      buzzCompWindow: compByVersion.get(String(civitai_version_id)) || 0,
    };
    const list = versionsByModel.get(civitai_model_id) || [];
    list.push(row);
    versionsByModel.set(civitai_model_id, list);
  }

  // Distinct tracked models from parent model snapshots
  const modelMetaRows = db
    .prepare(
      `SELECT civitai_model_id, COUNT(*) AS cnt, MIN(captured_at) AS firstAt
       FROM civitai_model_metric_snapshots
       ${modelIdFilter ? 'WHERE civitai_model_id = ?' : ''}
       GROUP BY civitai_model_id`
    )
    .all(...(modelIdFilter ? [modelIdFilter] : [])) as Array<{
    civitai_model_id: string;
    cnt: number;
    firstAt: string;
  }>;

  const latestModelStmt = db.prepare(
    `SELECT captured_at, download_count, thumbs_up_count, collected_count,
            generation_count, tipped_amount_count, photo_reaction_count
     FROM civitai_model_metric_snapshots
     WHERE civitai_model_id = ?
     ORDER BY captured_at DESC, id DESC LIMIT 1`
  );
  const baseModelBeforeStmt = db.prepare(
    `SELECT captured_at, download_count, thumbs_up_count, photo_reaction_count
     FROM civitai_model_metric_snapshots
     WHERE civitai_model_id = ? AND captured_at <= ?
     ORDER BY captured_at DESC, id DESC LIMIT 1`
  );
  const baseModelEarliestStmt = db.prepare(
    `SELECT captured_at, download_count, thumbs_up_count, photo_reaction_count
     FROM civitai_model_metric_snapshots
     WHERE civitai_model_id = ?
     ORDER BY captured_at ASC, id ASC LIMIT 1`
  );

  const out: CivitaiDigestModelRow[] = [];

  for (const m of modelMetaRows) {
    const mid = String(m.civitai_model_id);
    const latest = latestModelStmt.get(mid) as
      | {
          captured_at: string;
          download_count: number;
          thumbs_up_count: number;
          collected_count: number;
          generation_count: number;
          tipped_amount_count: number;
          photo_reaction_count: number;
        }
      | undefined;
    if (!latest) continue;

    const base =
      (baseModelBeforeStmt.get(mid, cutoffIso) as
        | {
            captured_at: string;
            download_count: number;
            thumbs_up_count: number;
            photo_reaction_count: number;
          }
        | undefined) ??
      (baseModelEarliestStmt.get(mid) as
        | {
            captured_at: string;
            download_count: number;
            thumbs_up_count: number;
            photo_reaction_count: number;
          }
        | undefined);

    const dlTotal = Number(latest.download_count || 0);
    const dlDelta = Math.max(0, dlTotal - Number(base?.download_count ?? dlTotal));
    const tuTotal = Number(latest.thumbs_up_count || 0);
    const tuDelta = Math.max(0, tuTotal - Number(base?.thumbs_up_count ?? tuTotal));
    const colTotal = Number(latest.collected_count || 0);
    const genTotal = Number(latest.generation_count || 0);
    const prTotal = Number(latest.photo_reaction_count || 0);
    const prDelta = Math.max(0, prTotal - Number(base?.photo_reaction_count ?? prTotal));

    const baseMs = Math.max(parseUtcMs(cutoffIso), parseUtcMs(base?.captured_at));
    const spanDays = Math.max(1, (nowMs - (baseMs || nowMs)) / 86_400_000);

    const meta = lookup.get(mid);
    const versions = (versionsByModel.get(mid) || []).sort(
      (a, b) => b.downloadsTotal - a.downloadsTotal
    );

    // Sum Buzz compensation across all known versions of this model
    const allVerIds = new Set<string>([
      ...(meta?.versionIds ? Array.from(meta.versionIds) : []),
      ...versions.map((v) => v.versionId),
    ]);
    let buzzCompWindow = 0;
    for (const vid of allVerIds) {
      buzzCompWindow += compByVersion.get(vid) || 0;
    }

    const earliestSnap = baseModelEarliestStmt.get(mid) as
      | { captured_at: string; download_count: number }
      | undefined;
    const showcaseMs = earliestShowcaseMsByModel?.get(mid) ?? 0;
    const firstSnapMs = parseUtcMs(earliestSnap?.captured_at);
    // Estimate launch date from showcase post or earliest snapshot when tracked from launch (<=40 DLs)
    const publishedMs =
      showcaseMs > 0
        ? showcaseMs
        : firstSnapMs > 0 && Number(earliestSnap?.download_count ?? 999) <= 40
          ? firstSnapMs
          : 0;
    if (publishedMs > 0 && modelPublishedMsOut) {
      modelPublishedMsOut.set(mid, publishedMs);
    }
    const daysSincePublished =
      publishedMs > 0 ? Math.max(0, Math.round((nowMs - publishedMs) / 86_400_000)) : null;

    out.push({
      civitaiModelId: mid,
      name: meta?.name || `Model #${mid}`,
      characterName: meta?.characterName ?? null,
      baseModel: meta?.baseModel ?? versions.find((v) => v.baseModel)?.baseModel ?? null,
      daysSincePublished,
      snapshotCount: Number(m.cnt || 0),
      downloadsTotal: dlTotal,
      downloadsDelta: dlDelta,
      downloadsPerDay: Math.round((dlDelta / spanDays) * 10) / 10,
      thumbsUpTotal: tuTotal,
      thumbsUpDelta: tuDelta,
      collectedTotal: colTotal,
      generationTotal: genTotal,
      tippedBuzzTotal: Number(latest.tipped_amount_count || 0),
      photoReactionsTotal: prTotal,
      photoReactionsDelta: prDelta,
      thumbsUpRate: roundRatio(tuTotal, dlTotal),
      collectRate: roundRatio(colTotal, dlTotal),
      // Only report gen/download when model actually has on-site generation activity
      genPerDownload: genTotal > 0 ? roundRatio(genTotal, dlTotal, 2) : null,
      buzzCompWindow,
      versions,
    });
  }

  return out.sort(
    (a, b) => b.downloadsDelta - a.downloadsDelta || b.downloadsTotal - a.downloadsTotal
  );
}
