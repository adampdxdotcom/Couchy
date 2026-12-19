import React, { useState } from 'react';
import { Award, Lock, RefreshCw, Sparkles, Trophy, X } from 'lucide-react';
import type {
  CivitaiCreatorJourneyDigest,
  CivitaiCreatorScoreBreakdown,
} from '../../../shared/civitaiCreatorJourneyTypes.ts';
import type { CivitaiDigestWindowDays } from '../../../shared/civitaiAnalyticsDigestTypes.ts';

interface CivitaiCreatorJourneyPanelProps {
  journey: CivitaiCreatorJourneyDigest;
  scoreDelta: number | null;
  windowDays: CivitaiDigestWindowDays;
  isSyncing: boolean;
  onSyncJourney: () => void;
  onClose: () => void;
}

const CREATOR_PROGRAM_GATE = 40_000;

const CORE_CATEGORIES: Array<{
  key: keyof CivitaiCreatorScoreBreakdown;
  label: string;
  barClass: string;
  dotClass: string;
}> = [
  { key: 'models', label: 'Models', barClass: 'bg-indigo-500', dotClass: 'bg-indigo-400' },
  { key: 'images', label: 'Images', barClass: 'bg-emerald-500', dotClass: 'bg-emerald-400' },
  { key: 'articles', label: 'Articles', barClass: 'bg-amber-400', dotClass: 'bg-amber-400' },
  { key: 'users', label: 'Community / Users', barClass: 'bg-sky-400', dotClass: 'bg-sky-400' },
];

const EXTRA_CATEGORIES: Array<{
  key: keyof CivitaiCreatorScoreBreakdown;
  label: string;
  isPenalty?: boolean;
}> = [
  { key: 'staffAwarded', label: 'Staff Awarded' },
  { key: 'reportsActioned', label: 'Reports Actioned' },
  { key: 'reportsAgainst', label: 'Reports Against', isPenalty: true },
];

const TRACK_META: Record<string, { label: string; dotClass: string }> = {
  create: { label: 'Create', dotClass: 'bg-emerald-400' },
  reach: { label: 'Reach', dotClass: 'bg-amber-400' },
  earn: { label: 'Earn', dotClass: 'bg-violet-400' },
  community: { label: 'Community', dotClass: 'bg-sky-400' },
  compete: { label: 'Compete', dotClass: 'bg-rose-400' },
  score: { label: 'Score', dotClass: 'bg-indigo-400' },
  hidden: { label: 'Special', dotClass: 'bg-purple-400' },
};

function fmtCompact(val: number): string {
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toLocaleString();
}

function fmtShortDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * Collapsible Creator Score breakdown, tier ladder, unlock gates, and milestone tracker
 * anchored to the Creator Score KPI card inside the Civitai Insights tab.
 */
export const CivitaiCreatorJourneyPanel: React.FC<CivitaiCreatorJourneyPanelProps> = ({
  journey,
  scoreDelta,
  windowDays,
  isSyncing,
  onSyncJourney,
  onClose,
}) => {
  const [milestoneTab, setMilestoneTab] = useState<'next' | 'earned'>('next');

  const breakdown = journey.breakdown;
  const positivePool = breakdown
    ? CORE_CATEGORIES.reduce((sum, cat) => sum + Math.max(0, breakdown[cat.key]), 0)
    : 0;

  const extraRows = breakdown
    ? EXTRA_CATEGORIES.filter((cat) => breakdown[cat.key] !== 0)
    : [];

  // Progress bar math from current tier floor to next tier threshold
  const tierFloor = journey.currentTier?.threshold ?? 0;
  const nextThreshold = journey.nextTier?.threshold ?? null;
  const tierProgressPct =
    nextThreshold && nextThreshold > tierFloor
      ? Math.min(100, Math.max(0, Math.round(((journey.totalScore - tierFloor) / (nextThreshold - tierFloor)) * 100)))
      : 100;

  const belowGate = journey.totalScore < CREATOR_PROGRAM_GATE;
  const gateProgressPct = Math.min(100, Math.round((journey.totalScore / CREATOR_PROGRAM_GATE) * 100));

  return (
    <div className="rounded-xl border border-indigo-500/30 bg-zinc-900/80 overflow-hidden">
      {/* Top Header & Tier Progress */}
      <div className="px-4 py-3 border-b border-zinc-800/80 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Trophy className="w-4 h-4 text-indigo-400 shrink-0" />
            <h3 className="text-xs font-semibold text-zinc-100">Creator Score Breakdown & Milestones</h3>
            {journey.currentTier && (
              <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-zinc-200">
                {journey.currentTier.name}
              </span>
            )}
            <span className="text-xs font-mono tabular-nums text-zinc-300">
              {journey.totalScore.toLocaleString()} pts
            </span>
            {scoreDelta !== null && scoreDelta !== 0 && (
              <span
                className={`text-[11px] font-medium tabular-nums ${
                  scoreDelta > 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {scoreDelta > 0 ? '+' : ''}
                {scoreDelta.toLocaleString()} ({windowDays}d)
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onSyncJourney}
              disabled={isSyncing}
              title="Fetch latest Creator Score breakdown and milestones from Civitai"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-950/80 border border-zinc-800 hover:border-zinc-700 text-[11px] text-zinc-300 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
              <span>{isSyncing ? 'Syncing…' : 'Sync'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Collapse Creator Score breakdown"
              className="p-1 rounded-md text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/80 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Tier Ladder & 40K Creator Program Gate */}
        {(journey.nextTier || belowGate) && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-0.5">
            {journey.nextTier && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] text-zinc-400 tabular-nums">
                  <span>
                    Next tier:{' '}
                    <span className="text-zinc-200 font-medium">{journey.nextTier.name}</span>{' '}
                    ({fmtCompact(journey.nextTier.threshold)})
                  </span>
                  <span>
                    {Math.max(0, journey.nextTier.threshold - journey.totalScore).toLocaleString()} pts to go
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-indigo-500 transition-all"
                    style={{ width: `${tierProgressPct}%` }}
                  />
                </div>
              </div>
            )}

            {belowGate && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] text-zinc-400 tabular-nums">
                  <span>
                    Creator Program Gate{' '}
                    <span className="text-zinc-200 font-medium">40K</span>
                  </span>
                  <span>
                    {gateProgressPct}% · {(CREATOR_PROGRAM_GATE - journey.totalScore).toLocaleString()} left
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-amber-400/90 transition-all"
                    style={{ width: `${gateProgressPct}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* Next Score Unlocks */}
        {journey.nextUnlocks.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400 pt-0.5">
            <Sparkles className="w-3 h-3 text-amber-400 shrink-0" />
            <span>
              Next unlock at{' '}
              <span className="text-zinc-200 font-mono tabular-nums">
                {journey.nextUnlocks[0].minScore.toLocaleString()}
              </span>
              :
            </span>
            <span className="text-zinc-300">
              {journey.nextUnlocks.map((u) => u.label).join(' · ')}
            </span>
          </div>
        )}
      </div>

      {/* Main 2-Column Body */}
      <div className="p-4 grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Left: Score Category Breakdown */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
              Score Breakdown
            </span>
            {journey.breakdownDelta && (
              <span className="text-[10px] text-zinc-500">{windowDays}d change</span>
            )}
          </div>

          {breakdown ? (
            <>
              {/* Proportional Stacked Bar */}
              {positivePool > 0 && (
                <div className="h-2 rounded-full bg-zinc-800 overflow-hidden flex">
                  {CORE_CATEGORIES.map((cat) => {
                    const val = Math.max(0, breakdown[cat.key]);
                    const pct = (val / positivePool) * 100;
                    if (pct <= 0) return null;
                    return (
                      <div
                        key={cat.key}
                        className={`${cat.barClass} h-full`}
                        style={{ width: `${pct}%` }}
                        title={`${cat.label}: ${val.toLocaleString()} (${pct.toFixed(1)}%)`}
                      />
                    );
                  })}
                </div>
              )}

              <div className="space-y-1.5">
                {CORE_CATEGORIES.map((cat) => {
                  const val = breakdown[cat.key];
                  const sharePct = positivePool > 0 ? Math.round((Math.max(0, val) / positivePool) * 100) : 0;
                  const delta = journey.breakdownDelta?.[cat.key] ?? null;
                  return (
                    <div
                      key={cat.key}
                      className="flex items-center justify-between gap-2 text-xs py-1 px-2 rounded-lg bg-zinc-950/50 border border-zinc-800/60"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${cat.dotClass}`} />
                        <span className="text-zinc-300 truncate">{cat.label}</span>
                      </div>
                      <div className="flex items-center gap-2.5 tabular-nums shrink-0">
                        <span className="text-[11px] text-zinc-500">{sharePct}%</span>
                        <span className="font-mono font-medium text-zinc-100">
                          {val.toLocaleString()}
                        </span>
                        {delta !== null && delta !== 0 && (
                          <span
                            className={`text-[11px] font-mono min-w-[42px] text-right ${
                              delta > 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {delta > 0 ? '+' : ''}
                            {fmtCompact(delta)}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}

                {extraRows.map((cat) => {
                  const val = breakdown[cat.key];
                  const delta = journey.breakdownDelta?.[cat.key] ?? null;
                  return (
                    <div
                      key={cat.key}
                      className={`flex items-center justify-between gap-2 text-xs py-1 px-2 rounded-lg border ${
                        cat.isPenalty
                          ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                          : 'bg-zinc-950/50 border-zinc-800/60 text-zinc-300'
                      }`}
                    >
                      <span className="truncate">{cat.label}</span>
                      <div className="flex items-center gap-2.5 tabular-nums shrink-0">
                        <span className="font-mono font-medium">{val.toLocaleString()}</span>
                        {delta !== null && delta !== 0 && (
                          <span
                            className={`text-[11px] font-mono ${
                              delta > 0 && !cat.isPenalty ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {delta > 0 ? '+' : ''}
                            {fmtCompact(delta)}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3 text-xs text-zinc-400">
              No category breakdown recorded yet. Click <span className="text-zinc-200">Sync</span> to pull your latest Civitai Creator Score details.
            </div>
          )}
        </div>

        {/* Right: Milestones (Next Up vs Earned) */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
              Milestones
            </span>
            <div className="inline-flex rounded-md bg-zinc-950 border border-zinc-800 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setMilestoneTab('next')}
                className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                  milestoneTab === 'next'
                    ? 'bg-indigo-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Next Up
              </button>
              <button
                type="button"
                onClick={() => setMilestoneTab('earned')}
                className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                  milestoneTab === 'earned'
                    ? 'bg-indigo-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Earned ({journey.earnedCount})
              </button>
            </div>
          </div>

          {!journey.hasFullJourneyData ? (
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3 flex items-center justify-between gap-3 text-xs text-zinc-400">
              <span>Milestone & tier data hasn&apos;t synced yet.</span>
              <button
                type="button"
                onClick={onSyncJourney}
                disabled={isSyncing}
                className="px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50 shrink-0"
              >
                {isSyncing ? 'Syncing…' : 'Sync milestones'}
              </button>
            </div>
          ) : milestoneTab === 'next' ? (
            journey.closestMilestones.length > 0 ? (
              <div className="space-y-2">
                {journey.closestMilestones.map((m) => {
                  const track = TRACK_META[m.track.toLowerCase()] ?? {
                    label: m.track,
                    dotClass: 'bg-zinc-400',
                  };
                  const pct = m.progressPct ?? 0;
                  return (
                    <div
                      key={m.key}
                      className="p-2 rounded-lg bg-zinc-950/50 border border-zinc-800/60 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${track.dotClass}`} />
                          <span className="text-zinc-200 font-medium truncate">{m.name}</span>
                          <span className="text-[10px] text-zinc-500 shrink-0">{track.label}</span>
                        </div>
                        <span className="text-[11px] font-mono tabular-nums text-zinc-300 shrink-0">
                          {m.current !== null && m.threshold !== null
                            ? `${fmtCompact(m.current)} / ${fmtCompact(m.threshold)}`
                            : `${pct}%`}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-indigo-500/90"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="text-[10px] font-mono tabular-nums text-zinc-500 w-7 text-right">
                          {pct}%
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3 text-xs text-zinc-400">
                All tracked activity milestones are complete.
              </div>
            )
          ) : journey.earnedMilestones.length > 0 ? (
            <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
              {journey.earnedMilestones.map((m) => {
                const track = TRACK_META[m.track.toLowerCase()] ?? {
                  label: m.track,
                  dotClass: 'bg-zinc-400',
                };
                const dateLabel = fmtShortDate(m.achievedAt);
                return (
                  <div
                    key={m.key}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-950/50 border border-zinc-800/60 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Award className="w-3.5 h-3.5 text-amber-400/90 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-zinc-200 font-medium truncate">{m.name}</div>
                        <div className="text-[10px] text-zinc-500 flex items-center gap-1.5">
                          <span>{track.label}</span>
                          {dateLabel && (
                            <>
                              <span>·</span>
                              <span>{dateLabel}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                    {m.rarity !== null && (
                      <span
                        title="Percentage of creators who have earned this milestone"
                        className="text-[10px] font-mono tabular-nums text-zinc-400 shrink-0"
                      >
                        {m.rarity < 1 ? m.rarity.toFixed(1) : Math.round(m.rarity)}%
                      </span>
                    )}
                  </div>
                );
              })}

              {journey.unearnedSecretHints.length > 0 && (
                <div className="pt-1.5 flex items-center gap-1.5 text-[11px] text-zinc-500">
                  <Lock className="w-3 h-3 shrink-0" />
                  <span>
                    {journey.unearnedSecretHints.length} hidden milestone
                    {journey.unearnedSecretHints.length === 1 ? '' : 's'} remaining
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3 text-xs text-zinc-400">
              No earned milestones recorded yet.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
