import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import {
  BUZZ_CATEGORY_LABELS,
  INCOME_CATEGORY_ORDER,
  SPEND_CATEGORY_ORDER,
} from './civitaiBuzzCategorizer.ts';
import { readBuzzSyncMeta } from './civitaiBuzzSyncService.ts';
import type {
  CivitaiBuzzAccountBalance,
  CivitaiBuzzAccountFilter,
  CivitaiBuzzCategory,
  CivitaiBuzzCategorySummary,
  CivitaiBuzzDashboardResponse,
  CivitaiBuzzDirection,
  CivitaiBuzzEarnPotentialSummary,
  CivitaiBuzzIncomeCategory,
  CivitaiBuzzPeriod,
  CivitaiBuzzPoolForecast,
  CivitaiBuzzTimelineBucket,
  CivitaiBuzzTopModelItem,
  CivitaiBuzzTransactionItem,
  CivitaiBuzzTransactionsResponse,
} from '../../../../shared/civitaiBuzzTypes.ts';

function periodToDays(period: CivitaiBuzzPeriod): number | null {
  if (period === '7d') return 7;
  if (period === '30d') return 30;
  if (period === '90d') return 90;
  return null;
}

function getCutoffDay(period: CivitaiBuzzPeriod, nowMs: number): string | null {
  const days = periodToDays(period);
  if (!days) return null;
  return new Date(nowMs - (days - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Formats YYYY-MM-DD as a compact axis label like "Dec 16". */
function formatShortDayLabel(isoDay: string): string {
  const [y, m, d] = isoDay.split('-').map(Number);
  if (!y || !m || !d) return isoDay;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** Returns Monday YYYY-MM-DD for weekly bucketing on long all-time windows. */
function toWeekStartDay(isoDay: string): string {
  const [y, m, d] = isoDay.split('-').map(Number);
  if (!y || !m || !d) return isoDay;
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  dt.setUTCDate(dt.getUTCDate() + diff);
  return dt.toISOString().slice(0, 10);
}

function readAccountSnapshot(): {
  balances: CivitaiBuzzAccountBalance[];
  poolForecast: CivitaiBuzzPoolForecast | null;
} {
  const row = db
    .prepare(
      `SELECT balances_json, pool_forecast_json
       FROM civitai_buzz_account_state
       WHERE singleton_id = 1`
    )
    .get() as { balances_json: string | null; pool_forecast_json: string | null } | undefined;

  let balances: CivitaiBuzzAccountBalance[] = [];
  let poolForecast: CivitaiBuzzPoolForecast | null = null;
  try {
    if (row?.balances_json) balances = JSON.parse(row.balances_json);
  } catch {
    balances = [];
  }
  try {
    if (row?.pool_forecast_json) poolForecast = JSON.parse(row.pool_forecast_json);
  } catch {
    poolForecast = null;
  }
  return { balances, poolForecast };
}

function readLatestEarnPotential(): CivitaiBuzzEarnPotentialSummary | null {
  const row = db
    .prepare(
      `SELECT captured_at, users_30d, jobs_30d, avg_job_cost, creator_comp_30d, tips_30d, total_30d
       FROM civitai_earn_potential_snapshots
       ORDER BY captured_at DESC, id DESC
       LIMIT 1`
    )
    .get() as
    | {
        captured_at: string;
        users_30d: number;
        jobs_30d: number;
        avg_job_cost: number;
        creator_comp_30d: number;
        tips_30d: number;
        total_30d: number;
      }
    | undefined;
  if (!row) return null;
  return {
    capturedAt: row.captured_at,
    users30d: Number(row.users_30d || 0),
    jobs30d: Number(row.jobs_30d || 0),
    avgJobCost: Number(row.avg_job_cost || 0),
    creatorComp30d: Number(row.creator_comp_30d || 0),
    tips30d: Number(row.tips_30d || 0),
    total30d: Number(row.total_30d || 0),
  };
}

function readTopModelsCompensation(cutoffDay: string | null): CivitaiBuzzTopModelItem[] {
  const where = cutoffDay ? 'WHERE comp_date >= ?' : '';
  const params = cutoffDay ? [cutoffDay] : [];
  const rows = db
    .prepare(
      `SELECT
         civitai_version_id AS version_id,
         MAX(COALESCE(model_name, '')) AS model_name,
         MAX(COALESCE(version_name, '')) AS version_name,
         SUM(CASE WHEN account_type != 'cash_cents' THEN total_buzz ELSE 0 END) AS total_buzz,
         SUM(CASE WHEN account_type = 'cash_cents' THEN total_buzz ELSE 0 END) AS cash_cents
       FROM civitai_buzz_compensation_daily
       ${where}
       GROUP BY civitai_version_id
       HAVING total_buzz > 0 OR cash_cents > 0
       ORDER BY total_buzz DESC, cash_cents DESC
       LIMIT 8`
    )
    .all(...params) as Array<{
    version_id: string;
    model_name: string;
    version_name: string;
    total_buzz: number;
    cash_cents: number;
  }>;

  return rows.map((r) => ({
    versionId: r.version_id,
    modelName: r.model_name || `Version #${r.version_id}`,
    versionName: r.version_name || '',
    totalBuzz: Math.round(Number(r.total_buzz || 0)),
    cashCents: Math.round(Number(r.cash_cents || 0)),
  }));
}

/**
 * Builds the Buzz dashboard payload entirely from SQLite caches (transactions,
 * account balances, pool forecast, earn potential, and model compensation).
 */
export function buildCivitaiBuzzDashboard(params: {
  period: CivitaiBuzzPeriod;
  accountType: CivitaiBuzzAccountFilter;
  nowMs?: number;
}): CivitaiBuzzDashboardResponse {
  const nowMs = params.nowMs ?? Date.now();
  const hasCivitaiKey = Boolean((appConfig.civitaiApiKey || '').trim());
  const cutoffDay = getCutoffDay(params.period, nowMs);
  const sync = readBuzzSyncMeta();
  const { balances, poolForecast } = readAccountSnapshot();
  const earnPotential = readLatestEarnPotential();
  const topModels = readTopModelsCompensation(cutoffDay);

  const totalBalance = balances.reduce((sum, b) => sum + Math.max(0, b.balance), 0);

  // Build parameterized WHERE clause for ledger queries
  const clauses: string[] = [];
  const sqlParams: unknown[] = [];
  if (cutoffDay) {
    clauses.push('tx_day >= ?');
    sqlParams.push(cutoffDay);
  }
  if (params.accountType !== 'all') {
    clauses.push('account_type = ?');
    sqlParams.push(params.accountType);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const categoryRows = db
    .prepare(
      `SELECT
         direction,
         category,
         SUM(ABS(amount)) AS total_buzz,
         COUNT(*) AS tx_count
       FROM civitai_buzz_transactions
       ${whereSql}
       GROUP BY direction, category`
    )
    .all(...sqlParams) as Array<{
    direction: CivitaiBuzzDirection;
    category: CivitaiBuzzCategory;
    total_buzz: number;
    tx_count: number;
  }>;

  let earned = 0;
  let spent = 0;
  let txCount = 0;
  let incomeTxCount = 0;

  for (const r of categoryRows) {
    const amt = Math.round(Number(r.total_buzz || 0));
    const cnt = Number(r.tx_count || 0);
    txCount += cnt;
    if (r.direction === 'in') {
      earned += amt;
      incomeTxCount += cnt;
    } else {
      spent += amt;
    }
  }

  const buildCategoryList = (
    dir: CivitaiBuzzDirection,
    total: number,
    order: CivitaiBuzzCategory[]
  ): CivitaiBuzzCategorySummary[] => {
    const orderIdx = new Map(order.map((c, i) => [c, i]));
    return categoryRows
      .filter((r) => r.direction === dir && Number(r.total_buzz || 0) > 0)
      .map((r) => {
        const amt = Math.round(Number(r.total_buzz || 0));
        return {
          category: r.category,
          label: BUZZ_CATEGORY_LABELS[r.category] ?? r.category,
          direction: dir,
          totalBuzz: amt,
          txCount: Number(r.tx_count || 0),
          sharePct: total > 0 ? Number(((amt / total) * 100).toFixed(1)) : 0,
        };
      })
      .sort((a, b) => {
        if (b.totalBuzz !== a.totalBuzz) return b.totalBuzz - a.totalBuzz;
        return (orderIdx.get(a.category) ?? 99) - (orderIdx.get(b.category) ?? 99);
      });
  };

  const incomeCategories = buildCategoryList('in', earned, INCOME_CATEGORY_ORDER);
  const spendCategories = buildCategoryList('out', spent, SPEND_CATEGORY_ORDER);

  // Timeline buckets from cached transactions
  const rawDaily = db
    .prepare(
      `SELECT
         tx_day,
         direction,
         category,
         SUM(ABS(amount)) AS total_buzz
       FROM civitai_buzz_transactions
       ${whereSql}
       GROUP BY tx_day, direction, category
       ORDER BY tx_day ASC`
    )
    .all(...sqlParams) as Array<{
    tx_day: string;
    direction: CivitaiBuzzDirection;
    category: CivitaiBuzzCategory;
    total_buzz: number;
  }>;

  const distinctDays = new Set(rawDaily.map((r) => r.tx_day)).size;
  const timelineGranularity: 'day' | 'week' =
    params.period === 'all' && distinctDays > 95 ? 'week' : 'day';

  const bucketMap = new Map<string, CivitaiBuzzTimelineBucket>();
  for (const r of rawDaily) {
    const bucketKey = timelineGranularity === 'week' ? toWeekStartDay(r.tx_day) : r.tx_day;
    let bucket = bucketMap.get(bucketKey);
    if (!bucket) {
      bucket = {
        date: bucketKey,
        label: formatShortDayLabel(bucketKey),
        earned: 0,
        spent: 0,
        net: 0,
        byCategory: {},
      };
      bucketMap.set(bucketKey, bucket);
    }
    const amt = Math.round(Number(r.total_buzz || 0));
    if (r.direction === 'in') {
      bucket.earned += amt;
      const cat = r.category as CivitaiBuzzIncomeCategory;
      bucket.byCategory[cat] = (bucket.byCategory[cat] ?? 0) + amt;
    } else {
      bucket.spent += amt;
    }
    bucket.net = bucket.earned - bucket.spent;
  }

  let timeline = [...bucketMap.values()].sort((a, b) => a.date.localeCompare(b.date));
  let fromFallbackReport = false;

  // Fallback to existing telemetry `civitai_buzz_report_buckets` if ledger hasn't been synced yet
  if (sync.totalCachedRows === 0 && timeline.length === 0) {
    const repClauses: string[] = ["window_type = 'day'"];
    const repParams: unknown[] = [];
    if (cutoffDay) {
      repClauses.push('bucket_date >= ?');
      repParams.push(cutoffDay);
    }
    if (params.accountType !== 'all') {
      repClauses.push('account_type = ?');
      repParams.push(params.accountType);
    }
    const reportRows = db
      .prepare(
        `SELECT bucket_date, SUM(gained_buzz) AS gained, SUM(spent_buzz) AS spent
         FROM civitai_buzz_report_buckets
         WHERE ${repClauses.join(' AND ')}
         GROUP BY bucket_date
         ORDER BY bucket_date ASC`
      )
      .all(...repParams) as Array<{ bucket_date: string; gained: number; spent: number }>;

    if (reportRows.length > 0) {
      fromFallbackReport = true;
      timeline = reportRows.map((r) => {
        const g = Math.round(Number(r.gained || 0));
        const s = Math.round(Number(r.spent || 0));
        earned += g;
        spent += s;
        return {
          date: r.bucket_date,
          label: formatShortDayLabel(r.bucket_date),
          earned: g,
          spent: s,
          net: g - s,
          byCategory: g > 0 ? { other_income: g } : {},
        };
      });
    }
  }

  const periodDays =
    periodToDays(params.period) ?? Math.max(1, timeline.length > 0 ? distinctDays || timeline.length : 1);

  return {
    hasCivitaiKey,
    period: params.period,
    accountType: params.accountType,
    balances,
    totalBalance,
    poolForecast,
    earnPotential,
    summary: {
      earned,
      spent,
      net: earned - spent,
      txCount,
      incomeTxCount,
      avgDailyEarned: Math.round(earned / Math.max(1, periodDays)),
      fromFallbackReport,
    },
    incomeCategories,
    spendCategories,
    timelineGranularity,
    timeline,
    topModels,
    sync,
  };
}

/**
 * Queries paginated, filterable Buzz ledger transactions from SQLite.
 */
export function queryCivitaiBuzzTransactions(params: {
  period: CivitaiBuzzPeriod;
  accountType: CivitaiBuzzAccountFilter;
  direction?: 'all' | CivitaiBuzzDirection;
  category?: string | null;
  search?: string | null;
  limit?: number;
  offset?: number;
  nowMs?: number;
}): CivitaiBuzzTransactionsResponse {
  const nowMs = params.nowMs ?? Date.now();
  const cutoffDay = getCutoffDay(params.period, nowMs);
  const limit = Math.max(1, Math.min(200, Math.trunc(params.limit ?? 50)));
  const offset = Math.max(0, Math.trunc(params.offset ?? 0));

  const clauses: string[] = [];
  const sqlParams: unknown[] = [];

  if (cutoffDay) {
    clauses.push('tx_day >= ?');
    sqlParams.push(cutoffDay);
  }
  if (params.accountType !== 'all') {
    clauses.push('account_type = ?');
    sqlParams.push(params.accountType);
  }
  if (params.direction === 'in' || params.direction === 'out') {
    clauses.push('direction = ?');
    sqlParams.push(params.direction);
  }
  if (params.category && params.category !== 'all') {
    clauses.push('category = ?');
    sqlParams.push(params.category);
  }
  const search = (params.search || '').trim();
  if (search) {
    clauses.push(
      `(description LIKE ? OR counterparty LIKE ? OR entity_type LIKE ? OR tx_type_name LIKE ?)`
    );
    const like = `%${search}%`;
    sqlParams.push(like, like, like, like);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM civitai_buzz_transactions ${whereSql}`)
    .get(...sqlParams) as { cnt: number } | undefined;

  const rows = db
    .prepare(
      `SELECT
         tx_key, tx_date, tx_type_code, tx_type_name, category, direction,
         amount, account_type, entity_type, entity_id, entity_url,
         counterparty, description
       FROM civitai_buzz_transactions
       ${whereSql}
       ORDER BY tx_date DESC, tx_key DESC
       LIMIT ? OFFSET ?`
    )
    .all(...sqlParams, limit, offset) as Array<{
    tx_key: string;
    tx_date: string;
    tx_type_code: number;
    tx_type_name: string;
    category: CivitaiBuzzCategory;
    direction: CivitaiBuzzDirection;
    amount: number;
    account_type: string;
    entity_type: string | null;
    entity_id: number | null;
    entity_url: string | null;
    counterparty: string | null;
    description: string | null;
  }>;

  const items: CivitaiBuzzTransactionItem[] = rows.map((r) => ({
    txKey: r.tx_key,
    txDate: r.tx_date,
    txTypeCode: r.tx_type_code,
    txTypeName: r.tx_type_name,
    category: r.category,
    categoryLabel: BUZZ_CATEGORY_LABELS[r.category] ?? r.category,
    direction: r.direction,
    amount: Number(r.amount),
    accountType: r.account_type,
    entityType: r.entity_type,
    entityId: r.entity_id,
    entityUrl: r.entity_url,
    counterparty: r.counterparty,
    description: r.description,
  }));

  return {
    items,
    total: Number(totalRow?.cnt ?? 0),
    limit,
    offset,
  };
}
