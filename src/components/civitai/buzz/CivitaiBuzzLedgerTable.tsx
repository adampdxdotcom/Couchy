import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, Search, X } from 'lucide-react';
import { api } from '../../../api/client.ts';
import type {
  CivitaiBuzzAccountFilter,
  CivitaiBuzzDirection,
  CivitaiBuzzPeriod,
  CivitaiBuzzTransactionItem,
} from '../../../shared/civitaiBuzzTypes.ts';
import { BUZZ_CATEGORY_COLORS, formatBuzzAccountLabel } from './civitaiBuzzVisuals.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

interface CivitaiBuzzLedgerTableProps {
  period: CivitaiBuzzPeriod;
  accountType: CivitaiBuzzAccountFilter;
  selectedCategory: string | null;
  selectedCategoryLabel: string | null;
  directionFilter: 'all' | CivitaiBuzzDirection;
  onChangeDirection: (dir: 'all' | CivitaiBuzzDirection) => void;
  onClearCategory: () => void;
  reloadToken: number;
}

const PAGE_SIZE = 30;

function formatTxTimestamp(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * High-density filterable Buzz transaction ledger backed by SQLite cache.
 */
export const CivitaiBuzzLedgerTable: React.FC<CivitaiBuzzLedgerTableProps> = ({
  period,
  accountType,
  selectedCategory,
  selectedCategoryLabel,
  directionFilter,
  onChangeDirection,
  onClearCategory,
  reloadToken,
}) => {
  const [searchDraft, setSearchDraft] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [offset, setOffset] = useState<number>(0);
  const [items, setItems] = useState<CivitaiBuzzTransactionItem[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Debounce free-text search
  useEffect(() => {
    const t = window.setTimeout(() => {
      setSearchQuery(searchDraft);
      setOffset(0);
    }, 220);
    return () => window.clearTimeout(t);
  }, [searchDraft]);

  // Reset to page 1 when filters change
  useEffect(() => {
    setOffset(0);
  }, [period, accountType, selectedCategory, directionFilter]);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    api
      .listCivitaiBuzzTransactions({
        period,
        accountType,
        direction: directionFilter,
        category: selectedCategory,
        search: searchQuery,
        limit: PAGE_SIZE,
        offset,
      })
      .then((res) => {
        if (cancelled) return;
        setItems(res.items);
        setTotal(res.total);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(getErrorMessage(err, 'Failed to load Buzz ledger.'));
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [period, accountType, selectedCategory, directionFilter, searchQuery, offset, reloadToken]);

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(total, offset + items.length);

  return (
    <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-xs font-semibold text-zinc-100">Transaction Ledger</h3>
          <span className="text-[11px] text-zinc-500 tabular-nums">
            · {total.toLocaleString()} {total === 1 ? 'entry' : 'entries'}
          </span>
          {selectedCategory && (
            <button
              type="button"
              onClick={onClearCategory}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-500/20 border border-indigo-500/40 text-[11px] text-indigo-200 hover:bg-indigo-500/30 transition-colors cursor-pointer"
            >
              <span>{selectedCategoryLabel || selectedCategory}</span>
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-950 border border-zinc-800">
            {(['all', 'in', 'out'] as const).map((dir) => (
              <button
                key={dir}
                type="button"
                onClick={() => onChangeDirection(dir)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  directionFilter === dir
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {dir === 'all' ? 'All' : dir === 'in' ? 'Income' : 'Spending'}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
              placeholder="Search user, note, type..."
              aria-label="Search Buzz transactions"
              className="w-48 sm:w-56 pl-8 pr-7 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500"
            />
            {searchDraft && (
              <button
                type="button"
                onClick={() => setSearchDraft('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      <div className="overflow-x-auto -mx-4 px-4">
        <table className="w-full text-left border-collapse min-w-[640px]">
          <thead>
            <tr className="border-b border-zinc-800 text-[11px] text-zinc-500 font-medium">
              <th className="py-2 pr-3 font-medium">Date</th>
              <th className="py-2 pr-3 font-medium">Category</th>
              <th className="py-2 pr-3 font-medium">Details</th>
              <th className="py-2 pr-3 font-medium">Account</th>
              <th className="py-2 text-right font-medium">Buzz</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/60 text-xs">
            {isLoading && items.length === 0 ? (
              Array.from({ length: 6 }).map((_, idx) => (
                <tr key={idx}>
                  <td colSpan={5} className="py-2.5">
                    <div className="h-4 rounded bg-zinc-800/50 animate-pulse" />
                  </td>
                </tr>
              ))
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-8 text-center text-zinc-500">
                  No cached transactions match the current filters.
                </td>
              </tr>
            ) : (
              items.map((tx) => {
                const acct = formatBuzzAccountLabel(tx.accountType);
                const color = BUZZ_CATEGORY_COLORS[tx.category];
                const isPositive = tx.amount >= 0;
                return (
                  <tr
                    key={tx.txKey}
                    className="hover:bg-zinc-800/35 transition-colors"
                  >
                    <td className="py-2.5 pr-3 text-[11px] text-zinc-400 font-mono tabular-nums whitespace-nowrap">
                      {formatTxTimestamp(tx.txDate)}
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5 text-zinc-200 font-medium">
                        <span
                          className="w-2 h-2 rounded-xs shrink-0"
                          style={{ backgroundColor: color.hex }}
                        />
                        <span>{tx.categoryLabel}</span>
                      </span>
                      <span className="text-[11px] text-zinc-500 ml-1.5">· {tx.txTypeName}</span>
                    </td>
                    <td className="py-2.5 pr-3 max-w-[340px]">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="truncate text-zinc-300">
                          {tx.description ||
                            (tx.entityType && tx.entityId
                              ? `${tx.entityType} #${tx.entityId}`
                              : tx.txTypeName)}
                        </span>
                        {tx.counterparty && (
                          <span className="text-[11px] text-zinc-500 shrink-0">
                            · @{tx.counterparty}
                          </span>
                        )}
                        {tx.entityUrl && (
                          <a
                            href={tx.entityUrl}
                            target="_blank"
                            rel="noreferrer"
                            title="Open on Civitai"
                            className="text-zinc-500 hover:text-indigo-300 shrink-0 transition-colors"
                          >
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </td>
                    <td className={`py-2.5 pr-3 text-[11px] whitespace-nowrap ${acct.textClass}`}>
                      {acct.label}
                    </td>
                    <td
                      className={`py-2.5 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                        isPositive ? 'text-amber-300' : 'text-rose-300'
                      }`}
                    >
                      {isPositive ? '+' : ''}
                      {tx.amount.toLocaleString()}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {total > PAGE_SIZE && (
        <div className="pt-2 border-t border-zinc-800/80 flex items-center justify-between text-[11px] text-zinc-400">
          <span className="tabular-nums">
            Showing {pageStart.toLocaleString()}–{pageEnd.toLocaleString()} of{' '}
            {total.toLocaleString()}
          </span>
          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              disabled={offset === 0 || isLoading}
              onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Prev</span>
            </button>
            <button
              type="button"
              disabled={offset + PAGE_SIZE >= total || isLoading}
              onClick={() => setOffset((o) => o + PAGE_SIZE)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
