import express from 'express';
import { appConfig } from '../config.ts';
import {
  buildCivitaiBuzzDashboard,
  queryCivitaiBuzzTransactions,
} from '../services/civitai/civitaiBuzzDashboardService.ts';
import {
  isBuzzSyncStale,
  syncCivitaiBuzzLedger,
} from '../services/civitai/civitaiBuzzSyncService.ts';
import type {
  CivitaiBuzzAccountFilter,
  CivitaiBuzzPeriod,
} from '../../shared/civitaiBuzzTypes.ts';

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
 * Returns balances, pool forecast, income/spend category breakdown, stacked timeline,
 * and top earning models. Triggers a bounded sync if stale or `refresh=1` is passed.
 */
civitaiBuzzRouter.get('/dashboard', async (req, res) => {
  try {
    const period = parsePeriod(req.query.period);
    const accountType = parseAccountType(req.query.accountType);
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';

    const hasKey = Boolean((appConfig.civitaiApiKey || '').trim());
    if (hasKey && (forceRefresh || isBuzzSyncStale())) {
      await syncCivitaiBuzzLedger({ forceFullRange: false });
    }

    const dashboard = buildCivitaiBuzzDashboard({ period, accountType });
    res.json(dashboard);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to load Civitai Buzz dashboard.' });
  }
});

/**
 * POST /api/civitai/buzz/sync
 * Explicitly syncs recent Buzz transactions or performs a deeper historical backfill.
 */
civitaiBuzzRouter.post('/sync', async (req, res) => {
  try {
    const rawDays = Number(req.body?.backfillDays ?? 90);
    const backfillDays = Number.isFinite(rawDays)
      ? Math.max(7, Math.min(365, Math.trunc(rawDays)))
      : 90;
    const forceFullRange = Boolean(req.body?.forceFullRange);

    const result = await syncCivitaiBuzzLedger({ backfillDays, forceFullRange });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to sync Civitai Buzz ledger.' });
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
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to query Buzz transactions.' });
  }
});
