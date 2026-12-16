import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, History, RefreshCw } from 'lucide-react';
import { api } from '../../api/client.ts';
import type {
  CivitaiBuzzAccountFilter,
  CivitaiBuzzDashboardResponse,
  CivitaiBuzzDirection,
  CivitaiBuzzPeriod,
} from '../../shared/civitaiBuzzTypes.ts';
import type { AppToastMessage } from '../../shared/types.ts';
import { CivitaiBuzzCategoryBreakdown } from './CivitaiBuzzCategoryBreakdown.tsx';
import { CivitaiBuzzLedgerTable } from './CivitaiBuzzLedgerTable.tsx';
import { CivitaiBuzzTimelineChart } from './CivitaiBuzzTimelineChart.tsx';
import { formatBuzzAccountLabel, formatBuzzCompact } from './civitaiBuzzVisuals.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

interface CivitaiBuzzTabProps {
  refreshToken: number;
  silentRefreshToken?: number;
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
}

const PERIOD_OPTIONS: Array<{ id: CivitaiBuzzPeriod; label: string }> = [
  { id: '7d', label: '7D' },
  { id: '30d', label: '30D' },
  { id: '90d', label: '90D' },
  { id: 'all', label: 'All' },
];

const ACCOUNT_OPTIONS: Array<{ id: CivitaiBuzzAccountFilter; label: string }> = [
  { id: 'all', label: 'All Buzz' },
  { id: 'yellow', label: 'Yellow' },
  { id: 'green', label: 'Green' },
  { id: 'blue', label: 'Blue' },
];

const BUZZ_AUTO_SYNC_STALE_MS = 10 * 60 * 1000;

function isSyncTimestampStale(iso: string | null): boolean {
  if (!iso) return true;
  const parsed = Date.parse(iso);
  return !Number.isFinite(parsed) || Date.now() - parsed >= BUZZ_AUTO_SYNC_STALE_MS;
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'Not synced yet';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const diffMin = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  if (diffMin < 1) return 'Synced just now';
  if (diffMin < 60) return `Synced ${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `Synced ${diffHr}h ago`;
  return `Synced ${Math.round(diffHr / 24)}d ago`;
}

/**
 * Top-level Buzz tab inside the Civitai workspace displaying live balances,
 * category-level Buzz income & spending, stacked timeline, and transaction ledger.
 */
export const CivitaiBuzzTab: React.FC<CivitaiBuzzTabProps> = ({
  refreshToken,
  silentRefreshToken = 0,
  onPushToast,
}) => {
  const [period, setPeriod] = useState<CivitaiBuzzPeriod>('30d');
  const [accountType, setAccountType] = useState<CivitaiBuzzAccountFilter>('all');
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [directionFilter, setDirectionFilter] = useState<'all' | CivitaiBuzzDirection>('all');
  const [data, setData] = useState<CivitaiBuzzDashboardResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [isBackfilling, setIsBackfilling] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [ledgerReloadToken, setLedgerReloadToken] = useState<number>(0);
  const hasAttemptedAutoSyncRef = useRef<boolean>(false);
  const lastRefreshTokenRef = useRef<number>(refreshToken);
  const lastSilentRefreshTokenRef = useRef<number>(silentRefreshToken);

  const loadDashboard = useCallback(
    async (options?: { silent?: boolean }): Promise<CivitaiBuzzDashboardResponse | null> => {
      const silent = Boolean(options?.silent);
      if (!silent) {
        setIsLoading((prev) => prev || data === null);
        setError(null);
      }
      try {
        const res = await api.getCivitaiBuzzDashboard({ period, accountType });
        setData(res);
        setLedgerReloadToken((t) => t + 1);
        return res;
      } catch (err: unknown) {
        if (!silent) {
          setError(getErrorMessage(err, 'Failed to load Civitai Buzz dashboard.'));
        }
        return null;
      } finally {
        if (!silent) {
          setIsLoading(false);
        }
      }
    },
    [period, accountType]
  );

  // Explicit or stale-triggered syncs always use POST so GET remains strictly read-only
  const handleSyncBuzz = useCallback(
    async (options?: { onlyIfStale?: boolean }) => {
      setIsSyncing(true);
      setError(null);
      try {
        await api.syncCivitaiBuzz({
          forceFullRange: false,
          onlyIfStale: options?.onlyIfStale,
        });
        await loadDashboard({ silent: true });
      } catch (err: unknown) {
        setError(getErrorMessage(err, 'Failed to sync Civitai Buzz ledger.'));
      } finally {
        setIsSyncing(false);
      }
    },
    [loadDashboard]
  );

  useEffect(() => {
    void loadDashboard().then((res) => {
      if (
        res &&
        res.hasCivitaiKey &&
        !hasAttemptedAutoSyncRef.current &&
        isSyncTimestampStale(res.sync.lastSyncedAt)
      ) {
        hasAttemptedAutoSyncRef.current = true;
        void handleSyncBuzz({ onlyIfStale: true });
      }
    });
  }, [loadDashboard, handleSyncBuzz]);

  useEffect(() => {
    if (refreshToken > 0 && refreshToken !== lastRefreshTokenRef.current) {
      lastRefreshTokenRef.current = refreshToken;
      void handleSyncBuzz();
    }
  }, [refreshToken, handleSyncBuzz]);

  useEffect(() => {
    if (silentRefreshToken > 0 && silentRefreshToken !== lastSilentRefreshTokenRef.current) {
      lastSilentRefreshTokenRef.current = silentRefreshToken;
      void loadDashboard({ silent: true });
    }
  }, [silentRefreshToken, loadDashboard]);

  const handleBackfillYear = async () => {
    setIsBackfilling(true);
    setError(null);
    try {
      const res = await api.syncCivitaiBuzz({ backfillDays: 365, forceFullRange: true });
      if (res.warning) {
        onPushToast?.(res.warning, 'info');
      } else {
        onPushToast?.(
          `Synced ${res.insertedRows.toLocaleString()} Buzz transactions (${res.fetchedPages} pages).`,
          'success'
        );
      }
      await loadDashboard();
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to backfill older Buzz history.'));
    } finally {
      setIsBackfilling(false);
    }
  };

  const handleSelectCategory = (cat: string | null, direction?: CivitaiBuzzDirection) => {
    setSelectedCategory(cat);
    if (cat && direction) {
      setDirectionFilter(direction);
    } else if (!cat) {
      setDirectionFilter('all');
    }
  };

  const selectedCategoryLabel = useMemo(() => {
    if (!selectedCategory || !data) return null;
    const found = [...data.incomeCategories, ...data.spendCategories].find(
      (c) => c.category === selectedCategory
    );
    return found?.label ?? selectedCategory;
  }, [selectedCategory, data]);

  const summary = data?.summary;
  const balances = data?.balances ?? [];
  const pool = data?.poolForecast ?? null;
  const earnPot = data?.earnPotential ?? null;

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">Buzz Earnings &amp; Ledger</h2>
          <p className="text-[11px] text-zinc-400">
            <span>{formatRelativeTime(data?.sync.lastSyncedAt ?? null)}</span>
            {data?.sync.totalCachedRows ? (
              <>
                <span className="mx-1.5 text-zinc-600">·</span>
                <span className="tabular-nums">
                  {data.sync.totalCachedRows.toLocaleString()} cached transactions
                </span>
              </>
            ) : null}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Period segmented selector */}
          <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-900 border border-zinc-800">
            {PERIOD_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPeriod(opt.id)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  period === opt.id
                    ? 'bg-indigo-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Account color segmented selector */}
          <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-900 border border-zinc-800">
            {ACCOUNT_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setAccountType(opt.id)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  accountType === opt.id
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={isSyncing || isBackfilling || !data?.hasCivitaiKey}
            onClick={() => void handleBackfillYear()}
            title="Fetch up to 1 year of Buzz transaction history from Civitai"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-[11px] font-medium text-zinc-300 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <History className={`w-3.5 h-3.5 ${isBackfilling ? 'animate-spin' : ''}`} />
            <span>{isBackfilling ? 'Backfilling...' : 'Sync 1Y'}</span>
          </button>

          <button
            type="button"
            disabled={isSyncing || isBackfilling || data?.hasCivitaiKey === false}
            onClick={() => void handleSyncBuzz()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-xs font-medium text-zinc-200 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{isSyncing ? 'Syncing...' : 'Sync Buzz'}</span>
          </button>
        </div>
      </div>

      {data && !data.hasCivitaiKey && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
          Add your <span className="font-mono">CIVITAI_API_KEY</span> (with Buzz: Read scope) in
          System Settings to sync live Buzz balances and earnings.
        </div>
      )}

      {(error || data?.sync.lastError) && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
          <span>{error || data?.sync.lastError}</span>
        </div>
      )}

      {/* Top 4 KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {/* 1. Live Balances */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
          <div className="text-[11px] text-zinc-400">Live Buzz Balance</div>
          <div className="mt-1 text-xl font-semibold text-amber-300 font-mono tabular-nums">
            {balances.length > 0 ? data!.totalBalance.toLocaleString() : '—'}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums text-zinc-400">
            {balances.length > 0 ? (
              balances.map((b, i) => {
                const style = formatBuzzAccountLabel(b.accountType);
                return (
                  <span key={b.accountType} className="inline-flex items-center gap-1">
                    {i > 0 && <span className="text-zinc-600 mr-1">·</span>}
                    <span className={style.textClass}>{style.label}</span>
                    <span className="text-zinc-300">{formatBuzzCompact(b.balance)}</span>
                  </span>
                );
              })
            ) : (
              <span className="text-zinc-500">Waiting for first sync</span>
            )}
          </div>
        </div>

        {/* 2. Earned in Period */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
          <div className="text-[11px] text-zinc-400">
            Earned ({period === 'all' ? 'All Cached' : period.toUpperCase()})
          </div>
          <div className="mt-1 text-xl font-semibold text-zinc-100 font-mono tabular-nums">
            {summary ? `+${summary.earned.toLocaleString()}` : '—'}
          </div>
          <div className="mt-1.5 text-[11px] text-zinc-400 font-mono tabular-nums">
            {summary ? (
              <>
                <span>{summary.avgDailyEarned.toLocaleString()} / day</span>
                {summary.incomeTxCount > 0 && (
                  <>
                    <span className="mx-1.5 text-zinc-600">·</span>
                    <span>{summary.incomeTxCount.toLocaleString()} credits</span>
                  </>
                )}
              </>
            ) : (
              '—'
            )}
          </div>
        </div>

        {/* 3. Net & Spent */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
          <div className="text-[11px] text-zinc-400">
            Net Flow ({period === 'all' ? 'All Cached' : period.toUpperCase()})
          </div>
          <div
            className={`mt-1 text-xl font-semibold font-mono tabular-nums ${
              !summary
                ? 'text-zinc-100'
                : summary.net >= 0
                  ? 'text-emerald-300'
                  : 'text-rose-300'
            }`}
          >
            {summary ? `${summary.net >= 0 ? '+' : ''}${summary.net.toLocaleString()}` : '—'}
          </div>
          <div className="mt-1.5 text-[11px] text-zinc-400 font-mono tabular-nums">
            {summary ? `Spent -${summary.spent.toLocaleString()} Buzz` : '—'}
          </div>
        </div>

        {/* 4. Creator Pool Forecast / 30d Reach */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
          <div className="text-[11px] text-zinc-400">
            {pool ? 'Creator Pool Forecast' : '30-Day Generation Reach'}
          </div>
          <div className="mt-1 text-xl font-semibold text-zinc-100 font-mono tabular-nums">
            {pool
              ? pool.estimatedPayoutUsd != null
                ? `$${pool.estimatedPayoutUsd.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}`
                : `${formatBuzzCompact(pool.earned)} Buzz`
              : earnPot
                ? `${earnPot.users30d.toLocaleString()} users`
                : '—'}
          </div>
          <div className="mt-1.5 text-[11px] text-zinc-400 font-mono tabular-nums">
            {pool ? (
              <>
                <span>Earned {formatBuzzCompact(pool.earned)}</span>
                <span className="mx-1.5 text-zinc-600">·</span>
                <span>Pool ${formatBuzzCompact(pool.poolValue)}</span>
              </>
            ) : earnPot ? (
              <>
                <span>{earnPot.jobs30d.toLocaleString()} jobs</span>
                <span className="mx-1.5 text-zinc-600">·</span>
                <span>Comp {formatBuzzCompact(earnPot.creatorComp30d)}</span>
              </>
            ) : (
              <span className="text-zinc-500">Sync to load forecast</span>
            )}
          </div>
        </div>
      </div>

      {/* Main 2-Column Analytics Split: Timeline Chart + Category Breakdown */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] gap-4 items-stretch">
        <CivitaiBuzzTimelineChart
          timeline={data?.timeline ?? []}
          granularity={data?.timelineGranularity ?? 'day'}
          isLoading={isLoading}
          fromFallbackReport={Boolean(summary?.fromFallbackReport)}
          selectedCategory={selectedCategory}
          onSelectCategory={(cat) => handleSelectCategory(cat, cat ? 'in' : undefined)}
        />

        <CivitaiBuzzCategoryBreakdown
          incomeCategories={data?.incomeCategories ?? []}
          spendCategories={data?.spendCategories ?? []}
          topModels={data?.topModels ?? []}
          totalEarned={summary?.earned ?? 0}
          totalSpent={summary?.spent ?? 0}
          selectedCategory={selectedCategory}
          onSelectCategory={handleSelectCategory}
          isLoading={isLoading}
        />
      </div>

      {/* Filterable Transaction Ledger */}
      <CivitaiBuzzLedgerTable
        period={period}
        accountType={accountType}
        selectedCategory={selectedCategory}
        selectedCategoryLabel={selectedCategoryLabel}
        directionFilter={directionFilter}
        onChangeDirection={setDirectionFilter}
        onClearCategory={() => handleSelectCategory(null)}
        reloadToken={ledgerReloadToken}
      />
    </div>
  );
};
