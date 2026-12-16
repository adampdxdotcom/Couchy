import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Layers,
  RefreshCw,
  Sparkles,
  Trophy,
  Users,
} from 'lucide-react';
import { api } from '../../api/client.ts';
import type {
  CivitaiCreatorGrowthResponse,
  CivitaiGrowthMetricKey,
  CivitaiPerformancePeriod,
} from '../../shared/civitaiPerformanceTypes.ts';
import { CivitaiGrowthChart, GROWTH_METRIC_META } from './CivitaiGrowthChart.tsx';
import { CivitaiGrowthModelOverlayBar } from './CivitaiGrowthModelOverlayBar.tsx';
import { CivitaiTelemetryCollectorCard } from './CivitaiTelemetryCollectorCard.tsx';
import { getErrorMessage } from '../../shared/errorUtils.ts';

interface CivitaiGrowthSectionProps {
  refreshToken: number;
  silentRefreshToken?: number;
}

function formatCompact(val: number): string {
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toLocaleString();
}

/**
 * Top-level Growth tab inside the Civitai workspace showing creator-wide trends
 * (leaderboard rank, followers, downloads, generations, total models) overlaid with
 * model release drop markers and up to 3 overlaid model download curves.
 */
export const CivitaiGrowthSection: React.FC<CivitaiGrowthSectionProps> = ({
  refreshToken,
  silentRefreshToken = 0,
}) => {
  const [period, setPeriod] = useState<CivitaiPerformancePeriod>('month');
  const [leaderboardKey, setLeaderboardKey] = useState<string | null>(null);
  const [overlayModelIds, setOverlayModelIds] = useState<string[]>([]);
  const [showReleaseMarkers, setShowReleaseMarkers] = useState<boolean>(true);
  const [visibleMetrics, setVisibleMetrics] = useState<Record<CivitaiGrowthMetricKey, boolean>>({
    leaderboard: true,
    followers: true,
    downloads: true,
    generations: false,
    totalModels: false,
  });

  const [data, setData] = useState<CivitaiCreatorGrowthResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadGrowth = useCallback(
    async (forceRefresh = false, options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (!silent) {
        if (forceRefresh) setIsRefreshing(true);
        else setIsLoading((prev) => prev || data === null);
        setError(null);
      }
      try {
        const res = await api.getCivitaiCreatorGrowth({
          period,
          leaderboardKey,
          overlayModelIds,
          refresh: forceRefresh,
        });
        setData(res);
        if (!leaderboardKey && res.selectedLeaderboardKey) {
          setLeaderboardKey(res.selectedLeaderboardKey);
        }
      } catch (err: unknown) {
        if (!silent) {
          setError(getErrorMessage(err, 'Failed to load Civitai growth analytics.'));
        }
      } finally {
        if (!silent) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [period, leaderboardKey, overlayModelIds]
  );

  useEffect(() => {
    void loadGrowth(false);
  }, [loadGrowth]);

  useEffect(() => {
    if (refreshToken > 0) {
      void loadGrowth(true);
    }
  }, [refreshToken]);

  useEffect(() => {
    if (silentRefreshToken > 0) {
      void loadGrowth(false, { silent: true });
    }
  }, [silentRefreshToken]);

  const toggleMetric = (key: CivitaiGrowthMetricKey) => {
    setVisibleMetrics((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      // Prevent turning off every metric when no model overlays are active
      const anyMetric = (Object.values(next) as boolean[]).some(Boolean);
      if (!anyMetric && overlayModelIds.length === 0) return prev;
      return next;
    });
  };

  const toggleOverlayModel = (civitaiId: string) => {
    setOverlayModelIds((prev) => {
      if (prev.includes(civitaiId)) {
        return prev.filter((id) => id !== civitaiId);
      }
      if (prev.length >= 3) return prev;
      return [...prev, civitaiId];
    });
  };

  const summary = data?.summary;

  const kpiCards: Array<{
    key: CivitaiGrowthMetricKey;
    label: string;
    value: string;
    deltaText: string | null;
    deltaPositive: boolean | null;
    sublabel?: string;
    Icon: React.FC<{ className?: string }>;
  }> = [
    {
      key: 'leaderboard',
      label: summary?.leaderboardTitle || 'Leaderboard',
      value: summary?.leaderboardPosition != null ? `#${summary.leaderboardPosition}` : '—',
      deltaText:
        summary?.leaderboardPeriodDelta != null && summary.leaderboardPeriodDelta !== 0
          ? `${summary.leaderboardPeriodDelta > 0 ? '▲' : '▼'} ${Math.abs(summary.leaderboardPeriodDelta)}`
          : null,
      deltaPositive:
        summary?.leaderboardPeriodDelta != null && summary.leaderboardPeriodDelta !== 0
          ? summary.leaderboardPeriodDelta > 0
          : null,
      sublabel: summary?.leaderboardDomain === 'civitai.red' ? 'civitai.red' : undefined,
      Icon: Trophy,
    },
    {
      key: 'followers',
      label: 'Followers',
      value: summary?.followers != null ? formatCompact(summary.followers) : '—',
      deltaText:
        summary?.followersPeriodDelta != null && summary.followersPeriodDelta !== 0
          ? `${summary.followersPeriodDelta > 0 ? '+' : ''}${formatCompact(summary.followersPeriodDelta)}`
          : null,
      deltaPositive:
        summary?.followersPeriodDelta != null && summary.followersPeriodDelta !== 0
          ? summary.followersPeriodDelta > 0
          : null,
      Icon: Users,
    },
    {
      key: 'downloads',
      label: 'Downloads',
      value: summary?.downloads != null ? formatCompact(summary.downloads) : '—',
      deltaText:
        summary?.downloadsPeriodDelta != null && summary.downloadsPeriodDelta > 0
          ? `+${formatCompact(summary.downloadsPeriodDelta)}`
          : null,
      deltaPositive: summary?.downloadsPeriodDelta != null && summary.downloadsPeriodDelta > 0 ? true : null,
      Icon: Download,
    },
    {
      key: 'generations',
      label: 'Generations',
      value: summary?.generations != null ? formatCompact(summary.generations) : '—',
      deltaText:
        summary?.generationsPeriodDelta != null && summary.generationsPeriodDelta > 0
          ? `+${formatCompact(summary.generationsPeriodDelta)}`
          : null,
      deltaPositive:
        summary?.generationsPeriodDelta != null && summary.generationsPeriodDelta > 0 ? true : null,
      Icon: Sparkles,
    },
    {
      key: 'totalModels',
      label: 'Total Models',
      value: summary?.totalModels != null ? summary.totalModels.toLocaleString() : '—',
      deltaText:
        summary?.totalModelsPeriodDelta != null && summary.totalModelsPeriodDelta !== 0
          ? `${summary.totalModelsPeriodDelta > 0 ? '+' : ''}${summary.totalModelsPeriodDelta}`
          : null,
      deltaPositive:
        summary?.totalModelsPeriodDelta != null && summary.totalModelsPeriodDelta !== 0
          ? summary.totalModelsPeriodDelta > 0
          : null,
      Icon: Layers,
    },
  ];

  return (
    <div className="space-y-4">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">Creator Growth &amp; Releases</h2>
          <p className="text-[11px] text-zinc-400">
            Track leaderboard placement, followers, downloads, generations, and total models
            alongside model drops.
          </p>
        </div>

        <button
          type="button"
          disabled={isRefreshing}
          onClick={() => void loadGrowth(true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-xs font-medium text-zinc-200 transition-colors cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          <span>{isRefreshing ? 'Syncing...' : 'Sync Stats'}</span>
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* 5 Interactive KPI Cards (clicking toggles that series on the chart) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2.5">
        {kpiCards.map(({ key, label, value, deltaText, deltaPositive, sublabel, Icon }) => {
          const active = visibleMetrics[key];
          const meta = GROWTH_METRIC_META[key];
          return (
            <button
              key={key}
              type="button"
              onClick={() => toggleMetric(key)}
              title={`Click to ${active ? 'hide' : 'show'} ${meta.label} on chart`}
              className={`rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                active
                  ? 'bg-zinc-900 border-zinc-700/90 hover:border-zinc-600'
                  : 'bg-zinc-900/50 border-zinc-800/70 opacity-65 hover:opacity-90'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5 text-[11px] text-zinc-400">
                <span className="inline-flex items-center gap-1.5 truncate">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${active ? meta.dotClass : 'bg-zinc-600'}`} />
                  <span className="truncate">{label}</span>
                </span>
                <Icon className="w-3.5 h-3.5 shrink-0 text-zinc-500" />
              </div>

              <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <span className="text-lg font-semibold text-zinc-100 tabular-nums">{value}</span>
                {deltaText && (
                  <span
                    className={`text-[11px] font-medium tabular-nums ${
                      deltaPositive === true
                        ? 'text-emerald-400'
                        : deltaPositive === false
                          ? 'text-rose-400'
                          : 'text-zinc-400'
                    }`}
                  >
                    {deltaText}
                  </span>
                )}
              </div>

              {sublabel && <div className="text-[10px] text-rose-300/80 mt-0.5">{sublabel}</div>}
            </button>
          );
        })}
      </div>

      {/* Main Overarching Growth + Drop Markers + Overlay Chart */}
      <CivitaiGrowthChart
        data={data}
        isLoading={isLoading}
        period={period}
        onChangePeriod={setPeriod}
        visibleMetrics={visibleMetrics}
        onToggleMetric={toggleMetric}
        selectedLeaderboardKey={leaderboardKey}
        onSelectLeaderboardKey={setLeaderboardKey}
        showReleaseMarkers={showReleaseMarkers}
        onToggleReleaseMarkers={() => setShowReleaseMarkers((v) => !v)}
        overlayModelIds={overlayModelIds}
        onToggleOverlayModel={toggleOverlayModel}
      />

      {/* Up to 3 Model Downloads Overlay Picker */}
      <CivitaiGrowthModelOverlayBar
        availableModels={data?.availableModels ?? []}
        overlayModelIds={overlayModelIds}
        onToggleOverlayModel={toggleOverlayModel}
        onClearOverlays={() => setOverlayModelIds([])}
      />

      {/* Compact collapsed-by-default background telemetry status */}
      <CivitaiTelemetryCollectorCard refreshToken={refreshToken + silentRefreshToken} />
    </div>
  );
};
