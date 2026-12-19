import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '../../api/client.ts';
import type { AppToastMessage } from '../../shared/types.ts';
import type {
  CivitaiProfileSectionSetting,
  CivitaiShowcaseCatalogItem,
  CivitaiShowcaseScheduleActionType,
  CivitaiShowcaseScheduleRecord,
  CivitaiShowcaseSection,
} from '../../shared/civitaiShowcaseTypes.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';
import {
  formatDateTimeLabel,
  getDefaultScheduleLocalValue,
  localDateTimeToIso,
  toDateTimeLocalValue,
} from './civitaiUploadHelpers.ts';
import { notifyCivitaiShowcaseSchedulesChanged } from './civitaiShowcaseCache.ts';
import {
  formatShortScheduleBadge,
  getShowcaseReleaseLock,
} from './civitaiShowcaseReleaseUtils.ts';
import {
  CivitaiShowcaseScheduleQueueList,
  type UnifiedScheduleEditPayload,
} from './CivitaiShowcaseScheduleQueueList.tsx';

type ScheduleMode = 'publish' | 'hide' | 'delete';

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

/**
 * Scheduling panel inside the Showcase Manager tab.
 * Supports Start & Finish scheduling (Publish/Show paired with Hide or Delete), standalone Hide/Delete
 * for live or queued sections, release-time lockouts, and inline queue rescheduling.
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
  const [mode, setMode] = useState<ScheduleMode>('publish');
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
    () =>
      selectedSection ? getShowcaseReleaseLock(selectedSection.items, catalogItems) : null,
    [selectedSection, catalogItems]
  );

  // Detect if the selected section already has a pending Publish job so Hide/Delete can be queued too
  const pendingPublishForSelected = useMemo(() => {
    if (!selectedSection) return null;
    return (
      schedules.find(
        (s) =>
          (s.status === 'pending' || s.status === 'failed') &&
          s.actionType === 'upsert_section' &&
          s.payload.section?.id === selectedSection.id
      ) ?? null
    );
  }, [schedules, selectedSection]);

  const canScheduleFinishMode = sectionExistsOnCivitai || Boolean(pendingPublishForSelected);

  // If the section is not yet live on Civitai, a standalone Hide/Delete must happen after its queued Publish
  const minFinishModeMs = useMemo(() => {
    if (sectionExistsOnCivitai || !pendingPublishForSelected) return null;
    const ms = Date.parse(pendingPublishForSelected.scheduledAt);
    return Number.isFinite(ms) ? ms + 60 * 1000 : null;
  }, [sectionExistsOnCivitai, pendingPublishForSelected]);

  const minStartLocal = useMemo(() => {
    if (mode === 'publish' && releaseLock) {
      return toDateTimeLocalValue(new Date(releaseLock.earliestAllowedMs));
    }
    if ((mode === 'hide' || mode === 'delete') && minFinishModeMs) {
      return toDateTimeLocalValue(new Date(minFinishModeMs));
    }
    return undefined;
  }, [mode, releaseLock, minFinishModeMs]);

  const releaseNounPlural =
    selectedSection?.type === 'Image' ? 'Photos' : `${selectedSection?.type ?? 'Item'}s`;

  // Reset to publish mode if switching to a brand-new section that is neither live nor queued
  useEffect(() => {
    if (!canScheduleFinishMode && (mode === 'hide' || mode === 'delete')) {
      setMode('publish');
    }
  }, [canScheduleFinishMode, mode]);

  // Auto-advance the start picker whenever unreleased items or a queued publish push the floor forward
  useEffect(() => {
    const floorMs =
      mode === 'publish' && releaseLock
        ? releaseLock.earliestAllowedMs
        : (mode === 'hide' || mode === 'delete') && minFinishModeMs
        ? minFinishModeMs
        : null;
    if (!floorMs) return;

    const currentIso = localDateTimeToIso(startLocal);
    const currentMs = currentIso ? Date.parse(currentIso) : NaN;
    if (!Number.isFinite(currentMs) || currentMs < floorMs) {
      const snappedLocal = toDateTimeLocalValue(
        new Date(mode === 'publish' ? floorMs : floorMs + 7 * 24 * 60 * 60 * 1000)
      );
      setStartLocal(snappedLocal);
      if (mode === 'publish' && enableFinish) {
        const endIso = localDateTimeToIso(finishLocal);
        if (!endIso || Date.parse(endIso) <= floorMs) {
          setFinishLocal(getDefaultFinishLocalValue(snappedLocal));
        }
      }
    }
  }, [mode, releaseLock, minFinishModeMs, startLocal, enableFinish, finishLocal]);

  const submitSectionSchedule = async (
    targetMode: ScheduleMode,
    startIso: string,
    pairedFinishIso: string | null,
    pairedFinishAction: 'hide' | 'delete'
  ) => {
    if (!selectedSection || isSubmitting) return;
    setIsSubmitting(true);
    try {
      const sectionTitle = selectedSection.title.trim() || selectedSection.id;
      if (targetMode === 'hide') {
        await api.createCivitaiShowcaseSchedule({
          actionType: 'set_visibility',
          scheduledAt: startIso,
          payload: {
            sectionId: selectedSection.id,
            sectionTitle,
            enabled: false,
          },
        });
      } else if (targetMode === 'delete') {
        await api.createCivitaiShowcaseSchedule({
          actionType: 'delete_section',
          scheduledAt: startIso,
          payload: {
            sectionId: selectedSection.id,
            sectionTitle,
          },
        });
      } else {
        await api.createCivitaiShowcaseSchedule({
          actionType: 'upsert_section',
          scheduledAt: startIso,
          autoHideAt: pairedFinishIso,
          autoFinishAction: pairedFinishAction,
          payload: {
            section: selectedSection,
            setting: {
              key: `custom:${selectedSection.id}`,
              enabled: true,
              width: selectedSetting?.width ?? 'full',
            },
          },
        });
      }
      notifyCivitaiShowcaseSchedulesChanged();
      await onSchedulesChanged();
      const queuedAction: CivitaiShowcaseScheduleActionType =
        targetMode === 'delete'
          ? 'delete_section'
          : targetMode === 'hide'
          ? 'set_visibility'
          : 'upsert_section';
      onSectionScheduled?.(selectedSection.id, queuedAction);
      const when = formatDateTimeLabel(startIso) ?? startIso;
      if (targetMode === 'delete') {
        onPushToast?.(`Scheduled deletion of "${sectionTitle}" for ${when}.`, 'success');
      } else if (targetMode === 'hide') {
        onPushToast?.(`Scheduled hiding "${sectionTitle}" for ${when}.`, 'success');
      } else if (pairedFinishIso) {
        onPushToast?.(
          `Scheduled "${sectionTitle}" for ${when} (auto-${pairedFinishAction} enabled).`,
          'success'
        );
      } else {
        onPushToast?.(`Scheduled "${sectionTitle}" for ${when}.`, 'success');
      }
    } catch (err: unknown) {
      const msg = getErrorMessage(err, 'Failed to schedule showcase update.');
      setLocalError(msg);
      onPushToast?.(msg, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleScheduleSection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSection || isSubmitting) return;
    setLocalError(null);

    const startIso = localDateTimeToIso(startLocal);
    if (!startIso || Date.parse(startIso) <= Date.now()) {
      setLocalError('Choose a future date and time.');
      return;
    }

    if (mode === 'publish' && releaseLock && Date.parse(startIso) < releaseLock.earliestAllowedMs) {
      setLocalError(
        `Locked until ${formatShortScheduleBadge(releaseLock.earliestAllowedIso)} (+2m after your last scheduled ${selectedSection.type === 'Image' ? 'photo' : selectedSection.type.toLowerCase()}).`
      );
      return;
    }

    if ((mode === 'hide' || mode === 'delete') && minFinishModeMs && Date.parse(startIso) < minFinishModeMs) {
      setLocalError(
        `${mode === 'delete' ? 'Delete' : 'Hide'} time must be after the queued publish time (${formatShortScheduleBadge(pendingPublishForSelected?.scheduledAt)}).`
      );
      return;
    }

    let pairedFinishIso: string | null = null;
    if (mode === 'publish' && enableFinish) {
      pairedFinishIso = localDateTimeToIso(finishLocal);
      if (!pairedFinishIso || Date.parse(pairedFinishIso) <= Date.parse(startIso)) {
        setLocalError('Finish time must be after the start time.');
        return;
      }
    }

    await submitSectionSchedule(mode, startIso, pairedFinishIso, finishAction);
  };

  /** One-click publish sync: queues the section 2 minutes after its latest scheduled item. */
  const handleReleaseWithItems = async () => {
    if (!selectedSection || !releaseLock || isSubmitting) return;
    setLocalError(null);
    setMode('publish');
    const snappedLocal = toDateTimeLocalValue(new Date(releaseLock.earliestAllowedMs));
    setStartLocal(snappedLocal);

    let pairedFinishIso: string | null = null;
    if (enableFinish) {
      const candidate = localDateTimeToIso(finishLocal);
      if (candidate && Date.parse(candidate) > releaseLock.earliestAllowedMs) {
        pairedFinishIso = candidate;
      } else {
        setLocalError('Finish time must be after the synced start time.');
        return;
      }
    }

    await submitSectionSchedule(
      'publish',
      releaseLock.earliestAllowedIso,
      pairedFinishIso,
      finishAction
    );
  };

  const handleSaveQueueEdit = async (
    item: CivitaiShowcaseScheduleRecord,
    edit: UnifiedScheduleEditPayload
  ) => {
    if (busyId !== null) return;
    setBusyId(item.id);
    setLocalError(null);
    try {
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

      if (item.actionType === 'upsert_section') {
        await api.updateCivitaiShowcaseSchedule(item.id, { scheduledAt: edit.scheduledAtIso });
        const sectionId = item.payload.section?.id;
        const sectionTitle = item.payload.section?.title?.trim() || sectionId || 'Showcase';
        const paired = edit.pairedFinishJob ?? null;

        if (edit.finishEnabled && edit.finishAtIso && sectionId) {
          const desiredAction = edit.finishAction ?? 'hide';
          if (!paired) {
            await createFinishJob(sectionId, sectionTitle, desiredAction, edit.finishAtIso);
          } else {
            const currentAction = paired.actionType === 'delete_section' ? 'delete' : 'hide';
            if (currentAction === desiredAction) {
              await api.updateCivitaiShowcaseSchedule(paired.id, { scheduledAt: edit.finishAtIso });
            } else {
              await api.deleteCivitaiShowcaseSchedule(paired.id);
              await createFinishJob(sectionId, sectionTitle, desiredAction, edit.finishAtIso);
            }
          }
        } else if (!edit.finishEnabled && paired) {
          await api.deleteCivitaiShowcaseSchedule(paired.id);
        }
      } else if (edit.standaloneFinishAction && item.payload.sectionId) {
        const currentAction = item.actionType === 'delete_section' ? 'delete' : 'hide';
        if (currentAction === edit.standaloneFinishAction) {
          await api.updateCivitaiShowcaseSchedule(item.id, { scheduledAt: edit.scheduledAtIso });
        } else {
          const sectionTitle = item.payload.sectionTitle?.trim() || item.payload.sectionId;
          await api.deleteCivitaiShowcaseSchedule(item.id);
          await createFinishJob(
            item.payload.sectionId,
            sectionTitle,
            edit.standaloneFinishAction,
            edit.scheduledAtIso
          );
        }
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
      const msg = getErrorMessage(err, 'Failed to remove schedule.');
      setLocalError(msg);
    } finally {
      setBusyId(null);
    }
  };

  const finishDisabledTooltip =
    'Save this section to Civitai or queue a Publish schedule first before scheduling Hide/Delete';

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

      {/* Quick schedule form for currently selected section */}
      {selectedSection ? (
        <form
          onSubmit={(e) => void handleScheduleSection(e)}
          className="rounded-lg bg-zinc-950/75 border border-zinc-800 p-3 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-zinc-200">
              Schedule <span className="text-violet-300">“{selectedSection.title || 'Untitled'}”</span>
            </span>
            <div className="inline-flex rounded-lg bg-zinc-900 border border-zinc-800 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setMode('publish');
                  setLocalError(null);
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer transition-colors ${
                  mode === 'publish'
                    ? 'bg-violet-600 text-white font-medium'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Eye className="w-3 h-3" />
                <span>Publish / Show</span>
              </button>
              <button
                type="button"
                disabled={!canScheduleFinishMode}
                title={canScheduleFinishMode ? 'Hide this showcase section at the scheduled time' : finishDisabledTooltip}
                onClick={() => {
                  setMode('hide');
                  setLocalError(null);
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer disabled:opacity-40 transition-colors ${
                  mode === 'hide'
                    ? 'bg-amber-600 text-white font-medium'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <EyeOff className="w-3 h-3" />
                <span>Hide Section</span>
              </button>
              <button
                type="button"
                disabled={!canScheduleFinishMode}
                title={
                  canScheduleFinishMode
                    ? 'Permanently delete this showcase section from Civitai at the scheduled time'
                    : finishDisabledTooltip
                }
                onClick={() => {
                  setMode('delete');
                  setLocalError(null);
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer disabled:opacity-40 transition-colors ${
                  mode === 'delete'
                    ? 'bg-rose-600 text-white font-medium'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Trash2 className="w-3 h-3" />
                <span>Delete Section</span>
              </button>
            </div>
          </div>

          {mode === 'publish' && releaseLock && (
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

          {mode === 'delete' && (
            <div className="px-3 py-2 rounded-lg bg-rose-950/25 border border-rose-500/35 text-[11px] text-rose-200">
              Permanently removes this section from your Civitai profile at the scheduled time,
              freeing up its slot in your 10-section limit.
            </div>
          )}

          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-[10px] font-medium text-zinc-400 mb-1">
                {mode === 'publish' ? 'Start (Go Live At)' : mode === 'hide' ? 'Hide At' : 'Delete At'}
              </label>
              <input
                type="datetime-local"
                value={startLocal}
                min={minStartLocal}
                onChange={(e) => {
                  setStartLocal(e.target.value);
                  setLocalError(null);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
              />
            </div>

            {mode === 'publish' && (
              <div className="flex flex-wrap items-end gap-2.5">
                <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer pb-2">
                  <input
                    type="checkbox"
                    checked={enableFinish}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setEnableFinish(next);
                      if (next) setFinishLocal(getDefaultFinishLocalValue(startLocal));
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
                        min={startLocal}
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
            )}

            <button
              type="submit"
              disabled={isSubmitting}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-white text-xs font-medium disabled:opacity-50 cursor-pointer transition-colors ${
                mode === 'delete'
                  ? 'bg-rose-600 hover:bg-rose-500'
                  : mode === 'hide'
                  ? 'bg-amber-600 hover:bg-amber-500'
                  : 'bg-violet-600 hover:bg-violet-500'
              }`}
            >
              {isSubmitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : mode === 'delete' ? (
                <Trash2 className="w-3.5 h-3.5" />
              ) : (
                <CalendarClock className="w-3.5 h-3.5" />
              )}
              <span>
                {mode === 'delete'
                  ? 'Queue Delete'
                  : mode === 'hide'
                  ? 'Queue Hide'
                  : enableFinish
                  ? 'Queue Start & Finish'
                  : 'Queue Schedule'}
              </span>
            </button>
          </div>
        </form>
      ) : (
        <div className="text-[11px] text-zinc-500">
          Select a showcase section below to schedule when it publishes, hides, or deletes.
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
