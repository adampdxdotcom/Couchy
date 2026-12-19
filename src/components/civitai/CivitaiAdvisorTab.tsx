import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../../api/client.ts';
import type { CivitaiDigestWindowDays } from '../../shared/civitaiAnalyticsDigestTypes.ts';
import { CivitaiInsightsAiBriefCard } from './CivitaiInsightsAiBriefCard.tsx';
import { loadCivitaiBriefs } from './civitaiBriefRunStore.ts';

interface CivitaiAdvisorTabProps {
  refreshToken: number;
}

const WINDOW_OPTIONS: Array<{ days: CivitaiDigestWindowDays; label: string }> = [
  { days: 7, label: '7d' },
  { days: 30, label: '30d' },
  { days: 90, label: '90d' },
  { days: 365, label: '1y' },
];

/**
 * Dedicated Advisor sub-tab inside the Civitai workspace.
 * Houses the on-demand Local LLM Performance Brief and follow-up Q&A
 * with independent timeframe and optional single-model scope controls.
 */
export const CivitaiAdvisorTab: React.FC<CivitaiAdvisorTabProps> = ({ refreshToken }) => {
  const [windowDays, setWindowDays] = useState<CivitaiDigestWindowDays>(30);
  const [modelIdFilter, setModelIdFilter] = useState<string>('');
  const [modelOptions, setModelOptions] = useState<Array<{ id: string; name: string }>>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Load the model list from the local SQLite analytics digest for optional single-model scoping
  const loadModelOptions = useCallback(async () => {
    try {
      const res = await api.getCivitaiAnalyticsDigest({ days: windowDays, modelId: null });
      setModelOptions(res.models.map((m) => ({ id: m.civitaiModelId, name: m.name })));
    } catch {
      // Keep existing model options if refresh fails transiently
    }
  }, [windowDays]);

  useEffect(() => {
    void loadModelOptions();
  }, [loadModelOptions]);

  useEffect(() => {
    if (refreshToken > 0) {
      void loadModelOptions();
      void loadCivitaiBriefs();
    }
  }, [refreshToken, loadModelOptions]);

  const handleRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      await Promise.all([loadModelOptions(), loadCivitaiBriefs()]);
    } finally {
      setIsRefreshing(false);
    }
  };

  const modelNameFilter = modelIdFilter
    ? (modelOptions.find((m) => m.id === modelIdFilter)?.name ?? `Model #${modelIdFilter}`)
    : null;

  return (
    <div className="space-y-4">
      {/* Header & Analysis Scope Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">Performance Advisor</h2>
          <p className="text-xs text-zinc-400">
            On-demand local LLM performance briefs & follow-up Q&A grounded in your Civitai telemetry
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Timeframe Selector */}
          <div className="inline-flex rounded-lg bg-zinc-900 border border-zinc-800 p-0.5">
            {WINDOW_OPTIONS.map((opt) => (
              <button
                key={opt.days}
                type="button"
                onClick={() => setWindowDays(opt.days)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  windowDays === opt.days
                    ? 'bg-indigo-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Optional Single-Model Scope */}
          {modelOptions.length > 0 && (
            <select
              value={modelIdFilter}
              onChange={(e) => setModelIdFilter(e.target.value)}
              aria-label="Scope advisor analysis by model"
              className="rounded-lg bg-zinc-900 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500 max-w-[200px]"
            >
              <option value="">All Models</option>
              {modelOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={isRefreshing}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-xs text-zinc-200 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      <CivitaiInsightsAiBriefCard
        windowDays={windowDays}
        modelIdFilter={modelIdFilter}
        modelNameFilter={modelNameFilter}
      />
    </div>
  );
};
