import { db } from '../../../db.ts';
import { parseUtcMs } from '../core/civitaiParseUtils.ts';
import type {
  CivitaiTelemetrySourceHealth,
  CivitaiTelemetrySourceKey,
} from '../../../../shared/civitaiPerformanceTypes.ts';

export const ANALYTICS_ROLLUP_COOLDOWN_MS = 15 * 60 * 1000;
export const BUZZ_COMP_COOLDOWN_MS = ANALYTICS_ROLLUP_COOLDOWN_MS;
export const STANDARD_COOLDOWN_MS = ANALYTICS_ROLLUP_COOLDOWN_MS;
export const ERROR_RETRY_COOLDOWN_MS = 15 * 60 * 1000;
export const RATE_LIMIT_RETRY_COOLDOWN_MS = 30 * 60 * 1000;
export const GATED_BACKOFF_COOLDOWN_MS = 24 * 60 * 60 * 1000;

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

/** Returns true if a telemetry source is due to run (or needs a one-time upgrade backfill). */
export function isTelemetrySourceDue(
  sourceKey: CivitaiTelemetrySourceKey,
  nowMs: number,
  force: boolean
): boolean {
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
  // One-time upgrade backfill: collect generation tips alongside compensation on existing installs
  if (
    sourceKey === 'buzz_compensation' &&
    row.status === 'active' &&
    (!row.meta_json || !row.meta_json.includes('"tipsBackfilled":true'))
  ) {
    return true;
  }
  const dueMs = parseUtcMs(row.next_due_at);
  return dueMs <= 0 || nowMs >= dueMs;
}

/** Persists per-source health, cooldown schedule, and last-run metadata in SQLite. */
export function saveTelemetryCollectorState(params: {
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
