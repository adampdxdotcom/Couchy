import React, { useMemo, useState } from 'react';
import { Calendar, Download, ExternalLink, Plus, Search, X } from 'lucide-react';
import type { CivitaiGrowthAvailableModel } from '../../../shared/civitaiPerformanceTypes.ts';
import { OVERLAY_MODEL_COLORS } from './CivitaiGrowthChart.tsx';
import { useCivitaiRedDomain } from '../civitaiDomainPref.ts';

const MAX_OVERLAYS = 3;

interface CivitaiGrowthModelOverlayBarProps {
  availableModels: CivitaiGrowthAvailableModel[];
  overlayModelIds: string[];
  onToggleOverlayModel: (civitaiId: string) => void;
  onClearOverlays: () => void;
}

function formatCompact(val: number): string {
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toLocaleString();
}

function formatShortDate(iso: string | null): string {
  if (!iso) return 'Unknown date';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Unknown date';
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * Compact selector panel beneath the Growth chart allowing users to overlay
 * up to 3 models' download trends and inspect recent release dates at a glance.
 */
export const CivitaiGrowthModelOverlayBar: React.FC<CivitaiGrowthModelOverlayBarProps> = ({
  availableModels,
  overlayModelIds,
  onToggleOverlayModel,
  onClearOverlays,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();
  const [query, setQuery] = useState('');

  const modelById = useMemo(
    () => new Map(availableModels.map((m) => [m.civitaiId, m])),
    [availableModels]
  );

  // Sort picker newest drops first so correlating recent launches is effortless
  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...availableModels].sort((a, b) => {
      const aMs = a.publishedAt ? Date.parse(a.publishedAt) || 0 : 0;
      const bMs = b.publishedAt ? Date.parse(b.publishedAt) || 0 : 0;
      if (bMs !== aMs) return bMs - aMs;
      return b.downloadCount - a.downloadCount;
    });
    if (!q) return sorted;
    return sorted.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        (m.linkedCharacterName?.toLowerCase().includes(q) ?? false) ||
        m.civitaiId.includes(q)
    );
  }, [availableModels, query]);

  const atLimit = overlayModelIds.length >= MAX_OVERLAYS;

  return (
    <div className="rounded-xl bg-zinc-900 border border-zinc-800 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-zinc-100">
            Overlay Model Downloads ({overlayModelIds.length}/{MAX_OVERLAYS})
          </h3>
          <p className="text-[11px] text-zinc-400">
            Overlay up to 3 models&apos; download curves on the chart above to see how each release
            moved your account growth.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {overlayModelIds.length > 0 && (
            <button
              type="button"
              onClick={onClearOverlays}
              className="text-[11px] text-zinc-400 hover:text-zinc-200 px-2 py-1 rounded border border-zinc-800 bg-zinc-950/60 cursor-pointer"
            >
              Clear overlays
            </button>
          )}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter models..."
              className="w-44 bg-zinc-950 border border-zinc-800 rounded-lg pl-8 pr-2.5 py-1 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500/60"
            />
          </div>
        </div>
      </div>

      {/* Active Selected Overlays */}
      {overlayModelIds.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {overlayModelIds.map((id, idx) => {
            const model = modelById.get(id);
            const palette = OVERLAY_MODEL_COLORS[idx % OVERLAY_MODEL_COLORS.length];
            return (
              <div
                key={id}
                className={`inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs ${palette.chipClass}`}
              >
                <span className={`w-2 h-2 rounded-full shrink-0 ${palette.dotClass}`} />
                <span className="font-medium truncate max-w-[200px]">
                  {model?.name || `Model #${id}`}
                </span>
                {model?.publishedAt && (
                  <span className="text-[10px] opacity-75">
                    {formatShortDate(model.publishedAt)}
                  </span>
                )}
                {model && (
                  <a
                    href={resolveUrl(model.civitaiUrl)}
                    target="_blank"
                    rel="noreferrer"
                    title="Open on Civitai"
                    className="opacity-70 hover:opacity-100"
                  >
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => onToggleOverlayModel(id)}
                  aria-label={`Remove ${model?.name || id} overlay`}
                  className="opacity-75 hover:opacity-100 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Model Release Grid Picker */}
      {availableModels.length === 0 ? (
        <p className="text-[11px] text-zinc-500">
          No uploaded Civitai models found yet. Sync stats once your models are published.
        </p>
      ) : filteredModels.length === 0 ? (
        <p className="text-[11px] text-zinc-500">No models match &ldquo;{query}&rdquo;.</p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2 max-h-56 overflow-y-auto pr-1">
          {filteredModels.map((model) => {
            const activeIdx = overlayModelIds.indexOf(model.civitaiId);
            const isActive = activeIdx !== -1;
            const disabled = !isActive && atLimit;
            const palette = isActive
              ? OVERLAY_MODEL_COLORS[activeIdx % OVERLAY_MODEL_COLORS.length]
              : null;

            return (
              <button
                key={model.civitaiId}
                type="button"
                disabled={disabled}
                onClick={() => onToggleOverlayModel(model.civitaiId)}
                className={`flex items-center gap-2.5 p-2 rounded-lg border text-left transition-colors ${
                  isActive && palette
                    ? `${palette.chipClass} cursor-pointer`
                    : disabled
                      ? 'border-zinc-800/60 bg-zinc-950/30 text-zinc-600 cursor-not-allowed'
                      : 'border-zinc-800 bg-zinc-950/70 hover:border-zinc-700 text-zinc-200 cursor-pointer'
                }`}
              >
                {model.previewUrl ? (
                  <img
                    src={model.previewUrl}
                    alt=""
                    className="w-9 h-9 rounded object-cover shrink-0 bg-zinc-800"
                    loading="lazy"
                  />
                ) : (
                  <div className="w-9 h-9 rounded bg-zinc-800 shrink-0 flex items-center justify-center text-[10px] text-zinc-500">
                    {model.type.slice(0, 4)}
                  </div>
                )}

                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium truncate">{model.name}</div>
                  <div className="flex items-center gap-2 text-[10px] text-zinc-400 mt-0.5">
                    <span className="inline-flex items-center gap-1 truncate">
                      <Calendar className="w-2.5 h-2.5 shrink-0" />
                      {formatShortDate(model.publishedAt)}
                    </span>
                    <span className="inline-flex items-center gap-0.5 shrink-0">
                      <Download className="w-2.5 h-2.5" />
                      {formatCompact(model.downloadCount)}
                    </span>
                  </div>
                </div>

                <div className="shrink-0">
                  {isActive && palette ? (
                    <span className={`block w-2.5 h-2.5 rounded-full ${palette.dotClass}`} />
                  ) : (
                    <Plus className="w-3.5 h-3.5 text-zinc-500" />
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
