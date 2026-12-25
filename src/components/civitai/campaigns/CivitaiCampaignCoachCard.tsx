import React, { useState } from 'react';
import {
  ArrowUpRight,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Gamepad2,
  Loader2,
  Plus,
  RefreshCw,
  Shield,
} from 'lucide-react';
import type {
  CivitaiCampaignActionTab,
  CivitaiCampaignCoachTone,
  CivitaiCampaignRecord,
} from '../../../shared/civitaiCampaignTypes.ts';
import { ACTION_TAB_LABELS, formatShortDate } from './campaignUiHelpers.ts';

interface CivitaiCampaignCoachCardProps {
  campaign: CivitaiCampaignRecord;
  llmOnline: boolean;
  llmModel: string | null;
  isCheckingIn: boolean;
  isBusy?: boolean;
  onChangeTone: (campaignId: number, tone: CivitaiCampaignCoachTone) => Promise<void>;
  onRunCheckin: (campaignId: number, tone: CivitaiCampaignCoachTone) => Promise<void>;
  onAcceptProposedQuest: (campaignId: number, checkinId: number, questIndex: number) => Promise<void>;
  onNavigateTab: (tab: CivitaiCampaignActionTab) => void;
}

/**
 * Local LLM Coach Check-In panel with switchable voice (Tactical Strategist or
 * Arcade Commander), halftime course-correction actions, and one-click quest adoption.
 */
export const CivitaiCampaignCoachCard: React.FC<CivitaiCampaignCoachCardProps> = ({
  campaign,
  llmOnline,
  llmModel,
  isCheckingIn,
  isBusy = false,
  onChangeTone,
  onRunCheckin,
  onAcceptProposedQuest,
  onNavigateTab,
}) => {
  const [showHistory, setShowHistory] = useState(false);
  const latest = campaign.latestCheckin;
  const previousCheckins = campaign.checkins.slice(1);

  return (
    <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
      {/* Header + Voice Switch + Run Check-In */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Bot className="w-4 h-4 text-indigo-400 shrink-0" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
              Coach Check-In
            </h3>
            <span className="text-[11px] text-zinc-500">
              {llmOnline
                ? llmModel
                  ? `Local LLM · ${llmModel}`
                  : 'Local LLM ready'
                : 'Offline fallback mode'}
            </span>
          </div>
          <p className="text-[11px] text-zinc-500">
            Reads live campaign telemetry, pace gap, and quest status to suggest concrete next moves.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Switchable Coach Voice segmented toggle */}
          <div
            role="group"
            aria-label="Coach voice"
            className="inline-flex items-center p-0.5 rounded-lg bg-zinc-950 border border-zinc-800"
          >
            <button
              type="button"
              disabled={isBusy || isCheckingIn}
              onClick={() => {
                if (campaign.coachTone !== 'tactical') {
                  void onChangeTone(campaign.id, 'tactical');
                }
              }}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                campaign.coachTone === 'tactical'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <Shield className="w-3 h-3" />
              <span>Tactical</span>
            </button>
            <button
              type="button"
              disabled={isBusy || isCheckingIn}
              onClick={() => {
                if (campaign.coachTone !== 'arcade') {
                  void onChangeTone(campaign.id, 'arcade');
                }
              }}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                campaign.coachTone === 'arcade'
                  ? 'bg-indigo-600 text-white'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <Gamepad2 className="w-3 h-3" />
              <span>Arcade</span>
            </button>
          </div>

          <button
            type="button"
            disabled={isCheckingIn || isBusy}
            onClick={() => void onRunCheckin(campaign.id, campaign.coachTone)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
          >
            {isCheckingIn ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Analyzing…</span>
              </>
            ) : (
              <>
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Run Coach Check-In</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Latest Check-In Content */}
      {!latest ? (
        <div className="rounded-lg bg-zinc-950/60 border border-zinc-800/80 px-3.5 py-4 text-xs text-zinc-400">
          Run your first Coach Check-In to get pace feedback, recommended next moves, and optional
          halftime quests calibrated to your current campaign progress.
        </div>
      ) : (
        <div className="rounded-lg bg-zinc-950/70 border border-zinc-800/80 p-3.5 space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h4 className="text-xs font-semibold text-zinc-100">{latest.headline}</h4>
            <div className="flex items-center gap-2 text-[11px] text-zinc-500 font-mono tabular-nums">
              <span>{latest.coachTone === 'arcade' ? 'Arcade Commander' : 'Tactical Strategist'}</span>
              <span>·</span>
              <span>{latest.progressPct}% at check-in</span>
              <span>·</span>
              <span>{formatShortDate(latest.createdAt)}</span>
            </div>
          </div>

          <p className="text-xs text-zinc-300 leading-relaxed">{latest.summary}</p>

          {/* Recommended Next Actions */}
          {latest.actions.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[10px] uppercase tracking-wider font-semibold text-zinc-500">
                Recommended Moves
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {latest.actions.map((action, idx) => (
                  <div
                    key={`${action.title}-${idx}`}
                    className="rounded-lg bg-zinc-900/90 border border-zinc-800 px-3 py-2 flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs font-medium text-zinc-200">{action.title}</div>
                      <p className="text-[11px] text-zinc-400 leading-relaxed">{action.detail}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigateTab(action.actionTab)}
                      className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md border border-zinc-800 bg-zinc-950 hover:bg-zinc-800 text-zinc-300 hover:text-zinc-100 text-[10px] font-medium transition-colors cursor-pointer"
                    >
                      <span>{ACTION_TAB_LABELS[action.actionTab]}</span>
                      <ArrowUpRight className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Proposed Halftime Quests */}
          {latest.proposedQuests.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[10px] uppercase tracking-wider font-semibold text-zinc-500">
                Suggested Quests
              </div>
              <div className="space-y-1.5">
                {latest.proposedQuests.map((pq, idx) => (
                  <div
                    key={`${pq.title}-${idx}`}
                    className="rounded-lg bg-zinc-900/80 border border-zinc-800 px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-zinc-200">
                        {pq.title}{' '}
                        <span className="font-mono tabular-nums text-[11px] text-zinc-400">
                          (target: {pq.targetCount})
                        </span>
                      </div>
                      {pq.description && (
                        <div className="text-[11px] text-zinc-500 mt-0.5">{pq.description}</div>
                      )}
                    </div>

                    {pq.accepted ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                        <Check className="w-3.5 h-3.5" />
                        Added to Quest Board
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void onAcceptProposedQuest(campaign.id, latest.id, idx)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600/90 hover:bg-indigo-500 text-white text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Add Quest</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Collapsible Previous Check-Ins */}
      {previousCheckins.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setShowHistory((prev) => !prev)}
            className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
          >
            {showHistory ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            <span>
              {showHistory ? 'Hide' : 'Show'} {previousCheckins.length} earlier{' '}
              {previousCheckins.length === 1 ? 'check-in' : 'check-ins'}
            </span>
          </button>

          {showHistory && (
            <div className="mt-2 space-y-2">
              {previousCheckins.map((entry) => (
                <div
                  key={entry.id}
                  className="rounded-lg bg-zinc-950/50 border border-zinc-800/70 px-3 py-2 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-zinc-200">{entry.headline}</span>
                    <span className="font-mono tabular-nums text-zinc-500">
                      {entry.progressPct}% · {formatShortDate(entry.createdAt)}
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">{entry.summary}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
