import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  RefreshCw,
  Sparkles,
  Trophy,
  Users,
  Zap,
} from 'lucide-react';
import { api } from '../../api/client.ts';
import type {
  CivitaiAnalyticsDigestResponse,
  CivitaiDigestWindowDays,
} from '../../shared/civitaiAnalyticsDigestTypes.ts';
import { CivitaiInsightsModelsTable } from './CivitaiInsightsModelsTable.tsx';
import { CivitaiInsightsPostsPanel } from './CivitaiInsightsPostsPanel.tsx';
import { CivitaiInsightsAiBriefCard } from './CivitaiInsightsAiBriefCard.tsx';
import { CivitaiCreatorJourneyPanel } from './CivitaiCreatorJourneyPanel.tsx';
import { getErrorMessage } from '../../shared/errorUtils.ts';

interface CivitaiInsightsTabProps {
  refreshToken: number;
  silentRefreshToken?: number;
}

const WINDOW_OPTIONS: Array<{ days: CivitaiDigestWindowDays; label: string }> = [
  { days: 7, label: '7d' },
  { days: 30, label: '30d' },
  { days: 90, label: '90d' },
  { days: 365, label: '1y' },
];

function fmtCompact(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toLocaleString();
}

/**
 * Deterministic "Stats for Nerds" Insights sub-tab inside the Civitai workspace.
 * Computes exact conversion ratios, tag lift, Buzz reach, and 48h download lift locally
 * from SQLite snapshots and exposes the exact compact JSON digest for Phase 2B LLM briefs.
 */
export const CivitaiInsightsTab: React.FC<CivitaiInsightsTabProps> = ({
  refreshToken,
  silentRefreshToken = 0,
}) => {
  const [windowDays, setWindowDays] = useState<CivitaiDigestWindowDays>(30);
  const [modelIdFilter, setModelIdFilter] = useState<string>('');
  const [data, setData] = useState<CivitaiAnalyticsDigestResponse | null>(null);
  const [allModelOptions, setAllModelOptions] = useState<Array<{ id: string; name: string }>>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);
  const [showCreatorJourney, setShowCreatorJourney] = useState(false);
  const [isSyncingJourney, setIsSyncingJourney] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadDigest = useCallback(
    async (silent = false) => {
      if (!silent) {
        setIsLoading((prev) => prev || data === null);
        setError(null);
      }
      try {
        const res = await api.getCivitaiAnalyticsDigest({
          days: windowDays,
          modelId: modelIdFilter || null,
        });
        setData(res);
        // Keep full model dropdown populated when unfiltered
        if (!modelIdFilter) {
          setAllModelOptions(res.models.map((m) => ({ id: m.civitaiModelId, name: m.name })));
        }
      } catch (err: unknown) {
        if (!silent) setError(getErrorMessage(err, 'Failed to compute analytics digest.'));
      } finally {
        if (!silent) setIsLoading(false);
      }
    },
    [windowDays, modelIdFilter]
  );

  useEffect(() => {
    void loadDigest(false);
  }, [loadDigest]);

  useEffect(() => {
    if (refreshToken > 0) void loadDigest(false);
  }, [refreshToken]);

  useEffect(() => {
    if (silentRefreshToken > 0) void loadDigest(true);
  }, [silentRefreshToken]);

  const rawJsonText = useMemo(() => (data ? JSON.stringify(data, null, 2) : ''), [data]);
  const approxTokens = useMemo(() => Math.round(rawJsonText.length / 4), [rawJsonText]);

  const handleCopyJson = async () => {
    if (!rawJsonText) return;
    try {
      await navigator.clipboard.writeText(rawJsonText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSyncJourney = async () => {
    if (isSyncingJourney) return;
    setIsSyncingJourney(true);
    try {
      await api.collectCivitaiTelemetryNow();
      await loadDigest(true);
    } catch {
      // swallow transient sync errors; telemetry status panel records details
    } finally {
      setIsSyncingJourney(false);
    }
  };

  const p = data?.portfolio;
  const cov = data?.dataCoverage;

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">Analytics Digest & Stats for Nerds</h2>
          <p className="text-xs text-zinc-400">
            Deterministic ratios, tag correlations & download lift computed locally from SQLite snapshots
            {cov && cov.historyDays > 0 ? ` · ${cov.historyDays}d history` : ''}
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
          {allModelOptions.length > 0 && (
            <select
              value={modelIdFilter}
              onChange={(e) => setModelIdFilter(e.target.value)}
              aria-label="Filter analytics by model"
              className="rounded-lg bg-zinc-900 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500 max-w-[200px]"
            >
              <option value="">All Models</option>
              {allModelOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => void loadDigest(false)}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-xs text-zinc-200 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* On-Demand Local LLM Performance Brief (Phase 2B) */}
      <CivitaiInsightsAiBriefCard
        windowDays={windowDays}
        modelIdFilter={modelIdFilter}
        modelNameFilter={
          modelIdFilter
            ? (allModelOptions.find((m) => m.id === modelIdFilter)?.name ?? `Model #${modelIdFilter}`)
            : null
        }
      />

      {/* Portfolio & Reach KPI Strip */}
      {p && (
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2.5">
          <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/70 p-3">
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <span>Account Downloads</span>
              <Download className="w-3.5 h-3.5 text-zinc-500" />
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2 tabular-nums">
              <span className="text-lg font-semibold text-zinc-100">{fmtCompact(p.downloads)}</span>
              {p.downloadsDelta !== null && p.downloadsDelta !== 0 && (
                <span className="text-[11px] font-medium text-emerald-400">
                  +{fmtCompact(p.downloadsDelta)}
                </span>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/70 p-3">
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <span>30d Generators</span>
              <Users className="w-3.5 h-3.5 text-zinc-500" />
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2 tabular-nums">
              {p.users30d === 0 && p.jobs30d === 0 && p.buzzCompWindow > 0 ? (
                <span
                  className="text-lg font-semibold text-zinc-500"
                  title="Civitai earnPotential returned 0 despite active Buzz compensation"
                >
                  —
                </span>
              ) : (
                <>
                  <span className="text-lg font-semibold text-zinc-100">
                    {fmtCompact(p.users30d)}
                  </span>
                  {p.jobs30d !== null && p.jobs30d > 0 && (
                    <span className="text-[11px] text-zinc-400">{fmtCompact(p.jobs30d)} jobs</span>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/70 p-3">
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <span>Gen Comp ({windowDays}d)</span>
              <Zap className="w-3.5 h-3.5 text-amber-400/80" />
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2 tabular-nums">
              <span className="text-lg font-semibold text-amber-300">
                {p.buzzCompWindow > 0 ? fmtCompact(p.buzzCompWindow) : '—'}
              </span>
              {p.avgJobCost !== null && p.avgJobCost > 0 && (
                <span className="text-[10px] text-zinc-400">~{p.avgJobCost} Buzz/job</span>
              )}
            </div>
          </div>

          <button
            type="button"
            aria-expanded={showCreatorJourney}
            onClick={() => setShowCreatorJourney((prev) => !prev)}
            title="Click to toggle Creator Score breakdown & milestones"
            className={`text-left rounded-xl border p-3 transition-colors cursor-pointer ${
              showCreatorJourney
                ? 'border-indigo-500/60 bg-indigo-950/25'
                : 'border-zinc-800/90 bg-zinc-900/70 hover:border-zinc-700'
            }`}
          >
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <span>Creator Score</span>
                {data?.creatorJourney?.currentTier && (
                  <span className="text-[10px] text-indigo-300 font-medium truncate">
                    · {data.creatorJourney.currentTier.name}
                  </span>
                )}
              </span>
              <span className="inline-flex items-center gap-1 shrink-0">
                <Trophy className="w-3.5 h-3.5 text-indigo-400/80" />
                {showCreatorJourney ? (
                  <ChevronDown className="w-3 h-3 text-indigo-300" />
                ) : (
                  <ChevronRight className="w-3 h-3 text-zinc-500" />
                )}
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2 tabular-nums">
              <span className="text-lg font-semibold text-zinc-100">{fmtCompact(p.creatorScore)}</span>
              {p.creatorScoreDelta !== null && p.creatorScoreDelta !== 0 && (
                <span
                  className={`text-[11px] font-medium ${
                    p.creatorScoreDelta > 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {p.creatorScoreDelta > 0 ? '+' : ''}
                  {fmtCompact(p.creatorScoreDelta)}
                </span>
              )}
            </div>
          </button>

          <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/70 p-3">
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <span>On-Site Gens</span>
              <Sparkles className="w-3.5 h-3.5 text-zinc-500" />
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2 tabular-nums">
              <span className="text-lg font-semibold text-zinc-100">{fmtCompact(p.generations)}</span>
              {p.generationsDelta !== null && p.generationsDelta !== 0 && (
                <span className="text-[11px] font-medium text-emerald-400">
                  +{fmtCompact(p.generationsDelta)}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Creator Score Breakdown & Milestones Panel */}
      {showCreatorJourney &&
        (data?.creatorJourney ? (
          <CivitaiCreatorJourneyPanel
            journey={data.creatorJourney}
            scoreDelta={p?.creatorScoreDelta ?? null}
            windowDays={data.windowDays}
            isSyncing={isSyncingJourney}
            onSyncJourney={() => void handleSyncJourney()}
            onClose={() => setShowCreatorJourney(false)}
          />
        ) : (
          <div className="rounded-xl border border-indigo-500/30 bg-zinc-900/80 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-400">
            <span>No Creator Score snapshot synced yet.</span>
            <button
              type="button"
              onClick={() => void handleSyncJourney()}
              disabled={isSyncingJourney}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${isSyncingJourney ? 'animate-spin' : ''}`} />
              <span>{isSyncingJourney ? 'Syncing…' : 'Sync Creator Score'}</span>
            </button>
          </div>
        ))}

      {data && (
        <>
          <CivitaiInsightsModelsTable models={data.models} windowDays={data.windowDays} />

          <CivitaiInsightsPostsPanel
            topPosts={data.topPosts}
            bottomPosts={data.bottomPosts}
            tagCorrelations={data.tagCorrelations}
            postToDownloadLift={data.postToDownloadLift}
            formatBreakdown={data.formatBreakdown}
          />

          {/* Collapsible Raw Digest JSON Inspector (exact payload for future Phase 2B LLM briefs) */}
          <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/55 overflow-hidden">
            <div
              role="button"
              tabIndex={0}
              onClick={() => setShowRawJson((v) => !v)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setShowRawJson((v) => !v);
                }
              }}
              className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-zinc-900/85 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0">
                {showRawJson ? (
                  <ChevronDown className="w-3.5 h-3.5 text-zinc-500" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-zinc-500" />
                )}
                <Code2 className="w-3.5 h-3.5 text-indigo-400" />
                <span className="text-xs font-medium text-zinc-200">Raw Analytics Digest JSON</span>
                <span className="text-[11px] text-zinc-500 tabular-nums">
                  ~{approxTokens.toLocaleString()} est. tokens · LLM-ready payload
                </span>
              </div>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleCopyJson();
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-zinc-950/70 border border-zinc-800 hover:border-zinc-700 text-[11px] text-zinc-300 cursor-pointer shrink-0"
              >
                {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copied ? 'Copied' : 'Copy JSON'}</span>
              </button>
            </div>

            {showRawJson && (
              <pre className="border-t border-zinc-800/80 p-3.5 text-[11px] font-mono text-zinc-300 bg-zinc-950/70 max-h-96 overflow-auto whitespace-pre-wrap break-words">
                {rawJsonText}
              </pre>
            )}
          </div>
        </>
      )}
    </div>
  );
};
