import crypto from 'crypto';
import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import { logger } from '../../../logger.ts';
import { CivitaiTrpcClient, CivitaiTrpcError } from '../core/civitaiTrpcClient.ts';
import {
  buildCivitaiEntityUrl,
  categorizeBuzzTransaction,
  resolveTxType,
} from './civitaiBuzzCategorizer.ts';
import type {
  CivitaiBuzzAccountBalance,
  CivitaiBuzzPoolForecast,
  CivitaiBuzzSyncMeta,
  CivitaiBuzzSyncResponse,
} from '../../../../shared/civitaiBuzzTypes.ts';
import { getErrorMessage, getErrorStatus } from '../../../../shared/errorUtils.ts';

const SYNC_STALE_MS = 60 * 1000;
const POOL_FORECAST_COOLDOWN_MS = 15 * 60 * 1000;
const RATE_LIMIT_BACKOFF_MS = 15 * 60 * 1000;
const INITIAL_BACKFILL_DAYS = 90;
const DEFAULT_MAX_PAGES = 12;
const LIVE_PULSE_MAX_PAGES = 2;
const PAGE_SIZE = 200;
const PAGE_PACING_MS = 150;

export interface CivitaiBuzzSyncDeps {
  apiKey?: string;
  fetchFn?: typeof fetch;
  nowIso?: string;
  maxPages?: number;
  pagePacingMs?: number;
}

interface RawBuzzTransaction {
  date?: string | Date;
  type?: number | string;
  amount?: number | string;
  fromAccountId?: number;
  toAccountId?: number;
  fromAccountType?: string;
  toAccountType?: string;
  description?: string | null;
  details?: Record<string, unknown> | null;
  externalTransactionId?: string | null;
  fromUser?: { username?: string | null } | null;
  toUser?: { username?: string | null } | null;
}

function normalizeBalances(raw: unknown): CivitaiBuzzAccountBalance[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as any).accounts)
      ? (raw as any).accounts
      : [];
  const out: CivitaiBuzzAccountBalance[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const accountType = String((item as any).type ?? (item as any).accountType ?? '')
      .trim()
      .toLowerCase();
    const balance = Number((item as any).balance ?? NaN);
    if (!accountType || !Number.isFinite(balance)) continue;
    const lifetimeRaw = (item as any).lifetimeBalance;
    const lifetimeBalance =
      lifetimeRaw !== null && lifetimeRaw !== undefined && Number.isFinite(Number(lifetimeRaw))
        ? Math.round(Number(lifetimeRaw))
        : null;
    out.push({
      accountType,
      balance: Math.round(balance),
      lifetimeBalance,
    });
  }
  return out;
}

function normalizePoolForecast(raw: unknown): CivitaiBuzzPoolForecast | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const poolSize = Number(r.poolSize ?? NaN);
  const poolValue = Number(r.poolValue ?? NaN);
  const earned = Number(r.earned ?? 0);
  if (!Number.isFinite(poolSize) || !Number.isFinite(poolValue)) return null;
  const safeEarned = Number.isFinite(earned) ? Math.max(0, Math.round(earned)) : 0;
  const estimatedPayoutUsd =
    poolSize > 0 && poolValue > 0 && safeEarned > 0
      ? Number(((safeEarned / poolSize) * poolValue).toFixed(2))
      : null;
  return {
    poolSize: Math.max(0, Math.round(poolSize)),
    poolValue: Math.max(0, Number(poolValue.toFixed(2))),
    earned: safeEarned,
    estimatedPayoutUsd,
  };
}

function parseIsoDate(raw: unknown): string | null {
  if (!raw) return null;
  const d = raw instanceof Date ? raw : new Date(String(raw));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function buildTxKey(parts: {
  txDate: string;
  txTypeCode: number;
  amount: number;
  accountType: string;
  fromAccountId: number;
  toAccountId: number;
  externalTxId: string | null;
  description: string | null;
  entityType: string | null;
  entityId: number | null;
}): string {
  const seed = [
    parts.txDate,
    parts.txTypeCode,
    parts.amount,
    parts.accountType,
    parts.fromAccountId,
    parts.toAccountId,
    parts.externalTxId || '',
    parts.entityType || '',
    parts.entityId ?? '',
    (parts.description || '').slice(0, 120),
  ].join('|');
  return crypto.createHash('sha1').update(seed).digest('hex');
}

/** Reads the current Buzz ledger cache & sync status from SQLite. */
export function readBuzzSyncMeta(): CivitaiBuzzSyncMeta {
  const state = db
    .prepare(
      `SELECT last_synced_at, backfill_start_date, newest_tx_date, oldest_tx_date, last_error
       FROM civitai_buzz_account_state
       WHERE singleton_id = 1`
    )
    .get() as
    | {
        last_synced_at: string | null;
        backfill_start_date: string | null;
        newest_tx_date: string | null;
        oldest_tx_date: string | null;
        last_error: string | null;
      }
    | undefined;

  const agg = db
    .prepare(
      `SELECT COUNT(*) AS cnt, MIN(tx_date) AS min_date, MAX(tx_date) AS max_date
       FROM civitai_buzz_transactions`
    )
    .get() as { cnt: number; min_date: string | null; max_date: string | null } | undefined;

  const oldest = agg?.min_date ?? state?.oldest_tx_date ?? null;
  const newest = agg?.max_date ?? state?.newest_tx_date ?? null;

  return {
    lastSyncedAt: state?.last_synced_at ?? null,
    backfillStartDate: state?.backfill_start_date ?? null,
    newestTxDate: newest,
    oldestTxDate: oldest,
    totalCachedRows: Number(agg?.cnt ?? 0),
    lastError: state?.last_error ?? null,
    hasMoreHistory: Boolean(state?.backfill_start_date),
  };
}

export function isBuzzSyncStale(nowMs = Date.now()): boolean {
  const meta = readBuzzSyncMeta();
  if (!meta.lastSyncedAt) return true;
  const lastMs = Date.parse(meta.lastSyncedAt);
  return !Number.isFinite(lastMs) || nowMs - lastMs >= SYNC_STALE_MS;
}

let inFlightBuzzSync: Promise<CivitaiBuzzSyncResponse> | null = null;
let lastPoolForecastFetchedAt = 0;
let buzzRateLimitUntilMs = 0;

/** Resets in-memory Buzz live-pulse throttling state (used on scheduler stop and in tests). */
export function clearBuzzSyncLiveState(): void {
  lastPoolForecastFetchedAt = 0;
  buzzRateLimitUntilMs = 0;
}

/**
 * Syncs live Buzz balances, Creator Program pool forecast, and paginated ledger
 * transactions from Civitai tRPC into SQLite.
 *
 * By default runs incrementally since the newest cached row (with a 15-minute
 * overlap window to catch delayed ClickHouse rows), or backfills `backfillDays`
 * on first run / explicit deeper-history request.
 */
export async function syncCivitaiBuzzLedger(options?: {
  backfillDays?: number;
  forceFullRange?: boolean;
  includePoolForecast?: boolean;
  maxPages?: number;
  deps?: CivitaiBuzzSyncDeps;
}): Promise<CivitaiBuzzSyncResponse> {
  if (inFlightBuzzSync && !options?.deps) {
    return inFlightBuzzSync;
  }

  const run = async (): Promise<CivitaiBuzzSyncResponse> => {
    const apiKey = (options?.deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
    const nowIso = options?.deps?.nowIso ?? new Date().toISOString();
    const nowMs = Date.parse(nowIso) || Date.now();

    if (!apiKey) {
      return {
        syncedAt: nowIso,
        insertedRows: 0,
        fetchedPages: 0,
        hitPageCap: false,
        rateLimited: false,
        warning: 'CIVITAI_API_KEY is not configured.',
        sync: readBuzzSyncMeta(),
      };
    }

    const trpc = new CivitaiTrpcClient(apiKey, {
      fetchFn: options?.deps?.fetchFn,
      timeoutMs: 18_000,
    });

    const warnings: string[] = [];
    let balances: CivitaiBuzzAccountBalance[] | null = null;
    let poolForecast: CivitaiBuzzPoolForecast | null = null;

    const shouldFetchPoolForecast = options?.includePoolForecast !== false;

    // 1. Live balances + optional pool forecast (pool forecast is throttled to 15m during 1m live pulse)
    const [acctRes, poolRes] = await Promise.allSettled([
      trpc.query<unknown>('buzz.getBuzzAccount', {}),
      shouldFetchPoolForecast
        ? trpc.query<unknown>('buzz.getPoolForecast', {})
        : Promise.resolve(null),
    ]);

    if (acctRes.status === 'fulfilled') {
      balances = normalizeBalances(acctRes.value);
    } else {
      warnings.push(`Balances unavailable: ${acctRes.reason?.message || 'request failed'}`);
    }

    if (shouldFetchPoolForecast && poolRes.status === 'fulfilled' && poolRes.value) {
      poolForecast = normalizePoolForecast(poolRes.value);
      if (!options?.deps) {
        lastPoolForecastFetchedAt = nowMs;
      }
    }

    // 2. Determine date range for `buzz.getUserTransactions`
    const prevMeta = readBuzzSyncMeta();
    const requestedDays = Math.max(
      7,
      Math.min(365, Math.round(options?.backfillDays ?? INITIAL_BACKFILL_DAYS))
    );
    const defaultStartMs = nowMs - requestedDays * 24 * 60 * 60 * 1000;

    let startMs = defaultStartMs;
    if (!options?.forceFullRange && prevMeta.newestTxDate && prevMeta.totalCachedRows > 0) {
      const newestMs = Date.parse(prevMeta.newestTxDate);
      if (Number.isFinite(newestMs)) {
        // Overlap by 15 minutes so burst transactions landing on the boundary are never missed
        startMs = Math.max(defaultStartMs, newestMs - 15 * 60 * 1000);
      }
    }
    const startIso = new Date(startMs).toISOString();
    const endIso = new Date(nowMs + 60_000).toISOString();

    const maxPages = Math.max(
      1,
      Math.min(30, options?.deps?.maxPages ?? options?.maxPages ?? DEFAULT_MAX_PAGES)
    );
    const pacingMs = options?.deps?.pagePacingMs ?? PAGE_PACING_MS;

    const upsertStmt = db.prepare(
      `INSERT INTO civitai_buzz_transactions (
         tx_key, tx_date, tx_day, tx_type_code, tx_type_name, category, direction,
         amount, account_type, entity_type, entity_id, entity_url,
         counterparty, description, external_tx_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tx_key) DO UPDATE SET
         category = excluded.category,
         entity_type = COALESCE(excluded.entity_type, entity_type),
         entity_id = COALESCE(excluded.entity_id, entity_id),
         entity_url = COALESCE(excluded.entity_url, entity_url),
         counterparty = COALESCE(excluded.counterparty, counterparty)`
    );

    let cursor: string | null = null;
    let fetchedPages = 0;
    let insertedRows = 0;
    let hitPageCap = false;
    let rateLimited = false;
    let txSyncError: string | null = null;

    for (let page = 0; page < maxPages; page++) {
      if (page > 0 && pacingMs > 0) {
        await new Promise((r) => setTimeout(r, pacingMs));
      }

      const input: Record<string, unknown> = {
        start: startIso,
        end: endIso,
        limit: PAGE_SIZE,
      };
      if (cursor) input.cursor = cursor;

      try {
        const res = await trpc.query<{
          cursor?: string | null;
          transactions?: RawBuzzTransaction[];
        }>('buzz.getUserTransactions', input, {
          values: { start: ['Date'], end: ['Date'] },
        });

        fetchedPages += 1;
        const rows = Array.isArray(res?.transactions) ? res.transactions : [];

        if (rows.length > 0) {
          const insertBatch = db.transaction(() => {
            for (const row of rows) {
              const txDate = parseIsoDate(row.date);
              const amount = Math.round(Number(row.amount ?? NaN));
              if (!txDate || !Number.isFinite(amount) || amount === 0) continue;

              const txDay = txDate.slice(0, 10);
              const { code: txTypeCode, name: txTypeName } = resolveTxType(row.type);
              const details =
                row.details && typeof row.details === 'object' ? row.details : undefined;
              const entityType =
                typeof details?.entityType === 'string' && details.entityType.trim()
                  ? details.entityType.trim()
                  : null;
              const rawEntityId = details?.entityId;
              const entityId =
                rawEntityId !== null &&
                rawEntityId !== undefined &&
                Number.isFinite(Number(rawEntityId))
                  ? Math.trunc(Number(rawEntityId))
                  : null;
              const entityUrl = buildCivitaiEntityUrl(details, entityType, entityId);
              const description =
                typeof row.description === 'string' && row.description.trim()
                  ? row.description.trim()
                  : null;
              const externalTxId =
                typeof row.externalTransactionId === 'string' && row.externalTransactionId.trim()
                  ? row.externalTransactionId.trim()
                  : null;

              const fromAccountId = Number(row.fromAccountId ?? 0) || 0;
              const toAccountId = Number(row.toAccountId ?? 0) || 0;
              const accountType = String(
                amount >= 0
                  ? row.toAccountType ?? row.fromAccountType ?? 'yellow'
                  : row.fromAccountType ?? row.toAccountType ?? 'yellow'
              )
                .trim()
                .toLowerCase();

              const counterparty =
                amount >= 0
                  ? row.fromUser?.username ||
                    (typeof details?.user === 'string' ? details.user : null)
                  : row.toUser?.username ||
                    (typeof details?.user === 'string' ? details.user : null);

              const { direction, category } = categorizeBuzzTransaction({
                amount,
                txTypeCode,
                entityType,
                description,
                externalTxId,
                fromAccountId,
              });

              const txKey = buildTxKey({
                txDate,
                txTypeCode,
                amount,
                accountType,
                fromAccountId,
                toAccountId,
                externalTxId,
                description,
                entityType,
                entityId,
              });

              const info = upsertStmt.run(
                txKey,
                txDate,
                txDay,
                txTypeCode,
                txTypeName,
                category,
                direction,
                amount,
                accountType,
                entityType,
                entityId,
                entityUrl,
                counterparty || null,
                description,
                externalTxId
              );
              if (info.changes > 0) insertedRows += 1;
            }
          });
          insertBatch();
        }

        const nextCursor = typeof res?.cursor === 'string' && res.cursor ? res.cursor : null;
        if (!nextCursor || rows.length === 0) {
          cursor = null;
          break;
        }
        cursor = nextCursor;
        if (page === maxPages - 1) {
          hitPageCap = true;
        }
      } catch (err: unknown) {
        const status = err instanceof CivitaiTrpcError ? getErrorStatus(err) : Number(getErrorStatus(err) ?? 0);
        const msg = getErrorMessage(err, 'Failed to fetch Buzz transactions.');
        const resolvedMsg =
          status === 429 || /rate limit|too many requests/i.test(msg)
            ? 'Civitai rate-limited transaction sync; showing cached Buzz history.'
            : msg;
        if (status === 429 || /rate limit|too many requests/i.test(msg)) {
          rateLimited = true;
        }
        txSyncError = resolvedMsg;
        warnings.push(resolvedMsg);
        break;
      }
    }

    // 3. Persist updated account state snapshot
    const nextBackfillStart =
      !prevMeta.backfillStartDate || startIso < prevMeta.backfillStartDate
        ? startIso
        : prevMeta.backfillStartDate;

    const refreshedMeta = readBuzzSyncMeta();

    db.prepare(
      `INSERT INTO civitai_buzz_account_state (
         singleton_id, balances_json, pool_forecast_json, last_synced_at,
         backfill_start_date, newest_tx_date, oldest_tx_date, last_error, updated_at
       ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(singleton_id) DO UPDATE SET
         balances_json = COALESCE(excluded.balances_json, balances_json),
         pool_forecast_json = COALESCE(excluded.pool_forecast_json, pool_forecast_json),
         last_synced_at = excluded.last_synced_at,
         backfill_start_date = CASE
           WHEN backfill_start_date IS NULL OR excluded.backfill_start_date < backfill_start_date
             THEN excluded.backfill_start_date
           ELSE backfill_start_date
         END,
         newest_tx_date = COALESCE(excluded.newest_tx_date, newest_tx_date),
         oldest_tx_date = COALESCE(excluded.oldest_tx_date, oldest_tx_date),
         last_error = excluded.last_error,
         updated_at = excluded.updated_at`
    ).run(
      balances ? JSON.stringify(balances) : null,
      poolForecast ? JSON.stringify(poolForecast) : null,
      nowIso,
      nextBackfillStart,
      refreshedMeta.newestTxDate,
      refreshedMeta.oldestTxDate,
      txSyncError,
      nowIso
    );

    if (fetchedPages > 0) {
      logger.info(
        'CivitaiBuzz',
        `Synced Buzz ledger: pages=${fetchedPages}, upserted=${insertedRows}` +
          (rateLimited ? ' (rate-limited)' : '')
      );
    }

    if (rateLimited && !options?.deps) {
      buzzRateLimitUntilMs = nowMs + RATE_LIMIT_BACKOFF_MS;
    } else if (!rateLimited && !options?.deps && fetchedPages > 0) {
      buzzRateLimitUntilMs = 0;
    }

    return {
      syncedAt: nowIso,
      insertedRows,
      fetchedPages,
      hitPageCap,
      rateLimited,
      warning: warnings.length > 0 ? warnings.join(' ') : null,
      sync: readBuzzSyncMeta(),
    };
  };

  if (options?.deps) {
    return run();
  }

  inFlightBuzzSync = run().finally(() => {
    inFlightBuzzSync = null;
  });
  return inFlightBuzzSync;
}

/**
 * Background 1-minute live pulse for Buzz balances and incremental transactions.
 * Fetches pool forecast on the 15-minute Analytics Rollup cadence and automatically
 * backs off for 15 minutes if Civitai returns HTTP 429.
 */
export async function syncCivitaiBuzzLivePulse(options?: {
  force?: boolean;
  deps?: CivitaiBuzzSyncDeps;
}): Promise<{
  ran: boolean;
  changed: boolean;
  insertedRows: number;
  rateLimited: boolean;
  skippedReason?: 'no_key' | 'rate_limited';
}> {
  const apiKey = (options?.deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    return { ran: false, changed: false, insertedRows: 0, rateLimited: false, skippedReason: 'no_key' };
  }

  const nowMs = options?.deps?.nowIso ? Date.parse(options.deps.nowIso) || Date.now() : Date.now();
  if (!options?.force && !options?.deps && buzzRateLimitUntilMs > nowMs) {
    return {
      ran: false,
      changed: false,
      insertedRows: 0,
      rateLimited: true,
      skippedReason: 'rate_limited',
    };
  }

  const meta = readBuzzSyncMeta();
  const isInitialSeed = !meta.lastSyncedAt && meta.totalCachedRows === 0;
  const includePoolForecast =
    Boolean(options?.force) ||
    isInitialSeed ||
    lastPoolForecastFetchedAt === 0 ||
    nowMs - lastPoolForecastFetchedAt >= POOL_FORECAST_COOLDOWN_MS;

  const res = await syncCivitaiBuzzLedger({
    includePoolForecast,
    maxPages: isInitialSeed ? DEFAULT_MAX_PAGES : LIVE_PULSE_MAX_PAGES,
    deps: options?.deps,
  });

  return {
    ran: true,
    changed: res.insertedRows > 0,
    insertedRows: res.insertedRows,
    rateLimited: res.rateLimited,
  };
}
