import { useEffect, useMemo, useState } from 'react';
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
import type { UnifiedScheduleEditPayload } from './CivitaiShowcaseScheduleQueueList.tsx';

export interface UseShowcaseScheduleFormOptions {
  selectedSection: CivitaiShowcaseSection | null;
  selectedSetting: CivitaiProfileSectionSetting | null;
  catalogItems: CivitaiShowcaseCatalogItem[];
  sectionExistsOnCivitai: boolean;
  schedules: CivitaiShowcaseScheduleRecord[];
  onSchedulesChanged: () => Promise<void> | void;
  onShowcaseExecuted: () => Promise<void> | void;
  onSectionScheduled?: (sectionId: string, actionType: CivitaiShowcaseScheduleActionType) => void;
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
 * Manages unified Start & Finish scheduling form state, unreleased-item release locks,
 * and schedule queue mutation handlers for the Showcase Scheduler panel.
 */
export function useShowcaseScheduleForm({
  selectedSection,
  selectedSetting,
  catalogItems,
  sectionExistsOnCivitai,
  schedules,
  onSchedulesChanged,
  onShowcaseExecuted,
  onSectionScheduled,
  onPushToast,
}: UseShowcaseScheduleFormOptions) {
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
        if (
          !cStart ||
          Date.parse(s.executedAt ?? s.scheduledAt) > Date.parse(cStart.executedAt ?? cStart.scheduledAt)
        ) {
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

  const handleStartLocalChange = (value: string) => {
    setStartLocal(value);
    setLocalError(null);
  };

  const handleFinishLocalChange = (value: string) => {
    setFinishLocal(value);
    setLocalError(null);
  };

  const handleToggleEnableFinish = (next: boolean) => {
    setEnableFinish(next);
    setLocalError(null);
    if (next && !finishLocal) {
      setFinishLocal(getDefaultFinishLocalValue(startLocal || getDefaultScheduleLocalValue()));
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

  return {
    startLocal,
    enableFinish,
    finishAction,
    setFinishAction,
    finishLocal,
    isSubmitting,
    busyId,
    localError,
    releaseLock,
    pendingStartJob,
    pendingFinishJob,
    isLiveAndVisible,
    isStartDisabled,
    hasExistingSchedule,
    releaseNounPlural,
    minStartLocal,
    submitLabel,
    saveUnifiedSchedule,
    handleReleaseWithItems,
    handleSaveQueueEdit,
    handleRunNow,
    handleDelete,
    handleStartLocalChange,
    handleFinishLocalChange,
    handleToggleEnableFinish,
  };
}
