import React, { useState } from 'react';
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  Circle,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  CivitaiCampaignActionTab,
  CivitaiCampaignCreateQuestInput,
  CivitaiCampaignQuestRecord,
  CivitaiCampaignQuestType,
} from '../../../shared/civitaiCampaignTypes.ts';
import { ACTION_TAB_LABELS } from './campaignUiHelpers.ts';

interface CivitaiCampaignQuestBoardProps {
  campaignId: number;
  quests: CivitaiCampaignQuestRecord[];
  isBusy?: boolean;
  onNavigateTab: (tab: CivitaiCampaignActionTab) => void;
  onAddQuest: (campaignId: number, payload: CivitaiCampaignCreateQuestInput) => Promise<void>;
  onToggleQuest: (campaignId: number, questId: number, completed: boolean) => Promise<void>;
  onDeleteQuest: (campaignId: number, questId: number) => Promise<void>;
}

const QUICK_QUEST_OPTIONS: Array<{
  type: CivitaiCampaignQuestType;
  label: string;
  defaultTab: CivitaiCampaignActionTab;
  defaultTarget: number;
}> = [
  { type: 'publish_posts', label: 'Publish showcase posts', defaultTab: 'showcase', defaultTarget: 3 },
  { type: 'schedule_showcase_posts', label: 'Queue scheduled drops', defaultTab: 'schedule', defaultTarget: 3 },
  { type: 'post_in_peak_window', label: 'Post during peak weekdays', defaultTab: 'schedule', defaultTarget: 2 },
  { type: 'beat_median_reactions', label: 'Beat 30d median reactions', defaultTab: 'insights', defaultTarget: 2 },
  { type: 'posting_streak_days', label: 'Distinct posting days', defaultTab: 'showcase', defaultTarget: 4 },
  { type: 'publish_article', label: 'Publish a Civitai article', defaultTab: 'articles', defaultTarget: 1 },
  { type: 'custom_checklist', label: 'Custom checklist item', defaultTab: 'showcase', defaultTarget: 1 },
];

/**
 * Auto-verified Quest Board for an active campaign with progress bars,
 * verification summaries, manual toggles for checklist items, and one-click tab jumps.
 */
export const CivitaiCampaignQuestBoard: React.FC<CivitaiCampaignQuestBoardProps> = ({
  campaignId,
  quests,
  isBusy = false,
  onNavigateTab,
  onAddQuest,
  onToggleQuest,
  onDeleteQuest,
}) => {
  const [showAddForm, setShowAddForm] = useState(false);
  const [questType, setQuestType] = useState<CivitaiCampaignQuestType>('publish_posts');
  const [title, setTitle] = useState('');
  const [targetCount, setTargetCount] = useState('3');
  const [actionTab, setActionTab] = useState<CivitaiCampaignActionTab>('showcase');

  const completedCount = quests.filter((q) => q.completed).length;

  const handleTypeChange = (nextType: CivitaiCampaignQuestType) => {
    setQuestType(nextType);
    const meta = QUICK_QUEST_OPTIONS.find((o) => o.type === nextType);
    if (meta) {
      setActionTab(meta.defaultTab);
      setTargetCount(String(meta.defaultTarget));
    }
  };

  const handleCreateQuest = async (e: React.FormEvent) => {
    e.preventDefault();
    const meta = QUICK_QUEST_OPTIONS.find((o) => o.type === questType);
    const cleanTitle = title.trim() || meta?.label || 'Campaign Quest';
    const parsedTarget = Math.max(1, Math.min(500, Math.round(Number(targetCount) || 1)));
    await onAddQuest(campaignId, {
      questType,
      title: cleanTitle,
      targetCount: parsedTarget,
      actionTab,
      source: 'user',
    });
    setTitle('');
    setShowAddForm(false);
  };

  return (
    <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
            Quest Board
          </h3>
          <span className="text-[11px] font-mono tabular-nums text-zinc-400">
            {completedCount}/{quests.length} completed
          </span>
        </div>

        <button
          type="button"
          onClick={() => setShowAddForm((prev) => !prev)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-800 bg-zinc-950/70 text-zinc-300 hover:text-zinc-100 hover:border-zinc-700 text-[11px] font-medium transition-colors cursor-pointer"
        >
          <Plus className="w-3 h-3" />
          <span>Add Quest</span>
        </button>
      </div>

      {showAddForm && (
        <form
          onSubmit={handleCreateQuest}
          className="rounded-lg bg-zinc-950/80 border border-zinc-800 p-3 space-y-2.5"
        >
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="space-y-1">
              <span className="text-[11px] text-zinc-400">Verification Type</span>
              <select
                value={questType}
                onChange={(e) => handleTypeChange(e.target.value as CivitaiCampaignQuestType)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-zinc-100 text-xs focus:outline-none focus:border-indigo-500"
              >
                {QUICK_QUEST_OPTIONS.map((opt) => (
                  <option key={opt.type} value={opt.type}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] text-zinc-400">Quest Title</span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Publish 3 weekend showcase posts"
                maxLength={120}
                className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-zinc-100 text-xs focus:outline-none focus:border-indigo-500"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] text-zinc-400">Target Count</span>
              <input
                type="number"
                min={1}
                max={500}
                value={targetCount}
                onChange={(e) => setTargetCount(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-zinc-100 text-xs font-mono tabular-nums focus:outline-none focus:border-indigo-500"
              />
            </label>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="px-2.5 py-1 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isBusy}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
            >
              <Check className="w-3 h-3" />
              <span>Save Quest</span>
            </button>
          </div>
        </form>
      )}

      {quests.length === 0 ? (
        <div className="rounded-lg bg-zinc-950/60 border border-zinc-800/80 px-3 py-5 text-center text-xs text-zinc-500">
          No quests added yet. Add a quest above or run a Coach Check-In for suggested tactics.
        </div>
      ) : (
        <div className="divide-y divide-zinc-800/80 border border-zinc-800/80 rounded-lg bg-zinc-950/50">
          {quests.map((quest) => {
            const pct = Math.min(100, Math.round((quest.currentCount / Math.max(1, quest.targetCount)) * 100));
            const canToggleManually =
              !quest.autoVerified || quest.questType === 'custom_checklist' || quest.questType === 'publish_article';

            return (
              <div
                key={quest.id}
                className="px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
              >
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  {canToggleManually ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void onToggleQuest(campaignId, quest.id, !quest.completed)}
                      title={quest.completed ? 'Mark incomplete' : 'Mark complete'}
                      className="mt-0.5 text-zinc-400 hover:text-emerald-400 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      {quest.completed ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <Circle className="w-4 h-4" />
                      )}
                    </button>
                  ) : (
                    <span className="mt-0.5 shrink-0" title="Auto-verified from local telemetry">
                      {quest.completed ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <Circle className="w-4 h-4 text-zinc-600" />
                      )}
                    </span>
                  )}

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span
                        className={`text-xs font-medium ${
                          quest.completed ? 'text-zinc-400 line-through' : 'text-zinc-100'
                        }`}
                      >
                        {quest.title}
                      </span>
                      {quest.source === 'llm_coach' && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] text-indigo-300">
                          <Sparkles className="w-2.5 h-2.5" />
                          Coach
                        </span>
                      )}
                    </div>

                    {quest.description && (
                      <p className="text-[11px] text-zinc-500 leading-relaxed">{quest.description}</p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <div className="w-24 h-1.5 rounded-full bg-zinc-900 border border-zinc-800 overflow-hidden shrink-0">
                        <div
                          className={`h-full transition-all ${
                            quest.completed ? 'bg-emerald-500' : 'bg-indigo-500'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="font-mono tabular-nums text-zinc-300">
                        {quest.currentCount}/{quest.targetCount}
                      </span>
                      <span className="text-zinc-600">·</span>
                      <span className="text-zinc-500">{quest.verificationLabel}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 pl-6 sm:pl-0">
                  <button
                    type="button"
                    onClick={() => onNavigateTab(quest.actionTab)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-zinc-100 text-[11px] font-medium transition-colors cursor-pointer"
                  >
                    <span>{ACTION_TAB_LABELS[quest.actionTab]}</span>
                    <ArrowUpRight className="w-3 h-3" />
                  </button>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void onDeleteQuest(campaignId, quest.id)}
                    title="Remove quest"
                    aria-label="Remove quest"
                    className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-zinc-900 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
