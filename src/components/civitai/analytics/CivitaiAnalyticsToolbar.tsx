import React from 'react';
import { RefreshCw } from 'lucide-react';
import type { CivitaiDigestWindowDays } from '../../../shared/civitaiAnalyticsDigestTypes.ts';

export const CIVITAI_DIGEST_WINDOW_OPTIONS: ReadonlyArray<{
  value: CivitaiDigestWindowDays;
  label: string;
}> = [
  { value: 7, label: '7d' },
  { value: 30, label: '30d' },
  { value: 90, label: '90d' },
  { value: 365, label: '1y' },
];

export interface CivitaiAnalyticsModelOption {
  id: string;
  name: string;
}

interface CivitaiAnalyticsToolbarProps<T extends string | number = string> {
  title: string;
  subtitle?: React.ReactNode;
  period?: {
    value: T;
    options: ReadonlyArray<{ value: T; label: string }>;
    onChange: (value: T) => void;
  };
  modelFilter?: {
    value: string;
    options: ReadonlyArray<CivitaiAnalyticsModelOption>;
    onChange: (value: string) => void;
    ariaLabel?: string;
  };
  extraControls?: React.ReactNode;
  refresh?: {
    onClick: () => void;
    isLoading?: boolean;
    disabled?: boolean;
    label?: string;
    loadingLabel?: string;
  };
}

/**
 * Shared header toolbar for Civitai analytics tabs (Insights, Advisor, Buzz, Growth).
 * Standardizes title/subtitle typography, segmented timeframe controls, optional model
 * scoping, tab-specific extra controls, and the Refresh/Sync action button.
 */
export function CivitaiAnalyticsToolbar<T extends string | number = string>({
  title,
  subtitle,
  period,
  modelFilter,
  extraControls,
  refresh,
}: CivitaiAnalyticsToolbarProps<T>): React.ReactElement {
  const refreshBusy = Boolean(refresh?.isLoading);
  const refreshLabel = refreshBusy
    ? (refresh?.loadingLabel ?? refresh?.label ?? 'Refresh')
    : (refresh?.label ?? 'Refresh');

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-sm font-semibold text-zinc-100">{title}</h2>
        {subtitle && <p className="text-xs text-zinc-400">{subtitle}</p>}
      </div>

      {(period || modelFilter || extraControls || refresh) && (
        <div className="flex flex-wrap items-center gap-2">
          {period && (
            <div className="inline-flex items-center rounded-lg bg-zinc-900 border border-zinc-800 p-0.5">
              {period.options.map((opt) => (
                <button
                  key={String(opt.value)}
                  type="button"
                  onClick={() => period.onChange(opt.value)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    period.value === opt.value
                      ? 'bg-indigo-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {modelFilter && modelFilter.options.length > 0 && (
            <select
              value={modelFilter.value}
              onChange={(e) => modelFilter.onChange(e.target.value)}
              aria-label={modelFilter.ariaLabel ?? 'Filter analytics by model'}
              className="rounded-lg bg-zinc-900 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500 max-w-[200px]"
            >
              <option value="">All Models</option>
              {modelFilter.options.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          )}

          {extraControls}

          {refresh && (
            <button
              type="button"
              onClick={refresh.onClick}
              disabled={refresh.disabled ?? refreshBusy}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-xs font-medium text-zinc-200 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshBusy ? 'animate-spin' : ''}`} />
              <span>{refreshLabel}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
