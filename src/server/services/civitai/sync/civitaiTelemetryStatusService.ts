import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import type {
  CivitaiTelemetrySourceHealth,
  CivitaiTelemetrySourceKey,
  CivitaiTelemetrySourceStatus,
  CivitaiTelemetryStatusResponse,
} from '../../../../shared/civitaiPerformanceTypes.ts';

interface TableStatsRow {
  rowCount: number;
  distinctEntities: number;
  firstCapturedAt: string | null;
  lastCapturedAt: string | null;
}

interface CollectorStateRow {
  source_key: string;
  status: string;
  last_attempt_at: string | null;
  last_success_at: string | null;
  next_due_at: string | null;
  items_last_run: number;
  last_error: string | null;
  meta_json: string | null;
}

const SOURCE_META: Record<CivitaiTelemetrySourceKey, { label: string; description: string }> = {
  post_snapshots: {
    label: 'Post Momentum',
    description: 'Per-post reaction & comment snapshots (piggybacked on 60s feed)',
  },
  version_snapshots: {
    label: 'Version Downloads',
    description: 'Per-model-version downloads & ratings (piggybacked on model sync)',
  },
  buzz_compensation: {
    label: 'Daily Gen Buzz',
    description: 'Daily per-version generation compensation & tips',
  },
  earn_potential: {
    label: '30d Reach & Jobs',
    description: 'Unique generating users, 30d job count & average job cost',
  },
  buzz_report: {
    label: 'Buzz Daily Flow',
    description: 'Daily gained and spent Buzz revenue buckets',
  },
  creator_score: {
    label: 'Creator Score',
    description: 'Creator Score & milestone count history',
  },
  creator_engagement: {
    label: 'Views & Collects',
    description: 'Image/video views (7d/30d/all) & collects via Creator Engagement API',
  },
};

function readTableStats(
  table: string,
  timeCol: string,
  distinctExpr: string
): TableStatsRow {
  const row = db
    .prepare(
      `SELECT
         COUNT(*) AS rowCount,
         COUNT(DISTINCT ${distinctExpr}) AS distinctEntities,
         MIN(${timeCol}) AS firstCapturedAt,
         MAX(${timeCol}) AS lastCapturedAt
       FROM ${table}`
    )
    .get() as TableStatsRow | undefined;

  return {
    rowCount: Number(row?.rowCount || 0),
    distinctEntities: Number(row?.distinctEntities || 0),
    firstCapturedAt: row?.firstCapturedAt ?? null,
    lastCapturedAt: row?.lastCapturedAt ?? null,
  };
}

function normalizeHealth(
  rawStatus: string | undefined,
  rowCount: number
): CivitaiTelemetrySourceHealth {
  if (rawStatus === 'active' || rawStatus === 'gated' || rawStatus === 'error') {
    return rawStatus;
  }
  return rowCount > 0 ? 'active' : 'idle';
}

/**
 * Summarizes all locally banked Civitai background telemetry tables, collector cooldowns,
 * and latest highlight metrics for the Collector Status panel.
 */
export function getCivitaiTelemetryStatus(): CivitaiTelemetryStatusResponse {
  const stateRows = db
    .prepare(`SELECT * FROM civitai_telemetry_collector_state`)
    .all() as CollectorStateRow[];
  const stateByKey = new Map(stateRows.map((r) => [r.source_key, r]));

  const postStats = readTableStats('civitai_post_metric_snapshots', 'captured_at', 'civitai_post_id');
  const versionStats = readTableStats(
    'civitai_model_version_metric_snapshots',
    'captured_at',
    'civitai_version_id'
  );
  const buzzCompStats = readTableStats('civitai_buzz_compensation_daily', 'comp_date', 'comp_date');
  const earnStats = readTableStats('civitai_earn_potential_snapshots', 'captured_at', 'id');
  const reportStats = readTableStats('civitai_buzz_report_buckets', 'bucket_date', 'bucket_date');
  const scoreStats = readTableStats('civitai_creator_score_snapshots', 'captured_at', 'id');
  const engagementStats = readTableStats(
    'civitai_engagement_snapshots',
    'captured_at',
    `entity_type || ':' || entity_id`
  );

  const statsByKey: Record<CivitaiTelemetrySourceKey, TableStatsRow> = {
    post_snapshots: postStats,
    version_snapshots: versionStats,
    buzz_compensation: buzzCompStats,
    earn_potential: earnStats,
    buzz_report: reportStats,
    creator_score: scoreStats,
    creator_engagement: engagementStats,
  };

  const sources: CivitaiTelemetrySourceStatus[] = (
    Object.keys(SOURCE_META) as CivitaiTelemetrySourceKey[]
  ).map((key) => {
    const st = stateByKey.get(key);
    const tbl = statsByKey[key];
    return {
      key,
      label: SOURCE_META[key].label,
      description: SOURCE_META[key].description,
      status: normalizeHealth(st?.status, tbl.rowCount),
      rowCount: tbl.rowCount,
      distinctEntities: tbl.distinctEntities,
      firstCapturedAt: tbl.firstCapturedAt,
      lastCapturedAt: st?.last_success_at ?? tbl.lastCapturedAt,
      lastAttemptAt: st?.last_attempt_at ?? null,
      nextDueAt: st?.next_due_at ?? null,
      itemsLastRun: Number(st?.items_last_run || 0),
      note: st?.last_error ?? null,
    };
  });

  const latestEarn = db
    .prepare(
      `SELECT users_30d, jobs_30d
       FROM civitai_earn_potential_snapshots
       ORDER BY captured_at DESC, id DESC
       LIMIT 1`
    )
    .get() as { users_30d: number; jobs_30d: number } | undefined;

  const latestScore = db
    .prepare(
      `SELECT total_score
       FROM civitai_creator_score_snapshots
       ORDER BY captured_at DESC, id DESC
       LIMIT 1`
    )
    .get() as { total_score: number } | undefined;

  const cutoff30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const buzzComp30dRow = db
    .prepare(
      `SELECT COALESCE(SUM(total_buzz), 0) AS total
       FROM civitai_buzz_compensation_daily
       WHERE comp_date >= ? AND account_type != 'cash_cents'`
    )
    .get(cutoff30d) as { total: number } | undefined;

  const viewEntitiesRow = db
    .prepare(
      `SELECT COUNT(DISTINCT entity_type || ':' || entity_id) AS c
       FROM civitai_engagement_snapshots
       WHERE views_all IS NOT NULL OR views_30d IS NOT NULL OR views_7d IS NOT NULL`
    )
    .get() as { c: number } | undefined;

  const engState = stateByKey.get('creator_engagement');
  let viewsEndpointActive = Number(viewEntitiesRow?.c || 0) > 0;
  if (!viewsEndpointActive && engState?.status === 'active' && engState.meta_json) {
    try {
      const meta = JSON.parse(engState.meta_json);
      viewsEndpointActive = Boolean(meta?.hasViews);
    } catch {
      // ignore malformed meta
    }
  }

  const totalRows = sources.reduce((sum, s) => sum + s.rowCount, 0);

  return {
    hasCivitaiKey: Boolean(appConfig.civitaiApiKey?.trim()),
    totalRows,
    viewsEndpointActive,
    highlights: {
      users30d: latestEarn ? Number(latestEarn.users_30d) : null,
      jobs30d: latestEarn ? Number(latestEarn.jobs_30d) : null,
      creatorScore: latestScore ? Number(latestScore.total_score) : null,
      trackedPosts: postStats.distinctEntities,
      trackedVersions: versionStats.distinctEntities,
      buzzCompDays: buzzCompStats.distinctEntities,
      buzzCompTotal30d: Number(buzzComp30dRow?.total || 0),
      trackedViewEntities: Number(viewEntitiesRow?.c || 0),
    },
    sources,
  };
}
