import express from 'express';
import {
  buildCivitaiBuzzDashboard,
  queryCivitaiBuzzTransactions,
} from '../services/civitai/buzz/civitaiBuzzDashboardService.ts';
import {
  isBuzzSyncStale,
  readBuzzSyncMeta,
  syncCivitaiBuzzLedger,
} from '../services/civitai/buzz/civitaiBuzzSyncService.ts';
import { syncCivitaiBuzzCompensationIfDue } from '../services/civitai/sync/civitaiTelemetryCollectorService.ts';
import type {
  CivitaiBuzzAccountFilter,
  CivitaiBuzzPeriod,
} from '../../shared/civitaiBuzzTypes.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

export const civitaiBuzzRouter = express.Router();

function parsePeriod(raw: unknown): CivitaiBuzzPeriod {
  if (raw === '7d' || raw === '30d' || raw === '90d' || raw === 'all') return raw;
  return '30d';
}

function parseAccountType(raw: unknown): CivitaiBuzzAccountFilter {
  if (raw === 'yellow' || raw === 'green' || raw === 'blue' || raw === 'all') return raw;
  return 'all';
}

/**
 * GET /api/civitai/buzz/dashboard
 * Strictly read-only: returns cached balances, pool forecast, income/spend category
 * breakdown, stacked timeline, and top earning models from SQLite.
 */
civitaiBuzzRouter.get('/dashboard', (req, res) => {
  try {
    const period = parsePeriod(req.query.period);
    const accountType = parseAccountType(req.query.accountType);
    const dashboard = buildCivitaiBuzzDashboard({ period, accountType });
    res.json(dashboard);
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to load Civitai Buzz dashboard.') });
  }
});

/**
 * POST /api/civitai/buzz/sync
 * Explicitly syncs recent Buzz transactions or performs a deeper historical backfill.
 * Supports `{ onlyIfStale: true }` for automatic background refreshes on tab mount.
 */
civitaiBuzzRouter.post('/sync', async (req, res) => {
  try {
    const onlyIfStale = Boolean(req.body?.onlyIfStale);
    if (onlyIfStale && !isBuzzSyncStale()) {
      const sync = readBuzzSyncMeta();
      res.json({
        syncedAt: sync.lastSyncedAt || new Date().toISOString(),
        insertedRows: 0,
        fetchedPages: 0,
        hitPageCap: false,
        rateLimited: false,
        warning: null,
        sync,
      });
      return;
    }

    const rawDays = Number(req.body?.backfillDays ?? 90);
    const backfillDays = Number.isFinite(rawDays)
      ? Math.max(7, Math.min(365, Math.trunc(rawDays)))
      : 90;
    const forceFullRange = Boolean(req.body?.forceFullRange);

    const [result] = await Promise.all([
      syncCivitaiBuzzLedger({ backfillDays, forceFullRange }),
      syncCivitaiBuzzCompensationIfDue({ force: !onlyIfStale }).catch(() => 0),
    ]);
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to sync Civitai Buzz ledger.') });
  }
});

/**
 * GET /api/civitai/buzz/transactions
 * Returns paginated, filterable cached Buzz ledger rows from SQLite.
 */
civitaiBuzzRouter.get('/transactions', (req, res) => {
  try {
    const period = parsePeriod(req.query.period);
    const accountType = parseAccountType(req.query.accountType);
    const rawDir = String(req.query.direction || 'all');
    const direction = rawDir === 'in' || rawDir === 'out' ? rawDir : 'all';
    const category = typeof req.query.category === 'string' ? req.query.category : null;
    const search = typeof req.query.search === 'string' ? req.query.search : null;
    const limit = Number(req.query.limit ?? 50);
    const offset = Number(req.query.offset ?? 0);

    const payload = queryCivitaiBuzzTransactions({
      period,
      accountType,
      direction,
      category,
      search,
      limit: Number.isFinite(limit) ? limit : 50,
      offset: Number.isFinite(offset) ? offset : 0,
    });
    res.json(payload);
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to query Buzz transactions.') });
  }
});
