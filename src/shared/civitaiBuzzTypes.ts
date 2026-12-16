/**
 * Shared types for the Civitai Buzz analytics & ledger dashboard.
 */

export type CivitaiBuzzPeriod = '7d' | '30d' | '90d' | 'all';

export type CivitaiBuzzAccountFilter = 'all' | 'yellow' | 'green' | 'blue';

export type CivitaiBuzzDirection = 'in' | 'out';

export type CivitaiBuzzIncomeCategory =
  | 'model_comp'
  | 'model_tips'
  | 'image_post_tips'
  | 'article_tips'
  | 'sales_early_access'
  | 'license_app_fees'
  | 'rewards_bounties'
  | 'other_tips'
  | 'other_income';

export type CivitaiBuzzSpendCategory =
  | 'spend_generation'
  | 'spend_training'
  | 'spend_tips'
  | 'spend_boost_bounty'
  | 'spend_banking'
  | 'other_spend';

export type CivitaiBuzzCategory = CivitaiBuzzIncomeCategory | CivitaiBuzzSpendCategory;

export interface CivitaiBuzzAccountBalance {
  accountType: string;
  balance: number;
  lifetimeBalance: number | null;
}

export interface CivitaiBuzzPoolForecast {
  poolSize: number;
  poolValue: number;
  earned: number;
  estimatedPayoutUsd: number | null;
}

export interface CivitaiBuzzCategorySummary {
  category: CivitaiBuzzCategory;
  label: string;
  direction: CivitaiBuzzDirection;
  totalBuzz: number;
  txCount: number;
  sharePct: number;
}

export interface CivitaiBuzzTimelineBucket {
  /** ISO date key (YYYY-MM-DD for daily buckets, or week-start YYYY-MM-DD for weekly). */
  date: string;
  label: string;
  earned: number;
  spent: number;
  net: number;
  /** Per-category earned Buzz inside this bucket for stacked bars. */
  byCategory: Partial<Record<CivitaiBuzzIncomeCategory, number>>;
}

export interface CivitaiBuzzTopModelItem {
  versionId: string;
  modelName: string;
  versionName: string;
  totalBuzz: number;
  cashCents: number;
}

export interface CivitaiBuzzTransactionItem {
  txKey: string;
  txDate: string;
  txTypeCode: number;
  txTypeName: string;
  category: CivitaiBuzzCategory;
  categoryLabel: string;
  direction: CivitaiBuzzDirection;
  /** Signed Buzz amount (positive for income, negative for spend). */
  amount: number;
  accountType: string;
  entityType: string | null;
  entityId: number | null;
  entityUrl: string | null;
  counterparty: string | null;
  description: string | null;
}

export interface CivitaiBuzzSyncMeta {
  lastSyncedAt: string | null;
  backfillStartDate: string | null;
  newestTxDate: string | null;
  oldestTxDate: string | null;
  totalCachedRows: number;
  lastError: string | null;
  hasMoreHistory: boolean;
}

export interface CivitaiBuzzEarnPotentialSummary {
  capturedAt: string;
  users30d: number;
  jobs30d: number;
  avgJobCost: number;
  creatorComp30d: number;
  tips30d: number;
  total30d: number;
}

export interface CivitaiBuzzDashboardResponse {
  hasCivitaiKey: boolean;
  period: CivitaiBuzzPeriod;
  accountType: CivitaiBuzzAccountFilter;
  balances: CivitaiBuzzAccountBalance[];
  totalBalance: number;
  poolForecast: CivitaiBuzzPoolForecast | null;
  earnPotential: CivitaiBuzzEarnPotentialSummary | null;
  summary: {
    earned: number;
    spent: number;
    net: number;
    txCount: number;
    incomeTxCount: number;
    avgDailyEarned: number;
    /** Fallback from buzz_report_buckets when ledger hasn't been synced yet. */
    fromFallbackReport: boolean;
  };
  incomeCategories: CivitaiBuzzCategorySummary[];
  spendCategories: CivitaiBuzzCategorySummary[];
  timelineGranularity: 'day' | 'week';
  timeline: CivitaiBuzzTimelineBucket[];
  topModels: CivitaiBuzzTopModelItem[];
  sync: CivitaiBuzzSyncMeta;
}

export interface CivitaiBuzzTransactionsResponse {
  items: CivitaiBuzzTransactionItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface CivitaiBuzzSyncResponse {
  syncedAt: string;
  insertedRows: number;
  fetchedPages: number;
  hitPageCap: boolean;
  rateLimited: boolean;
  warning: string | null;
  sync: CivitaiBuzzSyncMeta;
}
