import React from 'react';
import { ArrowUpRight, Eye, Heart, MessageSquare, Sparkles, Tag, TrendingUp } from 'lucide-react';
import type {
  CivitaiDigestFormatBreakdown,
  CivitaiDigestPostLiftEvent,
  CivitaiDigestPostSummary,
  CivitaiDigestTagCorrelation,
} from '../../../shared/civitaiAnalyticsDigestTypes.ts';
import { useCivitaiRedDomain } from '../civitaiDomainPref.ts';

interface CivitaiInsightsPostsPanelProps {
  topPosts: CivitaiDigestPostSummary[];
  bottomPosts: CivitaiDigestPostSummary[];
  tagCorrelations: CivitaiDigestTagCorrelation[];
  postToDownloadLift: {
    sampleCount: number;
    excludedLaunchDecayCount: number;
    avgLiftPercent: number | null;
    events: CivitaiDigestPostLiftEvent[];
  };
  formatBreakdown: CivitaiDigestFormatBreakdown;
}

/**
 * Displays deterministic photo analytics: top/bottom posts, visual tag lift vs. baseline,
 * domain/stack/showcase/day-of-week per-image comparisons, and 48-hour photo-to-model download lift.
 */
export const CivitaiInsightsPostsPanel: React.FC<CivitaiInsightsPostsPanelProps> = ({
  topPosts,
  bottomPosts,
  tagCorrelations,
  postToDownloadLift,
  formatBreakdown,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();
  const maxDayAvg = Math.max(1, ...formatBreakdown.byDayOfWeek.map((d) => d.avgReactionsPerImage));

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
      {/* 1. Top vs. Lower-Performing Posts */}
      <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/70 overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-800/80 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Heart className="w-3.5 h-3.5 text-rose-400" />
            <h3 className="text-xs font-semibold text-zinc-100">Top Performing Posts</h3>
          </div>
          <span className="text-[11px] text-zinc-400 tabular-nums">
            Avg {formatBreakdown.overallAvgReactionsPerImage}/img · {formatBreakdown.overallAvgReactions}/post
          </span>
        </div>

        {topPosts.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-zinc-500">
            No published Civitai posts synced yet.
          </div>
        ) : (
          <div className="divide-y divide-zinc-800/60">
            {topPosts.slice(0, 6).map((p) => (
              <div key={p.postId} className="px-3.5 py-2.5 flex items-center gap-3">
                {p.thumbnailUrl ? (
                  <img
                    src={p.thumbnailUrl}
                    alt={p.title || `Post #${p.postId}`}
                    className="w-10 h-10 rounded-md object-cover bg-zinc-950 border border-zinc-800 shrink-0"
                    loading="lazy"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-md bg-zinc-950 border border-zinc-800 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <a
                      href={resolveUrl(p.publishedUrl)}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs font-medium text-zinc-200 hover:text-indigo-300 truncate inline-flex items-center gap-1"
                    >
                      <span className="truncate">{p.title || `Post #${p.postId}`}</span>
                      <ArrowUpRight className="w-3 h-3 shrink-0 opacity-60" />
                    </a>
                    {p.imageCount > 1 && (
                      <span className="text-[10px] text-zinc-400 shrink-0">({p.imageCount} img)</span>
                    )}
                    {p.isModelShowcase && (
                      <span className="text-[9px] uppercase tracking-wider px-1 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/25 shrink-0">
                        Showcase
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-zinc-400 mt-0.5 tabular-nums">
                    <span className="text-rose-300 font-medium">
                      {p.reactionCount} reactions
                      {p.imageCount > 1 ? ` (${p.reactionsPerImage}/img)` : ''}
                    </span>
                    {p.commentCount > 0 && (
                      <span className="inline-flex items-center gap-0.5">
                        <MessageSquare className="w-2.5 h-2.5" />
                        {p.commentCount}
                      </span>
                    )}
                    {p.viewsAll !== null && (
                      <span className="inline-flex items-center gap-0.5 text-emerald-300">
                        <Eye className="w-2.5 h-2.5" />
                        {p.viewsAll.toLocaleString()}
                        {p.engagementRate !== null && ` (${(p.engagementRate * 100).toFixed(1)}%)`}
                      </span>
                    )}
                    <span className="text-zinc-500">{p.domain}</span>
                  </div>
                </div>
              </div>
            ))}
            {bottomPosts.length > 0 && (
              <div className="px-3.5 py-2 bg-zinc-950/40 text-[10px] text-zinc-500">
                Lowest synced posts avg:{' '}
                <span className="text-zinc-300 tabular-nums">
                  {(
                    bottomPosts.reduce((s, p) => s + p.reactionCount, 0) / bottomPosts.length
                  ).toFixed(1)}{' '}
                  reactions
                </span>{' '}
                (n={bottomPosts.length})
              </div>
            )}
          </div>
        )}
      </div>

      {/* 2. Visual Tag Correlations */}
      <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/70 overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-800/80 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Tag className="w-3.5 h-3.5 text-indigo-400" />
            <h3 className="text-xs font-semibold text-zinc-100">Visual Tag Resonance</h3>
          </div>
          <span className="text-[11px] text-zinc-400">Tags in ≥ 2 published posts</span>
        </div>

        {tagCorrelations.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-zinc-500">
            Not enough visually-tagged published posts yet (needs ≥ 2 posts sharing a WD-ViT tag).
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-zinc-800/80 text-[10px] uppercase tracking-wider text-zinc-400 bg-zinc-950/40">
                  <th className="py-2 px-3 font-medium">Tag</th>
                  <th className="py-2 px-2 font-medium text-right">Posts</th>
                  <th className="py-2 px-2 font-medium text-right">React/Img</th>
                  <th className="py-2 px-3 font-medium text-right">vs Baseline</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {tagCorrelations.slice(0, 10).map((t) => (
                  <tr key={t.tag} className="hover:bg-zinc-800/30">
                    <td className="py-1.5 px-3 text-zinc-200 font-mono text-[11px]">{t.tag}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums text-zinc-400">
                      {t.postCount}
                    </td>
                    <td className="py-1.5 px-2 text-right tabular-nums text-zinc-200">
                      {t.avgReactionsPerImage.toFixed(1)}
                    </td>
                    <td className="py-1.5 px-3 text-right tabular-nums">
                      <span
                        className={
                          t.baselineMultiple >= 1.15
                            ? 'text-emerald-400'
                            : t.baselineMultiple <= 0.85
                              ? 'text-rose-400'
                              : 'text-zinc-400'
                        }
                      >
                        {t.baselineMultiple.toFixed(2)}×
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 3. Format & Posting Day Breakdown (normalized per-image) */}
      <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/70 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-3.5 h-3.5 text-sky-400" />
            <h3 className="text-xs font-semibold text-zinc-100">Format & Timing Split</h3>
          </div>
          <span className="text-[10px] text-zinc-400">Normalized per image</span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {[
            ...formatBreakdown.byDomain,
            ...formatBreakdown.byStackType,
            ...formatBreakdown.byPostType,
          ].map((g) => (
            <div
              key={g.key}
              className="rounded-lg border border-zinc-800/80 bg-zinc-950/50 px-2.5 py-2"
            >
              <div className="text-[10px] text-zinc-400 truncate">{g.label}</div>
              <div className="mt-1 flex items-baseline justify-between gap-1.5 tabular-nums">
                <span className="text-sm font-semibold text-zinc-100">
                  {g.avgReactionsPerImage}
                  <span className="text-[10px] font-normal text-zinc-400">/img</span>
                </span>
                <span className="text-[10px] text-zinc-500">n={g.postCount}</span>
              </div>
              <div className="text-[10px] text-zinc-500 tabular-nums">
                {g.avgReactions}/post · {g.avgImageCount} img avg
              </div>
            </div>
          ))}
        </div>

        {formatBreakdown.byDayOfWeek.length > 0 && (
          <div className="pt-1 space-y-1.5">
            <div className="text-[10px] uppercase tracking-wider text-zinc-400">
              Avg Reactions / Image by Day (UTC)
            </div>
            <div className="grid grid-cols-7 gap-1.5">
              {formatBreakdown.byDayOfWeek.map((d) => {
                const pct = Math.max(8, Math.round((d.avgReactionsPerImage / maxDayAvg) * 100));
                return (
                  <div
                    key={d.key}
                    title={`${d.label}: ${d.avgReactionsPerImage}/img (${d.avgReactions}/post, n=${d.postCount})`}
                    className="flex flex-col items-center gap-1"
                  >
                    <div className="h-12 w-full rounded bg-zinc-950/70 border border-zinc-800/70 flex items-end p-0.5">
                      <div
                        className="w-full rounded-sm bg-indigo-500/70"
                        style={{ height: `${pct}%` }}
                      />
                    </div>
                    <span className="text-[10px] text-zinc-400">{d.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* 4. 48h Photo -> Model Download Lift */}
      <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/70 overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-800/80 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
            <h3 className="text-xs font-semibold text-zinc-100">48h Photo → Model Download Lift</h3>
          </div>
          {postToDownloadLift.avgLiftPercent !== null && (
            <span
              className={`text-[11px] font-medium tabular-nums ${
                postToDownloadLift.avgLiftPercent >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              Avg {postToDownloadLift.avgLiftPercent >= 0 ? '+' : ''}
              {postToDownloadLift.avgLiftPercent}% (n={postToDownloadLift.sampleCount})
            </span>
          )}
        </div>

        {postToDownloadLift.events.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-zinc-500 space-y-1">
            <div>
              Requires model snapshots before and 48h after linked photo posts on models past their
              initial 7-day launch window.
            </div>
            {postToDownloadLift.excludedLaunchDecayCount > 0 && (
              <div className="text-[11px] text-zinc-400">
                Skipped {postToDownloadLift.excludedLaunchDecayCount} post
                {postToDownloadLift.excludedLaunchDecayCount === 1 ? '' : 's'} within 7d of model
                launch to prevent launch-decay distortion.
              </div>
            )}
          </div>
        ) : (
          <div className="divide-y divide-zinc-800/60">
            {postToDownloadLift.events.slice(0, 6).map((ev) => (
              <div
                key={`${ev.postId}-${ev.civitaiModelId}`}
                className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="text-zinc-200 font-medium truncate">
                    {ev.modelName}{' '}
                    <span className="text-zinc-500 font-normal">
                      ← {ev.postTitle || `Post #${ev.postId}`}
                    </span>
                  </div>
                  <div className="text-[10px] text-zinc-400 tabular-nums">
                    {ev.baselineDailyDownloads}/day → {ev.post48hDailyDownloads}/day ·{' '}
                    {ev.postReactions} reactions
                  </div>
                </div>
                <span
                  className={`text-xs font-semibold tabular-nums shrink-0 ${
                    ev.liftPercent === null
                      ? 'text-zinc-500'
                      : ev.liftPercent >= 0
                        ? 'text-emerald-400'
                        : 'text-rose-400'
                  }`}
                >
                  {ev.liftPercent === null
                    ? '—'
                    : `${ev.liftPercent >= 0 ? '+' : ''}${ev.liftPercent}%`}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
