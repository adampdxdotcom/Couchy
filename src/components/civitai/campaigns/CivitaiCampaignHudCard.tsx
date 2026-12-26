import React, { useState } from 'react';
import { CalendarPlus, Check, CheckCircle2, Flame, Pencil, Trash2, Trophy, X } from 'lucide-react';
import type {
  CivitaiCampaignRecord,
  CivitaiCampaignUpdateRequest,
} from '../../../shared/civitaiCampaignTypes.ts';
import {
  formatCampaignDelta,
  formatCampaignMetricValue,
  formatShortDate,
  getArchetypeLabel,
  getPaceMeta,
} from './campaignUiHelpers.ts';
import { CivitaiCampaignPaceChart } from './CivitaiCampaignPaceChart.tsx';

interface CivitaiCampaignHudCardProps {
  campaign: CivitaiCampaignRecord;
  compact?: boolean;
  isBusy?: boolean;
  onUpdate: (id: number, patch: CivitaiCampaignUpdateRequest) => Promise<void>;
  onComplete: (id: number) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onStartDrip?: (campaign: CivitaiCampaignRecord) => void;
}

const CHECKPOINTS = [25, 50, 75, 100];

/**
 * Campaign HUD card displaying segmented checkpoint progress, Overdrive bonus bar,
 * real SQLite baseline/current/target figures, projected finish, and Ghost-Pace sparkline.
 */
export const CivitaiCampaignHudCard: React.FC<CivitaiCampaignHudCardProps> = ({
  campaign,
  compact = false,
  isBusy = false,
  onUpdate,
  onComplete,
  onDelete,
  onStartDrip,
}) => {
  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(campaign.title);
  const [editTarget, setEditTarget] = useState(String(campaign.targetValue));
  const [editNotes, setEditNotes] = useState(campaign.scheduleNotes ?? '');
  const [confirmComplete, setConfirmComplete] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const pace = getPaceMeta(campaign.paceStatus);
  const clampedPct = Math.min(100, Math.max(0, campaign.progressPct));
  const questsDone = campaign.quests.filter((q) => q.completed).length;

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericTarget = Number(editTarget);
    if (!Number.isFinite(numericTarget)) return;
    await onUpdate(campaign.id, {
      title: editTitle.trim() || campaign.title,
      targetValue: numericTarget,
      scheduleNotes: editNotes.trim() || null,
    });
    setIsEditing(false);
  };

  const targetContextLabel =
    campaign.targetLeaderboardTitle ??
    campaign.targetModelName ??
    campaign.targetCharacterName ??
    null;

  return (
    <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3.5">
      {/* Top Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
            <span className="uppercase tracking-wider font-semibold text-indigo-400">
              {campaign.slot === 'primary' ? 'Primary Campaign' : 'Side Quest'}
            </span>
            <span className="text-zinc-600">·</span>
            <span className="text-zinc-400">{getArchetypeLabel(campaign.archetype)}</span>
            {targetContextLabel && (
              <>
                <span className="text-zinc-600">·</span>
                <span className="text-zinc-300 truncate max-w-[260px]">{targetContextLabel}</span>
              </>
            )}
            <span className="text-zinc-600">·</span>
            <span className={`font-medium ${pace.textClass}`}>{pace.label}</span>
          </div>

          <h2 className={`${compact ? 'text-sm' : 'text-base'} font-semibold text-zinc-100 leading-snug`}>
            {campaign.title}
          </h2>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-400 font-mono tabular-nums">
            <span>
              Day {Math.min(campaign.durationDays, Math.max(1, campaign.daysElapsed))}/{campaign.durationDays}
            </span>
            <span className="text-zinc-600">·</span>
            <span>
              {campaign.isPastEndDate
                ? 'Window ended'
                : `${campaign.daysRemaining} ${campaign.daysRemaining === 1 ? 'day' : 'days'} left`}
            </span>
            <span className="text-zinc-600">·</span>
            <span>
              {formatShortDate(campaign.startsAt)} – {formatShortDate(campaign.endsAt)}
            </span>
            <span className="text-zinc-600">·</span>
            <span>
              Quests {questsDone}/{campaign.quests.length}
            </span>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-1.5 shrink-0">
          {onStartDrip && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onStartDrip(campaign)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-indigo-500/50 bg-indigo-950/40 hover:bg-indigo-950/70 text-indigo-200 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
            >
              <CalendarPlus className="w-3 h-3" />
              <span>Start Drip</span>
            </button>
          )}

          {!isEditing && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                setEditTitle(campaign.title);
                setEditTarget(String(campaign.targetValue));
                setEditNotes(campaign.scheduleNotes ?? '');
                setIsEditing(true);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-800 bg-zinc-950/70 text-zinc-300 hover:text-zinc-100 hover:border-zinc-700 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
            >
              <Pencil className="w-3 h-3" />
              <span>Edit</span>
            </button>
          )}

          {confirmComplete ? (
            <div className="inline-flex items-center gap-1 bg-zinc-950 border border-zinc-700 rounded-lg p-0.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={async () => {
                  await onComplete(campaign.id);
                  setConfirmComplete(false);
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
              >
                <Check className="w-3 h-3" />
                <span>Archive Now</span>
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => setConfirmComplete(false)}
                className="p-1 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                aria-label="Cancel archive"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                setConfirmDelete(false);
                setConfirmComplete(true);
              }}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                campaign.progressPct >= 100 || campaign.isPastEndDate
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                  : 'border border-zinc-800 bg-zinc-950/70 text-zinc-300 hover:text-zinc-100 hover:border-zinc-700'
              }`}
            >
              <Trophy className="w-3 h-3" />
              <span>Complete Campaign</span>
            </button>
          )}

          {confirmDelete ? (
            <div className="inline-flex items-center gap-1 bg-zinc-950 border border-rose-500/40 rounded-lg p-0.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={async () => {
                  await onDelete(campaign.id);
                  setConfirmDelete(false);
                }}
                className="px-2 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-medium cursor-pointer"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="p-1 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                aria-label="Cancel delete"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                setConfirmComplete(false);
                setConfirmDelete(true);
              }}
              title="Delete campaign"
              aria-label="Delete campaign"
              className="p-1.5 rounded-lg border border-zinc-800 bg-zinc-950/70 text-zinc-500 hover:text-rose-400 hover:border-zinc-700 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Inline Edit Drawer */}
      {isEditing && (
        <form
          onSubmit={handleSaveEdit}
          className="rounded-lg bg-zinc-950/80 border border-zinc-800 p-3 grid grid-cols-1 sm:grid-cols-3 gap-2.5"
        >
          <label className="space-y-1">
            <span className="text-[11px] text-zinc-400">Campaign Title</span>
            <input
              type="text"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              maxLength={120}
              className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-zinc-100 text-xs focus:outline-none focus:border-indigo-500"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-zinc-400">
              Target ({campaign.lowerIsBetter ? 'lower rank is better' : campaign.unitLabel})
            </span>
            <input
              type="number"
              value={editTarget}
              onChange={(e) => setEditTarget(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-zinc-100 text-xs font-mono tabular-nums focus:outline-none focus:border-indigo-500"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-zinc-400">Schedule Cadence Notes</span>
            <input
              type="text"
              value={editNotes}
              onChange={(e) => setEditNotes(e.target.value)}
              placeholder="e.g. Tue/Thu/Sun evenings"
              className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-zinc-100 text-xs focus:outline-none focus:border-indigo-500"
            />
          </label>
          <div className="sm:col-span-3 flex items-center justify-end gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => setIsEditing(false)}
              className="px-2.5 py-1 rounded-lg text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isBusy}
              className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
            >
              Save Changes
            </button>
          </div>
        </form>
      )}

      {/* Segmented Arcade/Tactical Checkpoint Meter */}
      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-2.5 font-mono tabular-nums">
            <span className={`${compact ? 'text-xl' : 'text-2xl'} font-semibold text-zinc-100`}>
              {formatCampaignMetricValue(campaign.currentValue, campaign.metricKind, campaign.unitLabel)}
            </span>
            <span className="text-zinc-500 text-xs">
              / {formatCampaignMetricValue(campaign.targetValue, campaign.metricKind)}
            </span>
            <span className="text-[11px] text-zinc-400">({formatCampaignDelta(campaign)})</span>
          </div>

          <div className="flex items-center gap-2 font-mono tabular-nums">
            {campaign.overdrivePct > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-300">
                <Flame className="w-3.5 h-3.5" />
                Overdrive +{campaign.overdrivePct}%
              </span>
            )}
            <span className={`text-sm font-semibold ${pace.textClass}`}>
              {campaign.progressPct}%
            </span>
          </div>
        </div>

        {/* 4 Segmented Checkpoints (25 / 50 / 75 / 100%) */}
        <div className="grid grid-cols-4 gap-1.5">
          {CHECKPOINTS.map((cp, idx) => {
            const segStart = idx * 25;
            const segFill = Math.min(100, Math.max(0, ((clampedPct - segStart) / 25) * 100));
            const reached = clampedPct >= cp;
            return (
              <div key={cp} className="space-y-1">
                <div className="h-2 rounded-sm bg-zinc-950 border border-zinc-800 overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${pace.barClass}`}
                    style={{ width: `${segFill}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] font-mono tabular-nums">
                  <span className={reached ? 'text-zinc-300' : 'text-zinc-600'}>CP {idx + 1}</span>
                  <span className={reached ? pace.textClass : 'text-zinc-600'}>
                    {reached ? <CheckCircle2 className="w-3 h-3 inline" /> : `${cp}%`}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Overdrive Bonus Bar when past 100% */}
        {campaign.overdrivePct > 0 && (
          <div className="h-1.5 rounded-sm bg-zinc-950 border border-amber-500/30 overflow-hidden">
            <div
              className="h-full bg-amber-400 transition-all duration-300"
              style={{ width: `${Math.min(100, campaign.overdrivePct)}%` }}
            />
          </div>
        )}
      </div>

      {/* Key Metric Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-0.5">
        <div className="rounded-lg bg-zinc-950/60 border border-zinc-800/80 px-3 py-2">
          <div className="text-[10px] uppercase tracking-wider text-zinc-500">Baseline</div>
          <div className="mt-0.5 text-xs font-mono tabular-nums font-medium text-zinc-200">
            {formatCampaignMetricValue(campaign.baselineValue, campaign.metricKind, campaign.unitLabel)}
          </div>
        </div>
        <div className="rounded-lg bg-zinc-950/60 border border-zinc-800/80 px-3 py-2">
          <div className="text-[10px] uppercase tracking-wider text-zinc-500">Expected Pace</div>
          <div className="mt-0.5 text-xs font-mono tabular-nums font-medium text-zinc-200">
            {campaign.expectedPacePct}% today
          </div>
        </div>
        <div className="rounded-lg bg-zinc-950/60 border border-zinc-800/80 px-3 py-2">
          <div className="text-[10px] uppercase tracking-wider text-zinc-500">Projected Finish</div>
          <div className="mt-0.5 text-xs font-mono tabular-nums font-medium text-zinc-200">
            {campaign.projectedFinishValue !== null
              ? formatCampaignMetricValue(campaign.projectedFinishValue, campaign.metricKind)
              : 'Collecting data'}
          </div>
        </div>
        <div className="rounded-lg bg-zinc-950/60 border border-zinc-800/80 px-3 py-2">
          <div className="text-[10px] uppercase tracking-wider text-zinc-500">Cadence</div>
          <div className="mt-0.5 text-xs text-zinc-300 truncate" title={campaign.scheduleNotes ?? ''}>
            {campaign.scheduleNotes || 'Flexible schedule'}
          </div>
        </div>
      </div>

      {/* Ghost-Pace Sparkline */}
      <CivitaiCampaignPaceChart
        series={campaign.paceSeries}
        metricKind={campaign.metricKind}
        unitLabel={campaign.unitLabel}
        lowerIsBetter={campaign.lowerIsBetter}
        paceStatus={campaign.paceStatus}
        compact={compact}
      />
    </section>
  );
};
