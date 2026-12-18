import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { logger } from '../../logger.ts';
import { CivitaiTrpcClient } from './civitaiTrpcClient.ts';
import { collectCivitaiCreatorEngagement } from './civitaiTelemetryEngagementCollector.ts';
import { parseCreatorJourneyPayload } from './civitaiCreatorJourneyParser.ts';
import type {
  CivitaiTelemetrySourceHealth,
  CivitaiTelemetrySourceKey,
} from '../../../shared/civitaiPerformanceTypes.ts';
import { getErrorMessage, getErrorStatus } from '../../../shared/errorUtils.ts';

const BUZZ_COMP_COOLDOWN_MS = 3 * 60 * 60 * 1000;
const STANDARD_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const ERROR_RETRY_COOLDOWN_MS = 60 * 60 * 1000;
const GATED_BACKOFF_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export interface CivitaiTelemetryCollectorDeps {
  apiKey?: string;
  fetchFn?: typeof fetch;
  nowIso?: string;
}

export interface CivitaiTelemetrySweepResult {
  ranSources: CivitaiTelemetrySourceKey[];
  insertedTotal: number;
  skippedNotDue: number;
  errors: string[];
}

function parseUtcMs(raw: string | null | undefined): number {
  if (!raw || !String(raw).trim()) return 0;
  const s = String(raw).trim();
  const normalized = s.includes('T') ? (s.endsWith('Z') ? s : `${s}Z`) : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

function isSourceDue(sourceKey: CivitaiTelemetrySourceKey, nowMs: number, force: boolean): boolean {
  if (force) return true;
  const row = db
    .prepare(
      `SELECT status, next_due_at, meta_json FROM civitai_telemetry_collector_state WHERE source_key = ?`
    )
    .get(sourceKey) as
    | { status: string | null; next_due_at: string | null; meta_json: string | null }
    | undefined;
  if (!row?.next_due_at) return true;
  // One-time upgrade backfill: if creator_score succeeded previously without full journey metadata, refresh once
  if (
    sourceKey === 'creator_score' &&
    row.status === 'active' &&
    (!row.meta_json || !row.meta_json.includes('"journey"'))
  ) {
    return true;
  }
  const dueMs = parseUtcMs(row.next_due_at);
  return dueMs <= 0 || nowMs >= dueMs;
}

function saveCollectorState(params: {
  sourceKey: CivitaiTelemetrySourceKey;
  status: CivitaiTelemetrySourceHealth;
  nowIso: string;
  succeeded: boolean;
  nextDueMs: number;
  itemsLastRun: number;
  lastError: string | null;
  meta?: Record<string, unknown> | null;
}): void {
  const nextDueIso = new Date(params.nextDueMs).toISOString();
  const metaJson = params.meta ? JSON.stringify(params.meta) : null;
  db.prepare(
    `INSERT INTO civitai_telemetry_collector_state (
       source_key, status, last_attempt_at, last_success_at,
       next_due_at, items_last_run, last_error, meta_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_key) DO UPDATE SET
       status = excluded.status,
       last_attempt_at = excluded.last_attempt_at,
       last_success_at = CASE WHEN ? = 1 THEN excluded.last_success_at ELSE last_success_at END,
       next_due_at = excluded.next_due_at,
       items_last_run = excluded.items_last_run,
       last_error = excluded.last_error,
       meta_json = COALESCE(excluded.meta_json, meta_json)`
  ).run(
    params.sourceKey,
    params.status,
    params.nowIso,
    params.succeeded ? params.nowIso : null,
    nextDueIso,
    params.itemsLastRun,
    params.lastError,
    metaJson,
    params.succeeded ? 1 : 0
  );
}

/**
 * Collects per-model-version daily Buzz compensation from ClickHouse via tRPC.
 * Automatically backfills the previous 2 calendar months on the first run.
 */
async function collectBuzzCompensation(
  trpc: CivitaiTrpcClient,
  nowMs: number,
  nowIso: string
): Promise<number> {
  const existingCount = Number(
    (
      db.prepare(`SELECT COUNT(*) AS c FROM civitai_buzz_compensation_daily`).get() as {
        c: number;
      }
    )?.c || 0
  );

  // Query current month always; backfill prior 2 months on first collection
  const baseDate = new Date(nowMs);
  const monthsToQuery = existingCount === 0 ? [0, 1, 2] : [0];

  const upsertStmt = db.prepare(
    `INSERT INTO civitai_buzz_compensation_daily (
       comp_date, civitai_version_id, account_type, source,
       model_name, version_name, total_buzz, updated_at
     ) VALUES (?, ?, ?, 'compensation', ?, ?, ?, ?)
     ON CONFLICT(comp_date, civitai_version_id, account_type, source) DO UPDATE SET
       model_name = COALESCE(excluded.model_name, model_name),
       version_name = COALESCE(excluded.version_name, version_name),
       total_buzz = excluded.total_buzz,
       updated_at = excluded.updated_at`
  );

  let upserted = 0;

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
      source: 'compensation',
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

  return upserted;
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
async function collectEarnPotential(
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
  const heartbeatDue = !latest || (lastMs > 0 && nowMs - lastMs >= STANDARD_COOLDOWN_MS);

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
async function collectBuzzTransactionsReport(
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
async function collectCreatorScore(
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
  const heartbeatDue = !latest || (lastMs > 0 && nowMs - lastMs >= STANDARD_COOLDOWN_MS * 2);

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

let isTelemetrySweepRunning = false;

/**
 * Runs due background Civitai Creator Dashboard & engagement telemetry collectors.
 * Each source manages its own cooldown and catches errors independently so no single
 * endpoint failure or 404 rollout gate interrupts the main activity poller.
 */
export async function syncCivitaiTelemetryIfDue(options?: {
  force?: boolean;
  deps?: CivitaiTelemetryCollectorDeps;
}): Promise<CivitaiTelemetrySweepResult> {
  const apiKey = (options?.deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    return { ranSources: [], insertedTotal: 0, skippedNotDue: 0, errors: [] };
  }
  if (isTelemetrySweepRunning) {
    return { ranSources: [], insertedTotal: 0, skippedNotDue: 0, errors: [] };
  }

  isTelemetrySweepRunning = true;
  const force = Boolean(options?.force);
  const nowIso = options?.deps?.nowIso ?? new Date().toISOString();
  const nowMs = parseUtcMs(nowIso) || Date.now();
  const trpc = new CivitaiTrpcClient(apiKey, {
    fetchFn: options?.deps?.fetchFn,
    timeoutMs: 12_000,
  });

  const result: CivitaiTelemetrySweepResult = {
    ranSources: [],
    insertedTotal: 0,
    skippedNotDue: 0,
    errors: [],
  };

  const runTrpcSource = async (
    sourceKey: CivitaiTelemetrySourceKey,
    cooldownMs: number,
    runner: () => Promise<number | { count: number; meta?: Record<string, unknown> | null }>
  ): Promise<void> => {
    if (!isSourceDue(sourceKey, nowMs, force)) {
      result.skippedNotDue += 1;
      return;
    }
    result.ranSources.push(sourceKey);
    try {
      const outcome = await runner();
      const count = typeof outcome === 'number' ? outcome : outcome.count;
      const meta = typeof outcome === 'number' ? undefined : outcome.meta;
      result.insertedTotal += count;
      saveCollectorState({
        sourceKey,
        status: 'active',
        nowIso,
        succeeded: true,
        nextDueMs: nowMs + cooldownMs,
        itemsLastRun: count,
        lastError: null,
        meta,
      });
    } catch (err: unknown) {
      const msg = getErrorMessage(err, `Failed to collect ${sourceKey}`);
      const isGated = getErrorStatus(err) === 404 || getErrorStatus(err) === 403;
      result.errors.push(`${sourceKey}: ${msg}`);
      saveCollectorState({
        sourceKey,
        status: isGated ? 'gated' : 'error',
        nowIso,
        succeeded: false,
        nextDueMs: nowMs + (isGated ? GATED_BACKOFF_COOLDOWN_MS : ERROR_RETRY_COOLDOWN_MS),
        itemsLastRun: 0,
        lastError: msg.slice(0, 300),
      });
    }
  };

  try {
    await runTrpcSource('buzz_compensation', BUZZ_COMP_COOLDOWN_MS, () =>
      collectBuzzCompensation(trpc, nowMs, nowIso)
    );
    await runTrpcSource('earn_potential', STANDARD_COOLDOWN_MS, () =>
      collectEarnPotential(trpc, nowMs, nowIso)
    );
    await runTrpcSource('buzz_report', STANDARD_COOLDOWN_MS, () =>
      collectBuzzTransactionsReport(trpc, nowIso)
    );
    await runTrpcSource('creator_score', STANDARD_COOLDOWN_MS, () =>
      collectCreatorScore(trpc, nowMs, nowIso)
    );

    if (isSourceDue('creator_engagement', nowMs, force)) {
      result.ranSources.push('creator_engagement');
      const engRes = await collectCivitaiCreatorEngagement({
        apiKey,
        fetchFn: options?.deps?.fetchFn,
        nowIso,
      });
      result.insertedTotal += engRes.insertedCount;
      const nextDueMs =
        engRes.status === 'active'
          ? nowMs + STANDARD_COOLDOWN_MS
          : engRes.status === 'gated'
            ? nowMs + GATED_BACKOFF_COOLDOWN_MS
            : nowMs + ERROR_RETRY_COOLDOWN_MS;
      saveCollectorState({
        sourceKey: 'creator_engagement',
        status: engRes.status,
        nowIso,
        succeeded: engRes.status === 'active',
        nextDueMs,
        itemsLastRun: engRes.insertedCount,
        lastError: engRes.status === 'active' ? null : engRes.note,
        meta: { hasViews: engRes.hasViews, scannedItems: engRes.scannedItems },
      });
      if (engRes.status === 'error' && engRes.note) {
        result.errors.push(`creator_engagement: ${engRes.note}`);
      }
    } else {
      result.skippedNotDue += 1;
    }

    if (result.ranSources.length > 0) {
      logger.info(
        'CivitaiTelemetry',
        `Collected [${result.ranSources.join(', ')}] | rows=${result.insertedTotal}` +
          (result.errors.length > 0 ? ` | warnings=${result.errors.length}` : '')
      );
    }
  } finally {
    isTelemetrySweepRunning = false;
  }

  return result;
}
