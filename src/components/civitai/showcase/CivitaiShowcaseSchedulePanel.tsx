import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  Check,
  Loader2,
  Lock,
  Sparkles,
} from 'lucide-react';
import { api } from '../../../api/client.ts';
import type { AppToastMessage } from '../../../shared/types.ts';
import type {
  CivitaiProfileSectionSetting,
  CivitaiShowcaseCatalogItem,
  CivitaiShowcaseScheduleActionType,
  CivitaiShowcaseScheduleRecord,
  CivitaiShowcaseSection,
} from '../../../shared/civitaiShowcaseTypes.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';
import {
  formatDateTimeLabel,
  getDefaultScheduleLocalValue,
  localDateTimeToIso,
  toDateTimeLocalValue,
} from '../upload/civitaiUploadHelpers.ts';
import { notifyCivitaiShowcaseSchedulesChanged } from './civitaiShowcaseCache.ts';
import {
  formatShortScheduleBadge,
  getShowcaseReleaseLock,
} from './civitaiShowcaseReleaseUtils.ts';
import {
  CivitaiShowcaseScheduleQueueList,
  type UnifiedScheduleEditPayload,
} from './CivitaiShowcaseScheduleQueueList.tsx';

interface CivitaiShowcaseSchedulePanelProps {
  selectedSection: CivitaiShowcaseSection | null;
  selectedSetting: CivitaiProfileSectionSetting | null;
  catalogItems?: CivitaiShowcaseCatalogItem[];
  sectionExistsOnCivitai: boolean;
  schedules: CivitaiShowcaseScheduleRecord[];
  isLoading: boolean;
  onSchedulesChanged: () => Promise<void> | void;
  onShowcaseExecuted: () => Promise<void> | void;
  onSectionScheduled?: (sectionId: string, actionType: CivitaiShowcaseScheduleActionType) => void;
  onOpenScheduleTab?: () => void;
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
}

function getDefaultFinishLocalValue(startLocal: string): string {
  const baseMs = Date.parse(startLocal);
  const start = Number.isFinite(baseMs) ? baseMs : Date.now();
  return toDateTimeLocalValue(new Date(start + 7 * 24 * 60 * 60 * 1000));
}

function toSafeLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : toDateTimeLocalValue(d);
}

/**
 * Unified Start & Finish scheduling panel inside the Showcase Manager tab.
 * Shows Start (disabled when already live & visible on Civitai) alongside the optional
 * Finish (Hide / Delete) schedule, plus the pending/recent queue below.
 */
export const CivitaiShowcaseSchedulePanel: React.FC<CivitaiShowcaseSchedulePanelProps> = ({
  selectedSection,
  selectedSetting,
  catalogItems = [],
  sectionExistsOnCivitai,
  schedules,
  isLoading,
  onSchedulesChanged,
  onShowcaseExecuted,
  onSectionScheduled,
  onOpenScheduleTab,
  onPushToast,
}) => {
  const [startLocal, setStartLocal] = useState<string>(getDefaultScheduleLocalValue);
  const [enableFinish, setEnableFinish] = useState<boolean>(false);
  const [finishAction, setFinishAction] = useState<'hide' | 'delete'>('hide');
  const [finishLocal, setFinishLocal] = useState<string>(() =>
    getDefaultFinishLocalValue(getDefaultScheduleLocalValue())
  );
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const releaseLock = useMemo(
    () => (selectedSection ? getShowcaseReleaseLock(selectedSection.items, catalogItems) : null),
    [selectedSection, catalogItems]
  );

  // Inspect existing pending/completed jobs for the selected section so the bar pre-fills & updates in place
  const { pendingStartJob, pendingFinishJob, completedStartJob } = useMemo(() => {
    if (!selectedSection) {
      return { pendingStartJob: null, pendingFinishJob: null, completedStartJob: null };
    }
    let pStart: CivitaiShowcaseScheduleRecord | null = null;
    let pFinish: CivitaiShowcaseScheduleRecord | null = null;
    let cStart: CivitaiShowcaseScheduleRecord | null = null;

    for (const s of schedules) {
      const secId = s.payload.section?.id || s.payload.sectionId;
      if (secId !== selectedSection.id) continue;

      const isStart =
        s.actionType === 'upsert_section' ||
        (s.actionType === 'set_visibility' && s.payload.enabled === true);
      const isFinish =
        s.actionType === 'delete_section' ||
        (s.actionType === 'set_visibility' && s.payload.enabled === false);

      if (s.status === 'pending' || s.status === 'failed') {
        if (isStart && !pStart) pStart = s;
        if (isFinish && !pFinish) pFinish = s;
      } else if (s.status === 'completed' && isStart) {
        if (!cStart || Date.parse(s.executedAt ?? s.scheduledAt) > Date.parse(cStart.executedAt ?? cStart.scheduledAt)) {
          cStart = s;
        }
      }
    }
    return { pendingStartJob: pStart, pendingFinishJob: pFinish, completedStartJob: cStart };
  }, [schedules, selectedSection]);

  const isLiveAndVisible = sectionExistsOnCivitai && selectedSetting?.enabled !== false;
  const isStartDisabled = isLiveAndVisible && !pendingStartJob;
  const hasExistingSchedule = Boolean(pendingStartJob || pendingFinishJob);
  const releaseNounPlural =
    selectedSection?.type === 'Image' ? 'Photos' : `${selectedSection?.type ?? 'Item'}s`;

  const minStartLocal = useMemo(() => {
    if (isStartDisabled || !releaseLock) return undefined;
    return toDateTimeLocalValue(new Date(releaseLock.earliestAllowedMs));
  }, [isStartDisabled, releaseLock]);

  // Sync form inputs whenever the user selects a different section or its queued jobs change
  const syncKey = [
    selectedSection?.id ?? '',
    isLiveAndVisible ? '1' : '0',
    pendingStartJob?.id ?? '',
    pendingStartJob?.scheduledAt ?? '',
    pendingFinishJob?.id ?? '',
    pendingFinishJob?.actionType ?? '',
    pendingFinishJob?.scheduledAt ?? '',
    completedStartJob?.id ?? '',
  ].join('|');

  useEffect(() => {
    setLocalError(null);
    let nextStart = getDefaultScheduleLocalValue();
    if (pendingStartJob) {
      nextStart = toSafeLocalInput(pendingStartJob.scheduledAt) || nextStart;
    } else if (isLiveAndVisible) {
      nextStart = completedStartJob
        ? toSafeLocalInput(completedStartJob.executedAt ?? completedStartJob.scheduledAt)
        : '';
    } else if (releaseLock) {
      nextStart = toDateTimeLocalValue(new Date(releaseLock.earliestAllowedMs));
    }
    setStartLocal(nextStart);

    if (pendingFinishJob) {
      setEnableFinish(true);
      setFinishAction(pendingFinishJob.actionType === 'delete_section' ? 'delete' : 'hide');
      setFinishLocal(
        toSafeLocalInput(pendingFinishJob.scheduledAt) ||
          getDefaultFinishLocalValue(nextStart || getDefaultScheduleLocalValue())
      );
    } else if (isLiveAndVisible) {
      setEnableFinish(true);
      setFinishAction('hide');
      setFinishLocal(getDefaultFinishLocalValue(getDefaultScheduleLocalValue()));
    } else {
      setEnableFinish(false);
      setFinishAction('hide');
      setFinishLocal(getDefaultFinishLocalValue(nextStart || getDefaultScheduleLocalValue()));
    }
  }, [syncKey]);

  // Auto-advance editable start time if unreleased scheduled items push the earliest valid time forward
  useEffect(() => {
    if (isStartDisabled || !releaseLock) return;
    const currentIso = localDateTimeToIso(startLocal);
    const currentMs = currentIso ? Date.parse(currentIso) : NaN;
    if (!Number.isFinite(currentMs) || currentMs < releaseLock.earliestAllowedMs) {
      const snappedLocal = toDateTimeLocalValue(new Date(releaseLock.earliestAllowedMs));
      setStartLocal(snappedLocal);
      if (enableFinish) {
        const endIso = localDateTimeToIso(finishLocal);
        if (!endIso || Date.parse(endIso) <= releaseLock.earliestAllowedMs) {
          setFinishLocal(getDefaultFinishLocalValue(snappedLocal));
        }
      }
    }
  }, [isStartDisabled, releaseLock, startLocal, enableFinish, finishLocal]);

  /** Creates a standalone Hide or Delete finish job for a section. */
  const createFinishJob = async (
    sectionId: string,
    sectionTitle: string,
    action: 'hide' | 'delete',
    finishIso: string
  ) => {
    if (action === 'delete') {
      await api.createCivitaiShowcaseSchedule({
        actionType: 'delete_section',
        scheduledAt: finishIso,
        payload: { sectionId, sectionTitle },
      });
    } else {
      await api.createCivitaiShowcaseSchedule({
        actionType: 'set_visibility',
        scheduledAt: finishIso,
        payload: { sectionId, sectionTitle, enabled: false },
      });
    }
  };

  /** Syncs an existing or new finish job to match the requested enabled/action/time state. */
  const syncFinishJob = async (
    sectionId: string,
    sectionTitle: string,
    existing: CivitaiShowcaseScheduleRecord | null,
    enabled: boolean,
    action: 'hide' | 'delete',
    finishIso: string | null
  ) => {
    if (!enabled) {
      if (existing) await api.deleteCivitaiShowcaseSchedule(existing.id);
      return;
    }
    if (!finishIso) return;
    if (!existing) {
      await createFinishJob(sectionId, sectionTitle, action, finishIso);
      return;
    }
    const existingAction = existing.actionType === 'delete_section' ? 'delete' : 'hide';
    if (existingAction === action) {
      await api.updateCivitaiShowcaseSchedule(existing.id, { scheduledAt: finishIso });
    } else {
      await api.deleteCivitaiShowcaseSchedule(existing.id);
      await createFinishJob(sectionId, sectionTitle, action, finishIso);
    }
  };

  /** Saves the unified Start + Finish bar (updating existing jobs or queuing new ones). */
  const saveUnifiedSchedule = async (overrideStartIso?: string) => {
    if (!selectedSection || isSubmitting) return;
    setLocalError(null);
    const sectionTitle = selectedSection.title.trim() || selectedSection.id;

    // Live & visible section: only manage the Finish (Hide / Delete) schedule
    if (isStartDisabled) {
      if (!enableFinish) {
        if (!pendingFinishJob) {
          setLocalError('Check "Schedule finish" to schedule a Hide or Delete time.');
          return;
        }
        setIsSubmitting(true);
        try {
          await api.deleteCivitaiShowcaseSchedule(pendingFinishJob.id);
          notifyCivitaiShowcaseSchedulesChanged();
          await onSchedulesChanged();
          onPushToast?.(`Cleared scheduled finish for "${sectionTitle}".`, 'info');
        } catch (err: unknown) {
          const msg = getErrorMessage(err, 'Failed to clear scheduled finish.');
          setLocalError(msg);
          onPushToast?.(msg, 'error');
        } finally {
          setIsSubmitting(false);
        }
        return;
      }

      const finishIso = localDateTimeToIso(finishLocal);
      if (!finishIso || Date.parse(finishIso) <= Date.now()) {
        setLocalError('Choose a future finish date and time.');
        return;
      }

      setIsSubmitting(true);
      try {
        await syncFinishJob(
          selectedSection.id,
          sectionTitle,
          pendingFinishJob,
          true,
          finishAction,
          finishIso
        );
        notifyCivitaiShowcaseSchedulesChanged();
        await onSchedulesChanged();
        const when = formatDateTimeLabel(finishIso) ?? finishIso;
        onPushToast?.(
          `Scheduled ${finishAction === 'delete' ? 'deletion' : 'hiding'} of "${sectionTitle}" for ${when}.`,
          'success'
        );
      } catch (err: unknown) {
        const msg = getErrorMessage(err, 'Failed to schedule finish action.');
        setLocalError(msg);
        onPushToast?.(msg, 'error');
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    // Start is editable (draft, hidden, or already-queued section)
    const startIso = overrideStartIso ?? localDateTimeToIso(startLocal);
    if (!startIso || Date.parse(startIso) <= Date.now()) {
      setLocalError('Choose a future start date and time.');
      return;
    }
    if (releaseLock && Date.parse(startIso) < releaseLock.earliestAllowedMs) {
      setLocalError(
        `Locked until ${formatShortScheduleBadge(releaseLock.earliestAllowedIso)} (+2m after your last scheduled ${selectedSection.type === 'Image' ? 'photo' : selectedSection.type.toLowerCase()}).`
      );
      return;
    }

    let finishIso: string | null = null;
    if (enableFinish) {
      finishIso = localDateTimeToIso(finishLocal);
      if (!finishIso || Date.parse(finishIso) <= Date.parse(startIso)) {
        setLocalError('Finish time must be after the start time.');
        return;
      }
    }

    setIsSubmitting(true);
    try {
      const settingPayload: CivitaiProfileSectionSetting = {
        key: `custom:${selectedSection.id}`,
        enabled: true,
        width: selectedSetting?.width ?? 'full',
      };

      if (pendingStartJob) {
        await api.updateCivitaiShowcaseSchedule(pendingStartJob.id, {
          scheduledAt: startIso,
          ...(pendingStartJob.actionType === 'upsert_section'
            ? {
                payload: {
                  ...pendingStartJob.payload,
                  section: selectedSection,
                  setting: settingPayload,
                },
              }
            : {}),
        });
        await syncFinishJob(
          selectedSection.id,
          sectionTitle,
          pendingFinishJob,
          enableFinish,
          finishAction,
          finishIso
        );
      } else {
        await api.createCivitaiShowcaseSchedule({
          actionType: 'upsert_section',
          scheduledAt: startIso,
          autoHideAt: !pendingFinishJob ? finishIso : null,
          autoFinishAction: finishAction,
          payload: { section: selectedSection, setting: settingPayload },
        });
        if (pendingFinishJob) {
          await syncFinishJob(
            selectedSection.id,
            sectionTitle,
            pendingFinishJob,
            enableFinish,
            finishAction,
            finishIso
          );
        }
      }

      notifyCivitaiShowcaseSchedulesChanged();
      await onSchedulesChanged();
      if (!pendingStartJob) {
        onSectionScheduled?.(selectedSection.id, 'upsert_section');
      }
      const when = formatDateTimeLabel(startIso) ?? startIso;
      onPushToast?.(
        pendingStartJob
          ? `Updated schedule for "${sectionTitle}".`
          : finishIso
          ? `Scheduled "${sectionTitle}" for ${when} (auto-${finishAction} enabled).`
          : `Scheduled "${sectionTitle}" for ${when}.`,
        'success'
      );
    } catch (err: unknown) {
      const msg = getErrorMessage(err, 'Failed to save showcase schedule.');
      setLocalError(msg);
      onPushToast?.(msg, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  /** One-click publish sync: snaps Start to +2m after the latest scheduled photo/model and saves. */
  const handleReleaseWithItems = async () => {
    if (!selectedSection || !releaseLock || isSubmitting) return;
    setStartLocal(toDateTimeLocalValue(new Date(releaseLock.earliestAllowedMs)));
    await saveUnifiedSchedule(releaseLock.earliestAllowedIso);
  };

  const handleSaveQueueEdit = async (
    item: CivitaiShowcaseScheduleRecord,
    edit: UnifiedScheduleEditPayload
  ) => {
    if (busyId !== null) return;
    setBusyId(item.id);
    setLocalError(null);
    try {
      if (item.actionType === 'upsert_section') {
        await api.updateCivitaiShowcaseSchedule(item.id, { scheduledAt: edit.scheduledAtIso });
        const sectionId = item.payload.section?.id;
        const sectionTitle = item.payload.section?.title?.trim() || sectionId || 'Showcase';
        if (sectionId) {
          await syncFinishJob(
            sectionId,
            sectionTitle,
            edit.pairedFinishJob ?? null,
            Boolean(edit.finishEnabled),
            edit.finishAction ?? 'hide',
            edit.finishAtIso ?? null
          );
        }
      } else if (edit.standaloneFinishAction && item.payload.sectionId) {
        await syncFinishJob(
          item.payload.sectionId,
          item.payload.sectionTitle?.trim() || item.payload.sectionId,
          item,
          true,
          edit.standaloneFinishAction,
          edit.scheduledAtIso
        );
      } else {
        await api.updateCivitaiShowcaseSchedule(item.id, { scheduledAt: edit.scheduledAtIso });
      }

      notifyCivitaiShowcaseSchedulesChanged();
      await onSchedulesChanged();
      onPushToast?.(`Updated schedule for "${item.title}".`, 'success');
    } catch (err: unknown) {
      const msg = getErrorMessage(err, 'Failed to update schedule.');
      setLocalError(msg);
      onPushToast?.(msg, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (item: CivitaiShowcaseScheduleRecord) => {
    if (busyId !== null) return;
    setBusyId(item.id);
    setLocalError(null);
    try {
      await api.runCivitaiShowcaseScheduleNow(item.id);
      notifyCivitaiShowcaseSchedulesChanged();
      await Promise.all([onSchedulesChanged(), onShowcaseExecuted()]);
      onPushToast?.(`Executed "${item.title}" on Civitai.`, 'success');
    } catch (err: unknown) {
      const msg = getErrorMessage(err, 'Failed to run scheduled showcase update.');
      setLocalError(msg);
      await onSchedulesChanged();
      onPushToast?.(msg, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: CivitaiShowcaseScheduleRecord) => {
    if (busyId !== null) return;
    setBusyId(item.id);
    setLocalError(null);
    try {
      await api.deleteCivitaiShowcaseSchedule(item.id);
      notifyCivitaiShowcaseSchedulesChanged();
      await onSchedulesChanged();
      onPushToast?.(`Removed scheduled job "${item.title}".`, 'info');
    } catch (err: unknown) {
      setLocalError(getErrorMessage(err, 'Failed to remove schedule.'));
    } finally {
      setBusyId(null);
    }
  };

  const submitLabel = isStartDisabled
    ? enableFinish
      ? pendingFinishJob
        ? 'Update Finish'
        : finishAction === 'delete'
        ? 'Schedule Delete'
        : 'Schedule Hide'
      : pendingFinishJob
      ? 'Clear Finish'
      : 'Schedule Finish'
    : hasExistingSchedule
    ? 'Update Schedule'
    : enableFinish
    ? 'Queue Start & Finish'
    : 'Queue Schedule';

  return (
    <div className="bg-zinc-900 border border-violet-500/35 rounded-xl p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-zinc-800">
        <div className="flex items-center gap-2">
          <CalendarClock className="w-4 h-4 text-violet-400 shrink-0" />
          <div>
            <h3 className="text-xs font-semibold text-zinc-100">Couchy Showcase Scheduler</h3>
            <p className="text-[11px] text-zinc-400">
              Schedule start &amp; finish times (hide or permanently delete) while Couchy is online.
            </p>
          </div>
        </div>
        {onOpenScheduleTab && (
          <button
            type="button"
            onClick={onOpenScheduleTab}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-violet-500/50 text-[11px] text-violet-300 hover:text-violet-200 cursor-pointer transition-colors"
          >
            <CalendarDays className="w-3.5 h-3.5" />
            <span>Open Release Calendar</span>
          </button>
        )}
      </div>

      {/* Single unified Start & Finish schedule bar for the selected section */}
      {selectedSection ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void saveUnifiedSchedule();
          }}
          className="rounded-lg bg-zinc-950/75 border border-zinc-800 p-3 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-zinc-200">
              Schedule <span className="text-violet-300">“{selectedSection.title || 'Untitled'}”</span>
            </span>
            {isLiveAndVisible ? (
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/35 text-[10px] font-medium text-emerald-300">
                Live on Civitai
              </span>
            ) : pendingStartJob ? (
              <span className="px-2 py-0.5 rounded-md bg-violet-500/15 border border-violet-500/35 text-[10px] font-medium text-violet-200">
                Scheduled
              </span>
            ) : null}
          </div>

          {!isStartDisabled && releaseLock && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg bg-violet-950/35 border border-violet-500/45 text-[11px] text-violet-200">
              <div className="flex items-start gap-2 min-w-0 flex-1">
                <Lock className="w-3.5 h-3.5 text-violet-300 shrink-0 mt-0.5" />
                <div>
                  <div>
                    Waiting on{' '}
                    <span className="font-semibold text-white">
                      {releaseLock.unreleasedItems.length}
                    </span>{' '}
                    scheduled {releaseNounPlural.toLowerCase()}. Last releases{' '}
                    <span className="font-mono text-violet-100">
                      {formatShortScheduleBadge(releaseLock.latestReleaseIso)}
                    </span>{' '}
                    ({releaseLock.latestItem.title}).
                  </div>
                  <div className="text-[10px] text-violet-300/90 mt-0.5">
                    Start time is locked until{' '}
                    <span className="font-mono text-violet-100">
                      {formatShortScheduleBadge(releaseLock.earliestAllowedIso)}
                    </span>{' '}
                    (+2m safety buffer, with automatic retry if Civitai lags).
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => void handleReleaseWithItems()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-500 hover:bg-violet-400 text-zinc-950 text-xs font-semibold shrink-0 disabled:opacity-50 cursor-pointer transition-colors"
              >
                {isSubmitting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                <span>Release with {releaseNounPlural} (+2m)</span>
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-[10px] font-medium text-zinc-400 mb-1">
                {isStartDisabled ? 'Start (Already Live)' : 'Start (Go Live At)'}
              </label>
              <input
                type="datetime-local"
                value={startLocal}
                disabled={isStartDisabled}
                min={minStartLocal}
                title={
                  isStartDisabled
                    ? 'This showcase section is already live on Civitai; adjust its finish schedule to hide or delete it.'
                    : undefined
                }
                onChange={(e) => {
                  setStartLocal(e.target.value);
                  setLocalError(null);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-violet-500 disabled:opacity-45 disabled:cursor-not-allowed"
              />
            </div>

            <div className="flex flex-wrap items-end gap-2.5">
              <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer pb-2">
                <input
                  type="checkbox"
                  checked={enableFinish}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setEnableFinish(next);
                    setLocalError(null);
                    if (next && !finishLocal) {
                      setFinishLocal(
                        getDefaultFinishLocalValue(startLocal || getDefaultScheduleLocalValue())
                      );
                    }
                  }}
                  className="rounded border-zinc-700 bg-zinc-900 text-violet-500"
                />
                <span>Schedule finish</span>
              </label>

              {enableFinish && (
                <>
                  <div>
                    <label className="block text-[10px] font-medium text-zinc-400 mb-1">
                      Finish Action
                    </label>
                    <div className="inline-flex rounded-lg bg-zinc-900 border border-zinc-700 p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setFinishAction('hide')}
                        className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                          finishAction === 'hide'
                            ? 'bg-amber-600 text-white font-medium'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        Hide
                      </button>
                      <button
                        type="button"
                        onClick={() => setFinishAction('delete')}
                        className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                          finishAction === 'delete'
                            ? 'bg-rose-600 text-white font-medium'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[10px] font-medium text-zinc-400 mb-1">
                      {finishAction === 'delete' ? 'Delete At' : 'Hide At'}
                    </label>
                    <input
                      type="datetime-local"
                      value={finishLocal}
                      min={!isStartDisabled && startLocal ? startLocal : undefined}
                      onChange={(e) => {
                        setFinishLocal(e.target.value);
                        setLocalError(null);
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                    />
                  </div>
                </>
              )}
            </div>

            <button
              type="submit"
              disabled={isSubmitting || (isStartDisabled && !enableFinish && !pendingFinishJob)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium disabled:opacity-45 cursor-pointer transition-colors"
            >
              {isSubmitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : hasExistingSchedule ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <CalendarClock className="w-3.5 h-3.5" />
              )}
              <span>{submitLabel}</span>
            </button>
          </div>
        </form>
      ) : (
        <div className="text-[11px] text-zinc-500">
          Select a showcase section below to schedule its start and finish times.
        </div>
      )}

      {localError && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-rose-950/40 border border-rose-800/60 text-xs text-rose-200">
          <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
          <span>{localError}</span>
        </div>
      )}

      {/* Active & Recent Queue with unified Edit control */}
      <CivitaiShowcaseScheduleQueueList
        schedules={schedules}
        isLoading={isLoading}
        busyId={busyId}
        onSaveEdit={handleSaveQueueEdit}
        onRunNow={handleRunNow}
        onDelete={handleDelete}
      />
    </div>
  );
};
