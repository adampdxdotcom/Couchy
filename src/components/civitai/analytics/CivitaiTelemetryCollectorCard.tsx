import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Database, Eye, RefreshCw } from 'lucide-react';
import { api } from '../../../api/client.ts';
import type {
  CivitaiTelemetrySourceHealth,
  CivitaiTelemetryStatusResponse,
} from '../../../shared/civitaiPerformanceTypes.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

interface CivitaiTelemetryCollectorCardProps {
  refreshToken?: number;
}

function formatShortTime(iso: string | null): string {
  if (!iso) return 'Never';
  const normalized = iso.includes('T') ? (iso.endsWith('Z') ? iso : `${iso}Z`) : `${iso.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return iso.slice(0, 10);
  const diffMin = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function statusDotClass(status: CivitaiTelemetrySourceHealth): string {
  if (status === 'active') return 'bg-emerald-400';
  if (status === 'gated') return 'bg-amber-400';
  if (status === 'error') return 'bg-rose-400';
  return 'bg-zinc-500';
}

function statusLabel(status: CivitaiTelemetrySourceHealth): string {
  if (status === 'active') return 'Active';
  if (status === 'gated') return 'Gated';
  if (status === 'error') return 'Retry';
  return 'Pending';
}

/**
 * Compact, collapsed-by-default background telemetry status panel inside the Civitai Growth tab
 * so users can verify local snapshot collection and trigger an immediate sync.
 */
export const CivitaiTelemetryCollectorCard: React.FC<CivitaiTelemetryCollectorCardProps> = ({
  refreshToken = 0,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [data, setData] = useState<CivitaiTelemetryStatusResponse | null>(null);
  const [isCollecting, setIsCollecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await api.getCivitaiTelemetryStatus();
      setData(res);
    } catch {
      // Keep quiet on initial load failure
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus, refreshToken]);

  const handleCollectNow = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isCollecting) return;
    setIsCollecting(true);
    setError(null);
    try {
      const res = await api.collectCivitaiTelemetryNow();
      setData(res.status);
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Collection failed.'));
    } finally {
      setIsCollecting(false);
    }
  };

  const activeCount = data ? data.sources.filter((s) => s.status === 'active').length : 0;
  const totalSources = data ? data.sources.length : 0;
  const h = data?.highlights;

  return (
    <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/60 overflow-hidden">
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-zinc-900/90 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
          )}
          <Database className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          <span className="text-xs font-medium text-zinc-200 truncate">
            Background Data Collector
          </span>
          {data && (
            <span className="text-[11px] text-zinc-400 tabular-nums truncate">
              {data.totalRows.toLocaleString()} snapshots · {activeCount}/{totalSources} sources
            </span>
          )}
          {data?.viewsEndpointActive && (
            <span className="inline-flex items-center gap-1 text-[10px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-1.5 py-0.5 rounded">
              <Eye className="w-3 h-3" />
              <span>Views Live</span>
            </span>
          )}
        </div>

        <button
          type="button"
          disabled={isCollecting || !data?.hasCivitaiKey}
          onClick={handleCollectNow}
          title="Run an immediate sweep across all Civitai telemetry collectors"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-zinc-950/70 border border-zinc-800 hover:border-zinc-700 text-[11px] font-medium text-zinc-300 hover:text-zinc-100 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
        >
          <RefreshCw className={`w-3 h-3 ${isCollecting ? 'animate-spin' : ''}`} />
          <span>{isCollecting ? 'Collecting...' : 'Collect Now'}</span>
        </button>
      </div>

      {expanded && data && (
        <div className="border-t border-zinc-800/80 px-3.5 py-3 space-y-3 bg-zinc-950/35">
          {error && <p className="text-[11px] text-rose-300">{error}</p>}

          {/* Quick highlight strip for newly banked metrics */}
          {h && (
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-400">
              <span>
                Tracked Posts: <strong className="text-zinc-200 tabular-nums">{h.trackedPosts}</strong>
              </span>
              <span>
                Tracked Versions:{' '}
                <strong className="text-zinc-200 tabular-nums">{h.trackedVersions}</strong>
              </span>
              {h.users30d !== null && (
                <span>
                  30d Generators:{' '}
                  <strong className="text-zinc-200 tabular-nums">{h.users30d.toLocaleString()}</strong>
                </span>
              )}
              {h.jobs30d !== null && (
                <span>
                  30d Jobs:{' '}
                  <strong className="text-zinc-200 tabular-nums">{h.jobs30d.toLocaleString()}</strong>
                </span>
              )}
              {h.buzzCompTotal30d > 0 && (
                <span>
                  30d Gen Comp:{' '}
                  <strong className="text-amber-300 tabular-nums">
                    {h.buzzCompTotal30d.toLocaleString()} Buzz
                  </strong>
                </span>
              )}
              {h.creatorScore !== null && (
                <span>
                  Creator Score:{' '}
                  <strong className="text-indigo-300 tabular-nums">
                    {h.creatorScore.toLocaleString()}
                  </strong>
                </span>
              )}
              {h.trackedViewEntities > 0 && (
                <span>
                  Items w/ Views:{' '}
                  <strong className="text-emerald-300 tabular-nums">{h.trackedViewEntities}</strong>
                </span>
              )}
            </div>
          )}

          {/* Per-source collector table */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
            {data.sources.map((src) => (
              <div
                key={src.key}
                title={src.note || src.description}
                className="rounded-lg border border-zinc-800/80 bg-zinc-900/70 px-2.5 py-2 flex flex-col gap-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-200 truncate">
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass(src.status)}`} />
                    <span className="truncate">{src.label}</span>
                  </span>
                  <span className="text-[10px] text-zinc-400 shrink-0">
                    {statusLabel(src.status)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-400 tabular-nums">
                  <span>{src.rowCount.toLocaleString()} rows</span>
                  <span>Last: {formatShortTime(src.lastCapturedAt || src.lastAttemptAt)}</span>
                </div>
                {src.note && (
                  <p className="text-[10px] text-zinc-500 truncate">{src.note}</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
