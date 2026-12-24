import React, { useState } from 'react';
import type {
  CivitaiBuzzCategorySummary,
  CivitaiBuzzTopModelItem,
} from '../../../shared/civitaiBuzzTypes.ts';
import { BUZZ_CATEGORY_COLORS } from './civitaiBuzzVisuals.ts';

interface CivitaiBuzzCategoryBreakdownProps {
  incomeCategories: CivitaiBuzzCategorySummary[];
  spendCategories: CivitaiBuzzCategorySummary[];
  topModels: CivitaiBuzzTopModelItem[];
  totalEarned: number;
  totalSpent: number;
  selectedCategory: string | null;
  onSelectCategory: (category: string | null, direction?: 'in' | 'out') => void;
  isLoading: boolean;
}

/**
 * Shows proportional income vs. spending breakdowns by category (clicking a row
 * filters the transaction ledger below) plus top earning model versions.
 */
export const CivitaiBuzzCategoryBreakdown: React.FC<CivitaiBuzzCategoryBreakdownProps> = ({
  incomeCategories,
  spendCategories,
  topModels,
  totalEarned,
  totalSpent,
  selectedCategory,
  onSelectCategory,
  isLoading,
}) => {
  const [mode, setMode] = useState<'in' | 'out'>('in');
  const rows = mode === 'in' ? incomeCategories : spendCategories;
  const total = mode === 'in' ? totalEarned : totalSpent;

  return (
    <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 flex flex-col justify-between">
      <div>
        <div className="flex items-center justify-between gap-2 mb-3">
          <div>
            <h3 className="text-xs font-semibold text-zinc-100">Category Breakdown</h3>
            <p className="text-[11px] text-zinc-500">Click any category to filter the ledger</p>
          </div>

          <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-950 border border-zinc-800">
            <button
              type="button"
              onClick={() => setMode('in')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'in'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Income
            </button>
            <button
              type="button"
              onClick={() => setMode('out')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'out'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Spending
            </button>
          </div>
        </div>

        {/* Proportional distribution bar */}
        {rows.length > 0 && total > 0 && (
          <div className="h-2.5 w-full rounded-full overflow-hidden bg-zinc-950 flex gap-0.5 mb-3">
            {rows.map((r) => (
              <button
                key={r.category}
                type="button"
                title={`${r.label}: ${r.totalBuzz.toLocaleString()} Buzz (${r.sharePct}%)`}
                onClick={() =>
                  onSelectCategory(selectedCategory === r.category ? null : r.category, mode)
                }
                style={{
                  width: `${Math.max(2, r.sharePct)}%`,
                  backgroundColor: BUZZ_CATEGORY_COLORS[r.category].hex,
                }}
                className={`h-full transition-opacity cursor-pointer ${
                  selectedCategory && selectedCategory !== r.category ? 'opacity-30' : 'opacity-90 hover:opacity-100'
                }`}
              />
            ))}
          </div>
        )}

        {isLoading && rows.length === 0 ? (
          <div className="space-y-2 py-2">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-7 rounded bg-zinc-800/50 animate-pulse" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <div className="py-8 text-center text-zinc-500 text-xs">
            No {mode === 'in' ? 'incoming' : 'outgoing'} Buzz transactions in this range.
          </div>
        ) : (
          <div className="divide-y divide-zinc-800/70">
            {rows.map((row) => {
              const isSelected = selectedCategory === row.category;
              const color = BUZZ_CATEGORY_COLORS[row.category];
              return (
                <button
                  key={row.category}
                  type="button"
                  onClick={() => onSelectCategory(isSelected ? null : row.category, mode)}
                  className={`w-full py-2 px-1.5 -mx-1.5 rounded-md flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                    isSelected ? 'bg-zinc-800/90' : 'hover:bg-zinc-800/40'
                  }`}
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span
                      className="w-2.5 h-2.5 rounded-xs shrink-0"
                      style={{ backgroundColor: color.hex }}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-zinc-100 truncate">{row.label}</div>
                      <div className="text-[11px] text-zinc-500 tabular-nums">
                        {row.txCount.toLocaleString()} {row.txCount === 1 ? 'tx' : 'txs'}
                      </div>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div
                      className={`text-xs font-semibold font-mono tabular-nums ${
                        mode === 'in' ? 'text-zinc-100' : 'text-rose-300'
                      }`}
                    >
                      {mode === 'in' ? '+' : '-'}
                      {row.totalBuzz.toLocaleString()}
                    </div>
                    <div className="text-[11px] text-zinc-500 font-mono tabular-nums">
                      {row.sharePct.toFixed(1)}%
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Compact Top Model Gen Comp slice from existing ClickHouse daily compensation */}
      {topModels.length > 0 && mode === 'in' && (
        <div className="mt-4 pt-3 border-t border-zinc-800/80">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-medium text-zinc-300">
              Top Earning Models (Comp + Tips)
            </span>
            <span className="text-[11px] text-zinc-500">By version</span>
          </div>
          <div className="space-y-1.5">
            {topModels.slice(0, 4).map((m) => (
              <div
                key={m.versionId}
                className="flex items-center justify-between gap-2 text-[11px]"
              >
                <span className="text-zinc-300 truncate">
                  {m.modelName}
                  {m.versionName ? (
                    <span className="text-zinc-500"> · {m.versionName}</span>
                  ) : null}
                </span>
                <span className="font-mono tabular-nums text-amber-300 shrink-0">
                  +{m.totalBuzz.toLocaleString()}
                  {m.cashCents > 0 ? (
                    <span className="text-emerald-300 ml-1">
                      (${(m.cashCents / 100).toFixed(2)})
                    </span>
                  ) : null}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
