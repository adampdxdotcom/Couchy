import { appConfig } from '../../../config.ts';
import { logger } from '../../../logger.ts';
import { CivitaiTrpcClient } from '../core/civitaiTrpcClient.ts';
import { collectCivitaiCreatorEngagement } from './civitaiTelemetryEngagementCollector.ts';
import { parseUtcMs } from '../core/civitaiParseUtils.ts';
import {
  BUZZ_COMP_COOLDOWN_MS,
  ERROR_RETRY_COOLDOWN_MS,
  GATED_BACKOFF_COOLDOWN_MS,
  isTelemetrySourceDue,
  RATE_LIMIT_RETRY_COOLDOWN_MS,
  saveTelemetryCollectorState,
  STANDARD_COOLDOWN_MS,
  type CivitaiTelemetryCollectorDeps,
  type CivitaiTelemetrySweepResult,
} from './civitaiTelemetryStateStore.ts';
import {
  collectBuzzCompensation,
  collectBuzzTransactionsReport,
  collectCreatorScore,
  collectEarnPotential,
  extractEarnPotentialMetrics,
  type ParsedEarnPotential,
} from './civitaiTelemetryBuzzCollectors.ts';
import type { CivitaiTelemetrySourceKey } from '../../../../shared/civitaiPerformanceTypes.ts';
import { getErrorMessage, getErrorStatus } from '../../../../shared/errorUtils.ts';

export {
  extractEarnPotentialMetrics,
  type CivitaiTelemetryCollectorDeps,
  type CivitaiTelemetrySweepResult,
  type ParsedEarnPotential,
};

let isTelemetrySweepRunning = false;
let inFlightBuzzCompSync: Promise<number> | null = null;

/**
 * Targeted fast-path collector for `buzz_compensation` (compensation + generation tips).
 * Used by manual Model Stats / Buzz refreshes and first-load tips backfill without
 * running the full multi-source telemetry sweep.
 */
export async function syncCivitaiBuzzCompensationIfDue(options?: {
  force?: boolean;
  deps?: CivitaiTelemetryCollectorDeps;
}): Promise<number> {
  const apiKey = (options?.deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) return 0;

  const force = Boolean(options?.force);
  const nowIso = options?.deps?.nowIso ?? new Date().toISOString();
  const nowMs = parseUtcMs(nowIso) || Date.now();
  if (!isTelemetrySourceDue('buzz_compensation', nowMs, force)) return 0;

  if (inFlightBuzzCompSync && !options?.deps) {
    return inFlightBuzzCompSync;
  }

  const run = async (): Promise<number> => {
    const trpc = new CivitaiTrpcClient(apiKey, {
      fetchFn: options?.deps?.fetchFn,
      timeoutMs: 12_000,
    });
    try {
      const outcome = await collectBuzzCompensation(trpc, nowMs, nowIso);
      saveTelemetryCollectorState({
        sourceKey: 'buzz_compensation',
        status: 'active',
        nowIso,
        succeeded: true,
        nextDueMs: nowMs + BUZZ_COMP_COOLDOWN_MS,
        itemsLastRun: outcome.count,
        lastError: null,
        meta: outcome.meta,
      });
      return outcome.count;
    } catch (err: unknown) {
      const msg = getErrorMessage(err, 'Failed to collect buzz_compensation');
      const status = getErrorStatus(err);
      const isGated = status === 404 || status === 403;
      const isRateLimited = status === 429 || /rate limit|too many requests/i.test(msg);
      saveTelemetryCollectorState({
        sourceKey: 'buzz_compensation',
        status: isGated ? 'gated' : 'error',
        nowIso,
        succeeded: false,
        nextDueMs:
          nowMs +
          (isGated
            ? GATED_BACKOFF_COOLDOWN_MS
            : isRateLimited
              ? RATE_LIMIT_RETRY_COOLDOWN_MS
              : ERROR_RETRY_COOLDOWN_MS),
        itemsLastRun: 0,
        lastError: msg.slice(0, 300),
      });
      return 0;
    }
  };

  if (options?.deps) {
    return run();
  }
  inFlightBuzzCompSync = run().finally(() => {
    inFlightBuzzCompSync = null;
  });
  return inFlightBuzzCompSync;
}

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
    if (!isTelemetrySourceDue(sourceKey, nowMs, force)) {
      result.skippedNotDue += 1;
      return;
    }
    result.ranSources.push(sourceKey);
    try {
      const outcome = await runner();
      const count = typeof outcome === 'number' ? outcome : outcome.count;
      const meta = typeof outcome === 'number' ? undefined : outcome.meta;
      result.insertedTotal += count;
      saveTelemetryCollectorState({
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
      const status = getErrorStatus(err);
      const isGated = status === 404 || status === 403;
      const isRateLimited = status === 429 || /rate limit|too many requests/i.test(msg);
      result.errors.push(`${sourceKey}: ${msg}`);
      saveTelemetryCollectorState({
        sourceKey,
        status: isGated ? 'gated' : 'error',
        nowIso,
        succeeded: false,
        nextDueMs:
          nowMs +
          (isGated
            ? GATED_BACKOFF_COOLDOWN_MS
            : isRateLimited
              ? RATE_LIMIT_RETRY_COOLDOWN_MS
              : ERROR_RETRY_COOLDOWN_MS),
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

    if (isTelemetrySourceDue('creator_engagement', nowMs, force)) {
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
      saveTelemetryCollectorState({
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
