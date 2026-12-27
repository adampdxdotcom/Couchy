import React, { useCallback, useEffect, useState } from 'react';
import { Flag, Loader2, Plus, RefreshCw, Sparkles } from 'lucide-react';
import type { AppToastMessage } from '../../../shared/types.ts';
import type {
  CivitaiCampaignActionTab,
  CivitaiCampaignArchetype,
  CivitaiCampaignCalibrationResponse,
  CivitaiCampaignCoachTone,
  CivitaiCampaignCreateQuestInput,
  CivitaiCampaignCreateRequest,
  CivitaiCampaignListResponse,
  CivitaiCampaignRecord,
  CivitaiCampaignSlot,
  CivitaiCampaignUpdateRequest,
} from '../../../shared/civitaiCampaignTypes.ts';
import type { CivitaiPromoteModalPreset } from '../../../shared/civitaiPromoteTypes.ts';
import { api } from '../../../api/client.ts';
import { useCivitaiTabRefresh } from '../useCivitaiTabRefresh.ts';
import { CAMPAIGN_ARCHETYPES } from './campaignUiHelpers.ts';
import { CivitaiCampaignHudCard } from './CivitaiCampaignHudCard.tsx';
import { CivitaiCampaignQuestBoard } from './CivitaiCampaignQuestBoard.tsx';
import { CivitaiCampaignCoachCard } from './CivitaiCampaignCoachCard.tsx';
import { CivitaiCampaignSetupModal } from './CivitaiCampaignSetupModal.tsx';
import { CivitaiCampaignHallOfFame } from './CivitaiCampaignHallOfFame.tsx';

interface CivitaiCampaignsTabProps {
  isActive: boolean;
  refreshToken: number;
  silentRefreshToken?: number;
  onNavigateTab: (tab: CivitaiCampaignActionTab) => void;
  onOpenPromoteModel?: (preset: CivitaiPromoteModalPreset) => void;
  onTelemetrySynced?: () => void;
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
}

/**
 * Main Civitai Campaigns tab orchestrating 1 Primary Campaign + 1 Side Quest,
 * live SQLite telemetry calibration, auto-verified Quest Board, Local LLM Coach
 * check-ins, and the Hall of Fame archive.
 */
export const CivitaiCampaignsTab: React.FC<CivitaiCampaignsTabProps> = ({
  isActive,
  refreshToken,
  silentRefreshToken = 0,
  onNavigateTab,
  onOpenPromoteModel,
  onTelemetrySynced,
  onPushToast,
}) => {
  const [data, setData] = useState<CivitaiCampaignListResponse | null>(null);
  const [calibration, setCalibration] = useState<CivitaiCampaignCalibrationResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [checkingInId, setCheckingInId] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [setupModalOpen, setSetupModalOpen] = useState(false);
  const [setupSlot, setSetupSlot] = useState<CivitaiCampaignSlot>('primary');
  const [setupArchetype, setSetupArchetype] = useState<CivitaiCampaignArchetype>('leaderboard_climb');

  const loadAll = useCallback(
    async (silent = false, options?: { liveSync?: boolean }) => {
      if (!silent) {
        setIsRefreshing(true);
      }
      const liveSync = Boolean(options?.liveSync);
      try {
        if (liveSync) {
          // Run live backend sync first so calibration reads freshly written snapshots too
          const listRes = await api.listCivitaiCampaigns({ refresh: true });
          const calRes = await api.getCivitaiCampaignCalibration();
          setData(listRes);
          setCalibration(calRes);
          onTelemetrySynced?.();
        } else {
          const [listRes, calRes] = await Promise.all([
            api.listCivitaiCampaigns(),
            api.getCivitaiCampaignCalibration(),
          ]);
          setData(listRes);
          setCalibration(calRes);
        }
        setLoadError(null);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Failed to load Civitai campaigns');
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [onTelemetrySynced]
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useCivitaiTabRefresh({
    isActive,
    refreshToken,
    silentRefreshToken,
    onRefresh: () => void loadAll(false),
    onSilentRefresh: () => void loadAll(true),
  });

  const openSetupModal = (slot: CivitaiCampaignSlot, archetype: CivitaiCampaignArchetype = 'leaderboard_climb') => {
    setSetupSlot(slot);
    setSetupArchetype(archetype);
    setSetupModalOpen(true);
  };

  const handleCreateCampaign = async (payload: CivitaiCampaignCreateRequest) => {
    const res = await api.createCivitaiCampaign(payload);
    onPushToast?.(
      `Started ${res.campaign.slot === 'primary' ? 'Primary Campaign' : 'Side Quest'}: ${res.campaign.title}`,
      'success'
    );
    await loadAll(true);
  };

  const handleUpdateCampaign = async (id: number, patch: CivitaiCampaignUpdateRequest) => {
    setIsBusy(true);
    try {
      await api.updateCivitaiCampaign(id, patch);
      onPushToast?.('Campaign updated.', 'success');
      await loadAll(true);
    } catch (err) {
      onPushToast?.(err instanceof Error ? err.message : 'Could not update campaign', 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const handleCompleteCampaign = async (id: number) => {
    setIsBusy(true);
    try {
      const res = await api.completeCivitaiCampaign(id, true);
      onPushToast?.(`Archived "${res.campaign.title}" to Hall of Fame.`, 'success');
      await loadAll(true);
    } catch (err) {
      onPushToast?.(err instanceof Error ? err.message : 'Could not complete campaign', 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const handleDeleteCampaign = async (id: number) => {
    setIsBusy(true);
    try {
      await api.deleteCivitaiCampaign(id);
      onPushToast?.('Campaign removed.', 'info');
      await loadAll(true);
    } catch (err) {
      onPushToast?.(err instanceof Error ? err.message : 'Could not delete campaign', 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const handleAddQuest = async (campaignId: number, payload: CivitaiCampaignCreateQuestInput) => {
    setIsBusy(true);
    try {
      await api.addCivitaiCampaignQuest(campaignId, payload);
      await loadAll(true);
    } catch (err) {
      onPushToast?.(err instanceof Error ? err.message : 'Could not add quest', 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const handleToggleQuest = async (campaignId: number, questId: number, completed: boolean) => {
    setIsBusy(true);
    try {
      await api.toggleCivitaiCampaignQuest(campaignId, questId, completed);
      await loadAll(true);
    } catch (err) {
      onPushToast?.(err instanceof Error ? err.message : 'Could not update quest', 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const handleDeleteQuest = async (campaignId: number, questId: number) => {
    setIsBusy(true);
    try {
      await api.deleteCivitaiCampaignQuest(campaignId, questId);
      await loadAll(true);
    } catch (err) {
      onPushToast?.(err instanceof Error ? err.message : 'Could not remove quest', 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const handleRunCheckin = async (campaignId: number, tone: CivitaiCampaignCoachTone) => {
    setCheckingInId(campaignId);
    try {
      await api.runCivitaiCampaignCheckin(campaignId, tone);
      await loadAll(true);
    } catch (err) {
      onPushToast?.(err instanceof Error ? err.message : 'Coach check-in failed', 'error');
    } finally {
      setCheckingInId(null);
    }
  };

  const handleAcceptProposedQuest = async (
    campaignId: number,
    checkinId: number,
    questIndex: number
  ) => {
    setIsBusy(true);
    try {
      await api.acceptCivitaiCheckinQuest(campaignId, checkinId, questIndex);
      onPushToast?.('Added suggested quest to Quest Board.', 'success');
      await loadAll(true);
    } catch (err) {
      onPushToast?.(err instanceof Error ? err.message : 'Could not add quest', 'error');
    } finally {
      setIsBusy(false);
    }
  };

  if (isLoading && !data) {
    return (
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-10 flex items-center justify-center gap-2.5 text-zinc-400 text-xs">
        <Loader2 className="w-4 h-4 text-indigo-400 animate-spin" />
        <span>Loading Civitai Campaigns…</span>
      </div>
    );
  }

  const primary = data?.activePrimary ?? null;
  const sideQuest = data?.activeSideQuest ?? null;
  const archived = data?.archived ?? [];

  return (
    <div className="space-y-4">
      {/* Compact Header Toolbar */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Flag className="w-4 h-4 text-indigo-400" />
            <h1 className="text-sm font-semibold text-zinc-100">Campaigns</h1>
            <span className="text-[11px] text-zinc-500 font-mono tabular-nums">
              Slots: {primary ? '1' : '0'}/1 Primary · {sideQuest ? '1' : '0'}/1 Side Quest
            </span>
          </div>
          <p className="text-[11px] text-zinc-400">
            Turn Civitai growth goals into timed runs verified against your real SQLite telemetry.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => void loadAll(false, { liveSync: true })}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-zinc-800 bg-zinc-950/70 text-zinc-300 hover:text-zinc-100 hover:border-zinc-700 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>Refresh Telemetry</span>
          </button>

          {!primary && (
            <button
              type="button"
              onClick={() => openSetupModal('primary', 'leaderboard_climb')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Primary Campaign</span>
            </button>
          )}

          {primary && !sideQuest && (
            <button
              type="button"
              onClick={() => openSetupModal('side_quest', 'consistency_engagement')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-500/50 bg-indigo-950/40 hover:bg-indigo-950/70 text-indigo-200 text-[11px] font-medium transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Start Side Quest</span>
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <div className="rounded-xl bg-rose-950/40 border border-rose-500/40 px-4 py-3 text-xs text-rose-200">
          {loadError}
        </div>
      )}

      {/* Primary Campaign Active Workspace OR Quick-Start Launchpad */}
      {primary ? (
        <div className="space-y-4">
          <CivitaiCampaignHudCard
            campaign={primary}
            isBusy={isBusy}
            onUpdate={handleUpdateCampaign}
            onComplete={handleCompleteCampaign}
            onDelete={handleDeleteCampaign}
            onStartDrip={
              onOpenPromoteModel
                ? (c: CivitaiCampaignRecord) =>
                    onOpenPromoteModel({
                      civitaiModelId: c.targetModelId,
                      modelName: c.targetModelName,
                      targetDomain: c.targetDomain,
                      campaignTitle: c.title,
                      endsAt: c.endsAt,
                    })
                : undefined
            }
          />

          <CivitaiCampaignQuestBoard
            campaignId={primary.id}
            quests={primary.quests}
            isBusy={isBusy}
            onNavigateTab={onNavigateTab}
            onAddQuest={handleAddQuest}
            onToggleQuest={handleToggleQuest}
            onDeleteQuest={handleDeleteQuest}
          />

          <CivitaiCampaignCoachCard
            campaign={primary}
            llmOnline={data?.llmOnline ?? false}
            llmModel={data?.llmModel ?? null}
            isCheckingIn={checkingInId === primary.id}
            isBusy={isBusy}
            onChangeTone={(id, tone) => handleUpdateCampaign(id, { coachTone: tone })}
            onRunCheckin={handleRunCheckin}
            onAcceptProposedQuest={handleAcceptProposedQuest}
            onNavigateTab={onNavigateTab}
          />
        </div>
      ) : (
        <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-zinc-100">Choose Your Primary Campaign</h2>
              <p className="text-xs text-zinc-400">
                Pick an archetype to calibrate targets from your 30-day history and optionally draft
                a custom plan with your Local LLM Coach.
              </p>
            </div>
            {calibration && (
              <div className="text-[11px] font-mono tabular-nums text-zinc-400">
                30d baseline: {calibration.baselines.posts30dCount} posts ·{' '}
                {calibration.baselines.medianPostReactions30d} median rx ·{' '}
                {calibration.baselines.buzz30dEarned.toLocaleString()} Buzz
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {CAMPAIGN_ARCHETYPES.map((arch) => (
              <button
                key={arch.id}
                type="button"
                onClick={() => openSetupModal('primary', arch.id)}
                className="group text-left rounded-xl bg-zinc-950/70 border border-zinc-800 hover:border-indigo-500/60 p-4 transition-colors cursor-pointer flex flex-col justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-zinc-100 group-hover:text-indigo-300 transition-colors">
                      {arch.label}
                    </span>
                    <span className="text-[10px] font-mono tabular-nums text-zinc-500">
                      {arch.defaultDurationDays}d
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">{arch.summary}</p>
                </div>
                <div className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-400">
                  <Sparkles className="w-3 h-3" />
                  <span>Configure & Plan</span>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Compact Side Quest Section */}
      {sideQuest && (
        <div className="space-y-3 pt-1">
          <CivitaiCampaignHudCard
            campaign={sideQuest}
            compact
            isBusy={isBusy}
            onUpdate={handleUpdateCampaign}
            onComplete={handleCompleteCampaign}
            onDelete={handleDeleteCampaign}
            onStartDrip={
              onOpenPromoteModel
                ? (c: CivitaiCampaignRecord) =>
                    onOpenPromoteModel({
                      civitaiModelId: c.targetModelId,
                      modelName: c.targetModelName,
                      targetDomain: c.targetDomain,
                      campaignTitle: c.title,
                      endsAt: c.endsAt,
                    })
                : undefined
            }
          />
          <CivitaiCampaignQuestBoard
            campaignId={sideQuest.id}
            quests={sideQuest.quests}
            isBusy={isBusy}
            onNavigateTab={onNavigateTab}
            onAddQuest={handleAddQuest}
            onToggleQuest={handleToggleQuest}
            onDeleteQuest={handleDeleteQuest}
          />
          <CivitaiCampaignCoachCard
            campaign={sideQuest}
            llmOnline={data?.llmOnline ?? false}
            llmModel={data?.llmModel ?? null}
            isCheckingIn={checkingInId === sideQuest.id}
            isBusy={isBusy}
            onChangeTone={(id, tone) => handleUpdateCampaign(id, { coachTone: tone })}
            onRunCheckin={handleRunCheckin}
            onAcceptProposedQuest={handleAcceptProposedQuest}
            onNavigateTab={onNavigateTab}
          />
        </div>
      )}

      {/* Hall of Fame Trophy Archive */}
      <CivitaiCampaignHallOfFame
        archived={archived}
        isBusy={isBusy}
        onDelete={handleDeleteCampaign}
      />

      {/* Campaign Setup & LLM Planner Modal */}
      <CivitaiCampaignSetupModal
        isOpen={setupModalOpen}
        initialSlot={setupSlot}
        initialArchetype={setupArchetype}
        calibration={calibration}
        onClose={() => setSetupModalOpen(false)}
        onCreated={handleCreateCampaign}
      />
    </div>
  );
};
