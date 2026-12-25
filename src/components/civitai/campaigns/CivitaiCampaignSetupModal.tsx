import React, { useEffect, useState } from 'react';
import { Gamepad2, Loader2, Shield, Sparkles, Trash2, X } from 'lucide-react';
import type {
  CivitaiCampaignArchetype,
  CivitaiCampaignCalibrationResponse,
  CivitaiCampaignCoachTone,
  CivitaiCampaignCreateQuestInput,
  CivitaiCampaignCreateRequest,
  CivitaiCampaignMetricKind,
  CivitaiCampaignSlot,
} from '../../../shared/civitaiCampaignTypes.ts';
import { api } from '../../../api/client.ts';
import {
  CAMPAIGN_ARCHETYPES,
  computeCalibratedDefaults,
  getArchetypeLabel,
} from './campaignUiHelpers.ts';

interface CivitaiCampaignSetupModalProps {
  isOpen: boolean;
  initialSlot: CivitaiCampaignSlot;
  initialArchetype?: CivitaiCampaignArchetype;
  calibration: CivitaiCampaignCalibrationResponse | null;
  onClose: () => void;
  onCreated: (payload: CivitaiCampaignCreateRequest) => Promise<void>;
}

const DURATION_PRESETS = [7, 14, 30];

/**
 * Campaign Setup & Local LLM Planner modal for launching a Primary Campaign or Side Quest.
 * Pulls live baselines from SQLite calibration and optionally drafts title, target, cadence,
 * and auto-verifiable quests using the Local LLM Coach.
 */
export const CivitaiCampaignSetupModal: React.FC<CivitaiCampaignSetupModalProps> = ({
  isOpen,
  initialSlot,
  initialArchetype = 'leaderboard_climb',
  calibration,
  onClose,
  onCreated,
}) => {
  const [slot, setSlot] = useState<CivitaiCampaignSlot>(initialSlot);
  const [archetype, setArchetype] = useState<CivitaiCampaignArchetype>(initialArchetype);
  const [metricKind, setMetricKind] = useState<CivitaiCampaignMetricKind>('leaderboard_rank');
  const [durationDays, setDurationDays] = useState<number>(14);
  const [coachTone, setCoachTone] = useState<CivitaiCampaignCoachTone>('tactical');
  const [leaderboardKey, setLeaderboardKey] = useState<string>('');
  const [modelId, setModelId] = useState<string>('');
  const [title, setTitle] = useState<string>('');
  const [targetValue, setTargetValue] = useState<string>('');
  const [scheduleNotes, setScheduleNotes] = useState<string>('');
  const [customHint, setCustomHint] = useState<string>('');
  const [draftRationale, setDraftRationale] = useState<string | null>(null);
  const [quests, setQuests] = useState<CivitaiCampaignCreateQuestInput[]>([]);
  const [isDrafting, setIsDrafting] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync modal defaults whenever opened with a new slot or archetype
  useEffect(() => {
    if (!isOpen) return;
    const archMeta =
      CAMPAIGN_ARCHETYPES.find((a) => a.id === initialArchetype) ?? CAMPAIGN_ARCHETYPES[0];
    const nextMetric = archMeta.defaultMetricKind;
    const nextDays = initialSlot === 'side_quest' ? 7 : archMeta.defaultDurationDays;
    const firstLb = calibration?.leaderboards[0];
    const firstModel = calibration?.models[0];
    const lbKey = firstLb ? `${firstLb.domain}::${firstLb.leaderboardId}` : '';

    setSlot(initialSlot);
    setArchetype(archMeta.id);
    setMetricKind(nextMetric);
    setDurationDays(nextDays);
    setLeaderboardKey(lbKey);
    setModelId(firstModel?.civitaiModelId ?? '');
    setTitle(`${archMeta.label} (${nextDays}d)`);
    setDraftRationale(null);
    setQuests([]);
    setCustomHint('');
    setError(null);

    const defaults = computeCalibratedDefaults(
      calibration,
      archMeta.id,
      nextMetric,
      nextDays,
      firstLb?.leaderboardId,
      firstModel?.civitaiModelId
    );
    setTargetValue(String(defaults.suggestedTarget));

    const bestDays = calibration?.baselines.bestWeekdays?.slice(0, 3).join(', ');
    setScheduleNotes(bestDays ? `Focus posts on ${bestDays}` : '3 focused drops per week');
  }, [isOpen, initialSlot, initialArchetype, calibration]);

  if (!isOpen) return null;

  const selectedLeaderboard = calibration?.leaderboards.find(
    (l) => `${l.domain}::${l.leaderboardId}` === leaderboardKey
  );
  const selectedModel = calibration?.models.find((m) => m.civitaiModelId === modelId);

  const calibrated = computeCalibratedDefaults(
    calibration,
    archetype,
    metricKind,
    durationDays,
    selectedLeaderboard?.leaderboardId,
    selectedModel?.civitaiModelId
  );

  const applyArchetype = (nextArch: CivitaiCampaignArchetype) => {
    const meta = CAMPAIGN_ARCHETYPES.find((a) => a.id === nextArch) ?? CAMPAIGN_ARCHETYPES[0];
    setArchetype(nextArch);
    setMetricKind(meta.defaultMetricKind);
    const nextDays = slot === 'side_quest' ? 7 : meta.defaultDurationDays;
    setDurationDays(nextDays);
    setTitle(`${meta.label} (${nextDays}d)`);
    setDraftRationale(null);
    setQuests([]);
    const nextDefaults = computeCalibratedDefaults(
      calibration,
      nextArch,
      meta.defaultMetricKind,
      nextDays,
      selectedLeaderboard?.leaderboardId,
      selectedModel?.civitaiModelId
    );
    setTargetValue(String(nextDefaults.suggestedTarget));
  };

  const applyMetricKind = (nextMetric: CivitaiCampaignMetricKind) => {
    setMetricKind(nextMetric);
    const nextDefaults = computeCalibratedDefaults(
      calibration,
      archetype,
      nextMetric,
      durationDays,
      selectedLeaderboard?.leaderboardId,
      selectedModel?.civitaiModelId
    );
    setTargetValue(String(nextDefaults.suggestedTarget));
  };

  const handleDraftWithCoach = async () => {
    setIsDrafting(true);
    setError(null);
    try {
      const draft = await api.draftCivitaiCampaignPlan({
        slot,
        archetype,
        metricKind,
        durationDays,
        coachTone,
        targetDomain: selectedLeaderboard?.domain ?? null,
        targetLeaderboardId: selectedLeaderboard?.leaderboardId ?? null,
        targetModelId: selectedModel?.civitaiModelId ?? null,
        customGoalHint: customHint.trim() || null,
      });
      setTitle(draft.title);
      setTargetValue(String(draft.recommendedTargetValue));
      setScheduleNotes(draft.scheduleNotes);
      setDraftRationale(draft.rationale);
      setQuests(
        draft.quests.map((q) => ({
          questType: q.questType,
          title: q.title,
          description: q.description,
          targetCount: q.targetCount,
          actionTab: q.actionTab,
          params: q.params,
          source: draft.usedFallback ? 'template' : 'llm_coach',
        }))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to draft campaign plan');
    } finally {
      setIsDrafting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const parsedTarget = Number(targetValue);
    if (!Number.isFinite(parsedTarget) || parsedTarget <= 0) {
      setError('Enter a valid positive target value.');
      return;
    }

    setIsSubmitting(true);
    try {
      await onCreated({
        slot,
        title: title.trim() || `${getArchetypeLabel(archetype)} (${durationDays}d)`,
        archetype,
        metricKind,
        coachTone,
        durationDays,
        targetValue: parsedTarget,
        targetDomain: selectedLeaderboard?.domain ?? null,
        targetLeaderboardId:
          archetype === 'leaderboard_climb' ? selectedLeaderboard?.leaderboardId ?? null : null,
        targetLeaderboardTitle:
          archetype === 'leaderboard_climb' ? selectedLeaderboard?.leaderboardTitle ?? null : null,
        targetModelId: archetype === 'model_push' ? selectedModel?.civitaiModelId ?? null : null,
        targetModelName: archetype === 'model_push' ? selectedModel?.name ?? null : null,
        scheduleNotes: scheduleNotes.trim() || null,
        quests: quests.length > 0 ? quests : undefined,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create campaign');
    } finally {
      setIsSubmitting(false);
    }
  };

  const canUsePrimary = !calibration?.activeSlots.hasPrimary;
  const canUseSideQuest = !calibration?.activeSlots.hasSideQuest;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="campaign-setup-title"
    >
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl">
        {/* Modal Header */}
        <div className="sticky top-0 z-10 bg-zinc-900 border-b border-zinc-800 px-5 py-3.5 flex items-center justify-between gap-3">
          <div>
            <h2 id="campaign-setup-title" className="text-sm font-semibold text-zinc-100">
              Start a Civitai Campaign
            </h2>
            <p className="text-[11px] text-zinc-400">
              Calibrated from your local telemetry · Auto-verified quests · Optional LLM Coach draft
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {error && (
            <div className="rounded-lg bg-rose-950/50 border border-rose-500/40 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          {/* Slot & Coach Voice Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <span className="text-[11px] font-medium text-zinc-400">Campaign Slot</span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={!canUsePrimary}
                  onClick={() => setSlot('primary')}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    slot === 'primary'
                      ? 'bg-indigo-600 border-indigo-500 text-white'
                      : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                  }`}
                >
                  Primary Campaign
                </button>
                <button
                  type="button"
                  disabled={!canUseSideQuest}
                  onClick={() => setSlot('side_quest')}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    slot === 'side_quest'
                      ? 'bg-indigo-600 border-indigo-500 text-white'
                      : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                  }`}
                >
                  Side Quest
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <span className="text-[11px] font-medium text-zinc-400">Coach Voice</span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setCoachTone('tactical')}
                  className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                    coachTone === 'tactical'
                      ? 'bg-zinc-800 border-zinc-600 text-zinc-100'
                      : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Shield className="w-3.5 h-3.5" />
                  <span>Tactical</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCoachTone('arcade')}
                  className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                    coachTone === 'arcade'
                      ? 'bg-indigo-600 border-indigo-500 text-white'
                      : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Gamepad2 className="w-3.5 h-3.5" />
                  <span>Arcade</span>
                </button>
              </div>
            </div>
          </div>

          {/* Archetype Picker */}
          <div className="space-y-1.5">
            <span className="text-[11px] font-medium text-zinc-400">Campaign Archetype</span>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {CAMPAIGN_ARCHETYPES.map((arch) => {
                const selected = archetype === arch.id;
                return (
                  <button
                    key={arch.id}
                    type="button"
                    onClick={() => applyArchetype(arch.id)}
                    className={`text-left p-2.5 rounded-lg border transition-colors cursor-pointer ${
                      selected
                        ? 'bg-indigo-950/50 border-indigo-500/80 text-zinc-100'
                        : 'bg-zinc-950/70 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                    }`}
                  >
                    <div className="text-xs font-semibold">{arch.label}</div>
                    <div className="text-[10px] text-zinc-500 mt-0.5">{arch.shortTag}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Conditional Leaderboard / Model / Metric Selectors */}
          {archetype === 'leaderboard_climb' && (
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-zinc-400">Target Leaderboard</span>
              {calibration && calibration.leaderboards.length > 0 ? (
                <select
                  value={leaderboardKey}
                  onChange={(e) => {
                    const nextKey = e.target.value;
                    setLeaderboardKey(nextKey);
                    const lb = calibration.leaderboards.find(
                      (l) => `${l.domain}::${l.leaderboardId}` === nextKey
                    );
                    const nextDef = computeCalibratedDefaults(
                      calibration,
                      archetype,
                      metricKind,
                      durationDays,
                      lb?.leaderboardId,
                      null
                    );
                    setTargetValue(String(nextDef.suggestedTarget));
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 text-xs focus:outline-none focus:border-indigo-500"
                >
                  {calibration.leaderboards.map((lb) => (
                    <option key={`${lb.domain}::${lb.leaderboardId}`} value={`${lb.domain}::${lb.leaderboardId}`}>
                      {lb.leaderboardTitle} ({lb.domain}) — Currently #{lb.currentPosition}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="text-[11px] text-zinc-500">
                  No recent leaderboard snapshots synced yet. Refresh Growth stats first or pick another archetype.
                </p>
              )}
            </label>
          )}

          {archetype === 'model_push' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[11px] font-medium text-zinc-400">Target Model / LoRA</span>
                <select
                  value={modelId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setModelId(nextId);
                    const nextDef = computeCalibratedDefaults(
                      calibration,
                      archetype,
                      metricKind,
                      durationDays,
                      null,
                      nextId
                    );
                    setTargetValue(String(nextDef.suggestedTarget));
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 text-xs focus:outline-none focus:border-indigo-500"
                >
                  {(calibration?.models ?? []).map((m) => (
                    <option key={m.civitaiModelId} value={m.civitaiModelId}>
                      {m.name} ({m.currentDownloads.toLocaleString()} dl · {m.currentThumbsUp.toLocaleString()} thumbs)
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[11px] font-medium text-zinc-400">Metric</span>
                <select
                  value={metricKind}
                  onChange={(e) => applyMetricKind(e.target.value as CivitaiCampaignMetricKind)}
                  className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 text-xs focus:outline-none focus:border-indigo-500"
                >
                  <option value="model_downloads">Total Model Downloads</option>
                  <option value="model_thumbs_up">Total Model Thumbs Up</option>
                </select>
              </label>
            </div>
          )}

          {archetype === 'consistency_engagement' && (
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-zinc-400">Primary Metric</span>
              <select
                value={metricKind}
                onChange={(e) => applyMetricKind(e.target.value as CivitaiCampaignMetricKind)}
                className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 text-xs focus:outline-none focus:border-indigo-500"
              >
                <option value="posts_published">Showcase Posts Published</option>
                <option value="post_reactions">Total Post Reactions Earned</option>
              </select>
            </label>
          )}

          {/* Duration, Target, and Coach Plan Draft Trigger */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <span className="text-[11px] font-medium text-zinc-400">Duration (Days)</span>
              <div className="flex items-center gap-1.5">
                {DURATION_PRESETS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => {
                      setDurationDays(d);
                      const nextDef = computeCalibratedDefaults(
                        calibration,
                        archetype,
                        metricKind,
                        d,
                        selectedLeaderboard?.leaderboardId,
                        selectedModel?.civitaiModelId
                      );
                      setTargetValue(String(nextDef.suggestedTarget));
                    }}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-mono tabular-nums cursor-pointer ${
                      durationDays === d
                        ? 'bg-indigo-600 border-indigo-500 text-white'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                    }`}
                  >
                    {d}d
                  </button>
                ))}
                <input
                  type="number"
                  min={3}
                  max={90}
                  value={durationDays}
                  onChange={(e) => setDurationDays(Math.max(3, Math.min(90, Number(e.target.value) || 7)))}
                  className="w-20 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 text-xs font-mono tabular-nums focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-zinc-400">
                Target Goal {metricKind === 'leaderboard_rank' ? '(lower rank is better)' : ''}
              </span>
              <input
                type="number"
                value={targetValue}
                onChange={(e) => setTargetValue(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 text-xs font-mono tabular-nums focus:outline-none focus:border-indigo-500"
              />
              <div className="text-[10px] text-zinc-500">{calibrated.hint}</div>
            </label>
          </div>

          {/* Optional Hint + LLM Coach Plan Draft */}
          <div className="rounded-lg bg-zinc-950/70 border border-zinc-800 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] text-zinc-300 font-medium">
                Local LLM Campaign Planner
                <span className="text-zinc-500 font-normal ml-1.5">
                  ({calibration?.llmOnline ? calibration.llmModel ?? 'Online' : 'Offline template mode'})
                </span>
              </div>
              <button
                type="button"
                disabled={isDrafting}
                onClick={() => void handleDraftWithCoach()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
              >
                {isDrafting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Drafting Plan…</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Draft Plan with Coach</span>
                  </>
                )}
              </button>
            </div>

            <input
              type="text"
              value={customHint}
              onChange={(e) => setCustomHint(e.target.value)}
              placeholder="Optional focus note (e.g. pushing a new character LoRA on Fri/Sun evenings)"
              className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-200 text-xs focus:outline-none focus:border-indigo-500"
            />

            {draftRationale && (
              <p className="text-[11px] text-zinc-300 leading-relaxed pt-0.5">{draftRationale}</p>
            )}
          </div>

          {/* Title & Schedule Notes */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-zinc-400">Campaign Title</span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={120}
                required
                className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 text-xs focus:outline-none focus:border-indigo-500"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-zinc-400">Schedule Cadence</span>
              <input
                type="text"
                value={scheduleNotes}
                onChange={(e) => setScheduleNotes(e.target.value)}
                placeholder="e.g. Post Tue/Thu/Sun evenings"
                className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 text-xs focus:outline-none focus:border-indigo-500"
              />
            </label>
          </div>

          {/* Drafted Quests Preview */}
          {quests.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-zinc-400">
                Planned Quests ({quests.length})
              </div>
              <div className="divide-y divide-zinc-800 border border-zinc-800 rounded-lg bg-zinc-950/60">
                {quests.map((q, idx) => (
                  <div key={`${q.title}-${idx}`} className="px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs text-zinc-200 font-medium">
                        {q.title}{' '}
                        <span className="font-mono tabular-nums text-[11px] text-zinc-400">
                          ×{q.targetCount}
                        </span>
                      </div>
                      {q.description && (
                        <div className="text-[11px] text-zinc-500 truncate">{q.description}</div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setQuests((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1 text-zinc-500 hover:text-rose-400 cursor-pointer"
                      aria-label="Remove drafted quest"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Footer Buttons */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-800">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
              <span>Start Campaign</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
