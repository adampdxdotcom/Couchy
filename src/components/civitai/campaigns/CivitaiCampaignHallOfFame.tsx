import React, { useState } from 'react';
import { Award, ChevronDown, ChevronUp, ExternalLink, Trash2 } from 'lucide-react';
import type { CivitaiCampaignRecord } from '../../../shared/civitaiCampaignTypes.ts';
import {
  formatCampaignDelta,
  formatCampaignMetricValue,
  formatShortDate,
  getArchetypeLabel,
  getArchiveStatusMeta,
  getSafeExternalUrl,
} from './campaignUiHelpers.ts';

interface CivitaiCampaignHallOfFameProps {
  archived: CivitaiCampaignRecord[];
  isBusy?: boolean;
  onDelete: (id: number) => Promise<void>;
}

/**
 * Hall of Fame trophy archive displaying completed, overdrive-cleared, and ended
 * campaigns alongside their MVP post summary and LLM After-Action Debrief.
 */
export const CivitaiCampaignHallOfFame: React.FC<CivitaiCampaignHallOfFameProps> = ({
  archived,
  isBusy = false,
  onDelete,
}) => {
  const [expandedId, setExpandedId] = useState<number | null>(archived[0]?.id ?? null);

  if (archived.length === 0) {
    return null;
  }

  return (
    <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Award className="w-4 h-4 text-amber-400" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
            Hall of Fame
          </h3>
          <span className="text-[11px] font-mono tabular-nums text-zinc-500">
            {archived.length} {archived.length === 1 ? 'campaign' : 'campaigns'}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {archived.map((item) => {
          const statusMeta = getArchiveStatusMeta(item.status);
          const isExpanded = expandedId === item.id;
          const mvpUrl = getSafeExternalUrl(item.mvpSummary?.topPostUrl);
          const questsDone = item.quests.filter((q) => q.completed).length;

          return (
            <article
              key={item.id}
              className="rounded-lg bg-zinc-950/70 border border-zinc-800/80 p-3.5 space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                    <span className={`font-semibold ${statusMeta.textClass}`}>
                      {statusMeta.label}
                    </span>
                    <span className="text-zinc-600">·</span>
                    <span className="text-zinc-400">
                      {item.slot === 'primary' ? 'Primary' : 'Side Quest'}
                    </span>
                    <span className="text-zinc-600">·</span>
                    <span className="text-zinc-500">{getArchetypeLabel(item.archetype)}</span>
                  </div>
                  <h4 className="text-xs font-semibold text-zinc-100 truncate">{item.title}</h4>
                  <div className="text-[11px] text-zinc-500 font-mono tabular-nums">
                    {formatShortDate(item.startsAt)} – {formatShortDate(item.completedAt ?? item.endsAt)} ·{' '}
                    Quests {questsDone}/{item.quests.length}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void onDelete(item.id)}
                  title="Remove from archive"
                  aria-label="Remove campaign from archive"
                  className="p-1 text-zinc-600 hover:text-rose-400 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Outcome Result Strip */}
              <div className="flex flex-wrap items-baseline justify-between gap-2 pt-1 border-t border-zinc-800/70 font-mono tabular-nums text-xs">
                <div className="text-zinc-300">
                  {formatCampaignMetricValue(item.baselineValue, item.metricKind)} →{' '}
                  <span className="font-semibold text-zinc-100">
                    {formatCampaignMetricValue(item.currentValue, item.metricKind, item.unitLabel)}
                  </span>
                  <span className="text-[11px] text-zinc-500 ml-1.5">
                    (Goal {formatCampaignMetricValue(item.targetValue, item.metricKind)})
                  </span>
                </div>
                <span className={`text-[11px] font-semibold ${statusMeta.textClass}`}>
                  {formatCampaignDelta(item)} · {item.progressPct}%
                </span>
              </div>

              {/* MVP Telemetry Line */}
              {item.mvpSummary && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                  <span className="font-mono tabular-nums">
                    {item.mvpSummary.postsPublishedInWindow} posts ·{' '}
                    {item.mvpSummary.totalReactionsInWindow.toLocaleString()} reactions
                  </span>
                  {mvpUrl && item.mvpSummary.topPostReactions > 0 && (
                    <a
                      href={mvpUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300"
                    >
                      <span>MVP Post ({item.mvpSummary.topPostReactions.toLocaleString()} rx)</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              )}

              {/* Collapsible After-Action Debrief */}
              {item.debrief && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setExpandedId(isExpanded ? null : item.id)}
                    className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
                  >
                    {isExpanded ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                    <span>After-Action Debrief</span>
                  </button>

                  {isExpanded && (
                    <div className="mt-2 rounded-lg bg-zinc-900/90 border border-zinc-800 p-2.5 space-y-1.5 text-[11px]">
                      <div className="font-medium text-zinc-200">{item.debrief.headline}</div>
                      <ul className="list-disc pl-4 space-y-1 text-zinc-400">
                        {item.debrief.takeaways.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                      {item.debrief.nextStepHint && (
                        <div className="text-indigo-300 pt-0.5">
                          Next run idea: {item.debrief.nextStepHint}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
};
