import { db } from '../../../db.ts';
import { logger } from '../../../logger.ts';
import type { CivitaiTrpcClient } from '../core/civitaiTrpcClient.ts';
import { parseCreatorJourneyPayload } from '../profile/civitaiCreatorJourneyParser.ts';
import { parseUtcMs } from '../core/civitaiParseUtils.ts';
import { getErrorMessage } from '../../../../shared/errorUtils.ts';

const SNAPSHOT_HEARTBEAT_MS = 6 * 60 * 60 * 1000;
const BUZZ_COMPENSATION_SOURCES = ['compensation', 'tip'] as const;
type BuzzCompSource = (typeof BUZZ_COMPENSATION_SOURCES)[number];

/**
 * Collects per-model-version daily Buzz generation compensation AND generation tips
 * from ClickHouse via `buzz.getDailyBuzzCompensation`.
 * Backfills the previous 2 calendar months per source on first run and refreshes the
 * prior month during the first 5 UTC days of each month to catch late-settled payouts.
 */
export async function collectBuzzCompensation(
  trpc: CivitaiTrpcClient,
  nowMs: number,
  nowIso: string
): Promise<{ count: number; meta: Record<string, unknown> }> {
  const baseDate = new Date(nowMs);
  const isMonthRolloverWindow = baseDate.getUTCDate() <= 5;
  const countBySourceStmt = db.prepare(
    `SELECT COUNT(*) AS c FROM civitai_buzz_compensation_daily WHERE source = ?`
  );

  const upsertStmt = db.prepare(
    `INSERT INTO civitai_buzz_compensation_daily (
       comp_date, civitai_version_id, account_type, source,
       model_name, version_name, total_buzz, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(comp_date, civitai_version_id, account_type, source) DO UPDATE SET
       model_name = COALESCE(excluded.model_name, model_name),
       version_name = COALESCE(excluded.version_name, version_name),
       total_buzz = excluded.total_buzz,
       updated_at = excluded.updated_at`
  );

  let upserted = 0;
  let tipsSucceeded = false;

  for (const source of BUZZ_COMPENSATION_SOURCES) {
    const existingForSource = Number(
      (countBySourceStmt.get(source) as { c: number } | undefined)?.c || 0
    );
    const monthsToQuery =
      existingForSource === 0 ? [0, 1, 2] : isMonthRolloverWindow ? [0, 1] : [0];

    try {
      for (const offset of monthsToQuery) {
        const targetDate = new Date(
          Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth() - offset, 15)
        );
        const res = await trpc.query<{
          resources?: Array<{
            id: number;
            name?: string;
            modelName?: string;
            data?: Array<{ createdAt: string; total: number }>;
            cashData?: Array<{ createdAt: string; total: number }>;
          }>;
        }>('buzz.getDailyBuzzCompensation', {
          date: targetDate.toISOString(),
          source,
        });

        const resources = Array.isArray(res?.resources) ? res.resources : [];
        const tx = db.transaction(() => {
          for (const r of resources) {
            const versionId = String(r.id || '').trim();
            if (!versionId) continue;
            for (const pt of Array.isArray(r.data) ? r.data : []) {
              const day = String(pt.createdAt || '').slice(0, 10);
              if (!day) continue;
              upsertStmt.run(
                day,
                versionId,
                'yellow',
                source,
                r.modelName || null,
                r.name || null,
                Math.max(0, Math.round(Number(pt.total || 0))),
                nowIso
              );
              upserted += 1;
            }
            for (const pt of Array.isArray(r.cashData) ? r.cashData : []) {
              const day = String(pt.createdAt || '').slice(0, 10);
              if (!day) continue;
              upsertStmt.run(
                day,
                versionId,
                'cash_cents',
                source,
                r.modelName || null,
                r.name || null,
                Math.max(0, Math.round(Number(pt.total || 0))),
                nowIso
              );
              upserted += 1;
            }
          }
        });
        tx();
      }
      if (source === 'tip') {
        tipsSucceeded = true;
      }
    } catch (err: unknown) {
      // Compensation is primary; surface its errors, while keeping generation tips non-fatal
      if (source === 'compensation') {
        throw err;
      }
      logger.warn(
        'CivitaiTelemetry',
        `Generation tips sync skipped: ${getErrorMessage(err, 'request failed')}`
      );
    }
  }

  const collectedSources: BuzzCompSource[] = tipsSucceeded
    ? ['compensation', 'tip']
    : ['compensation'];
  return {
    count: upserted,
    meta: { sources: collectedSources, tipsBackfilled: tipsSucceeded },
  };
}

export interface ParsedEarnPotential {
  users30d: number;
  jobs30d: number;
  avgJobCost: number;
  creatorComp30d: number;
  tips30d: number;
  total30d: number;
}

/**
 * Defensively parses `buzz.getEarnPotential` payloads, handling ClickHouse row arrays
 * (`[{ users, jobs, ... }]`), nested `{ data / summary / result }` wrappers, and camelCase/snake_case keys.
 */
export function extractEarnPotentialMetrics(raw: unknown): ParsedEarnPotential {
  const pickObj = (input: unknown): Record<string, any> => {
    if (!input || typeof input !== 'object') return {};
    if (Array.isArray(input)) {
      return input.length > 0 && input[0] && typeof input[0] === 'object' ? input[0] : {};
    }
    const rec = input as Record<string, any>;
    for (const key of ['data', 'summary', 'result', 'earnPotential', 'metrics']) {
      if (rec[key] && typeof rec[key] === 'object') {
        const inner = pickObj(rec[key]);
        if (Object.keys(inner).length > 0) return inner;
      }
    }
    return rec;
  };

  const num = (...vals: unknown[]): number => {
    for (const v of vals) {
      if (v === null || v === undefined || v === '') continue;
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
    return 0;
  };

  const obj = pickObj(raw);
  const users30d = Math.max(
    0,
    Math.round(num(obj.users, obj.uniqueUsers, obj.unique_users, obj.userCount, obj.user_count))
  );
  const jobs30d = Math.max(
    0,
    Math.round(
      num(obj.jobs, obj.totalJobs, obj.total_jobs, obj.jobCount, obj.job_count, obj.generations)
    )
  );
  const avgJobCost = Math.max(
    0,
    num(obj.avg_job_cost, obj.avgJobCost, obj.average_job_cost, obj.averageJobCost)
  );
  const creatorComp30d = Math.max(
    0,
    num(obj.creator_comp, obj.creatorComp, obj.total_comp, obj.totalComp, obj.compensation)
  );
  const tips30d = Math.max(0, num(obj.tip, obj.tips, obj.tipped, obj.tipsTotal, obj.tips_total));
  const totalRaw = num(obj.total, obj.totalPotential, obj.total_potential);
  const total30d = totalRaw > 0 ? totalRaw : creatorComp30d + tips30d;

  return { users30d, jobs30d, avgJobCost, creatorComp30d, tips30d, total30d };
}

/**
 * Collects rolling 30-day unique generating users, job volume, and average job cost via tRPC.
 */
export async function collectEarnPotential(
  trpc: CivitaiTrpcClient,
  nowMs: number,
  nowIso: string
): Promise<number> {
  const res = await trpc.query<unknown>('buzz.getEarnPotential', {});
  if (!res || typeof res !== 'object') return 0;

  const { users30d, jobs30d, avgJobCost, creatorComp30d, tips30d, total30d } =
    extractEarnPotentialMetrics(res);

  const latest = db
    .prepare(
      `SELECT captured_at, users_30d, jobs_30d, total_30d
       FROM civitai_earn_potential_snapshots
       ORDER BY captured_at DESC, id DESC
       LIMIT 1`
    )
    .get() as
    | { captured_at: string; users_30d: number; jobs_30d: number; total_30d: number }
    | undefined;

  const changed =
    !latest ||
    Number(latest.users_30d) !== users30d ||
    Number(latest.jobs_30d) !== jobs30d ||
    Math.round(Number(latest.total_30d)) !== Math.round(total30d);
  const lastMs = latest ? parseUtcMs(latest.captured_at) : 0;
  const heartbeatDue = !latest || (lastMs > 0 && nowMs - lastMs >= SNAPSHOT_HEARTBEAT_MS);

  if (!changed && !heartbeatDue) return 0;

  db.prepare(
    `INSERT INTO civitai_earn_potential_snapshots (
       captured_at, users_30d, jobs_30d, avg_job_cost,
       creator_comp_30d, tips_30d, total_30d, raw_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    nowIso,
    users30d,
    jobs30d,
    avgJobCost,
    creatorComp30d,
    tips30d,
    total30d,
    JSON.stringify(res)
  );
  return 1;
}

/**
 * Collects daily gained/spent Buzz buckets from `buzz.getTransactionsReport`.
 */
export async function collectBuzzTransactionsReport(
  trpc: CivitaiTrpcClient,
  nowIso: string
): Promise<number> {
  const rows = await trpc.query<
    Array<{
      date?: string;
      accounts?: Array<{ accountType?: string; gained?: number; spent?: number }>;
    }>
  >('buzz.getTransactionsReport', {
    accountType: 'yellow',
    window: 'day',
  });

  if (!Array.isArray(rows) || rows.length === 0) return 0;

  const upsertStmt = db.prepare(
    `INSERT INTO civitai_buzz_report_buckets (
       bucket_date, window_type, account_type, gained_buzz, spent_buzz, updated_at
     ) VALUES (?, 'day', ?, ?, ?, ?)
     ON CONFLICT(bucket_date, window_type, account_type) DO UPDATE SET
       gained_buzz = excluded.gained_buzz,
       spent_buzz = excluded.spent_buzz,
       updated_at = excluded.updated_at`
  );

  let upserted = 0;
  const tx = db.transaction(() => {
    for (const bucket of rows) {
      const bucketDate = String(bucket?.date || '').slice(0, 10);
      if (!bucketDate) continue;
      for (const acct of Array.isArray(bucket?.accounts) ? bucket.accounts : []) {
        const acctType = String(acct?.accountType || 'yellow').toLowerCase();
        upsertStmt.run(
          bucketDate,
          acctType,
          Math.max(0, Math.round(Number(acct?.gained || 0))),
          Math.max(0, Math.round(Number(acct?.spent || 0))),
          nowIso
        );
        upserted += 1;
      }
    }
  });
  tx();
  return upserted;
}

/**
 * Collects Creator Score, category breakdown, tiers, unlocks, and milestones from `creatorJourney.getMine`.
 */
export async function collectCreatorScore(
  trpc: CivitaiTrpcClient,
  nowMs: number,
  nowIso: string
): Promise<{ count: number; meta?: Record<string, unknown> | null }> {
  const res = await trpc.query<Record<string, any>>('creatorJourney.getMine', {});
  if (!res || typeof res !== 'object') return { count: 0 };

  const scoresObj =
    (res.scores && typeof res.scores === 'object' ? res.scores : null) ??
    (res.score && typeof res.score === 'object' ? res.score : null);

  const parsedJourney = parseCreatorJourneyPayload(res, nowIso);
  const safeTotalScore = parsedJourney.totalScore;
  const achievedCount = parsedJourney.earnedCount;
  const journeyMeta = { journey: parsedJourney };

  const latest = db
    .prepare(
      `SELECT captured_at, total_score, achieved_count
       FROM civitai_creator_score_snapshots
       ORDER BY captured_at DESC, id DESC
       LIMIT 1`
    )
    .get() as { captured_at: string; total_score: number; achieved_count: number } | undefined;

  const changed =
    !latest ||
    Number(latest.total_score) !== safeTotalScore ||
    Number(latest.achieved_count) !== achievedCount;
  const lastMs = latest ? parseUtcMs(latest.captured_at) : 0;
  const heartbeatDue = !latest || (lastMs > 0 && nowMs - lastMs >= SNAPSHOT_HEARTBEAT_MS * 2);

  if (!changed && !heartbeatDue) {
    return { count: 0, meta: journeyMeta };
  }

  db.prepare(
    `INSERT INTO civitai_creator_score_snapshots (
       captured_at, total_score, achieved_count, scores_json
     ) VALUES (?, ?, ?, ?)`
  ).run(nowIso, safeTotalScore, achievedCount, scoresObj ? JSON.stringify(scoresObj) : null);
  return { count: 1, meta: journeyMeta };
}
