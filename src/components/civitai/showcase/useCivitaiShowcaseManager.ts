import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../../api/client.ts';
import type { AppToastMessage } from '../../../shared/types.ts';
import type {
  CivitaiProfileSectionSetting,
  CivitaiShowcaseScheduleActionType,
  CivitaiShowcaseScheduleRecord,
  CivitaiShowcaseSection,
  CivitaiShowcaseSectionType,
  CivitaiShowcaseStateResponse,
} from '../../../shared/civitaiShowcaseTypes.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';
import {
  loadCivitaiShowcaseState,
  notifyCivitaiShowcaseSchedulesChanged,
  setCachedCivitaiShowcase,
  subscribeCivitaiShowcase,
  subscribeCivitaiShowcaseSchedulesChanged,
} from './civitaiShowcaseCache.ts';
import type { ScheduledOnlySectionEntry } from './CivitaiShowcaseSidebarList.tsx';
import { getShowcaseReleaseLock } from './civitaiShowcaseReleaseUtils.ts';

const DEFAULT_TITLES: Record<CivitaiShowcaseSectionType, string> = {
  Model: 'Featured Models',
  Article: 'Featured Articles',
  Image: 'Featured Images',
};

function createClientSectionId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `cs_${Date.now().toString(36)}_${rand}`.slice(0, 28);
}

interface UseCivitaiShowcaseManagerOptions {
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
}

/**
 * Orchestrates live Civitai profile showcase sections, local draft edits,
 * scheduled-only draft snapshots, and save/delete/reorder operations.
 */
export function useCivitaiShowcaseManager({ onPushToast }: UseCivitaiShowcaseManagerOptions) {
  const [serverState, setServerState] = useState<CivitaiShowcaseStateResponse | null>(null);
  const [draftSections, setDraftSections] = useState<CivitaiShowcaseSection[]>([]);
  const [draftSettings, setDraftSettings] = useState<CivitaiProfileSectionSetting[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [schedules, setSchedules] = useState<CivitaiShowcaseScheduleRecord[]>([]);
  const [scheduledEdits, setScheduledEdits] = useState<
    Record<number, { section: CivitaiShowcaseSection; setting: CivitaiProfileSectionSetting }>
  >({});
  const [isLoadingSchedules, setIsLoadingSchedules] = useState(false);
  const [isSavingScheduledEdit, setIsSavingScheduledEdit] = useState(false);
  const [showSchedulePanel, setShowSchedulePanel] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyServerState = useCallback((state: CivitaiShowcaseStateResponse) => {
    setServerState(state);
    setDraftSections(state.sections);
    setDraftSettings(state.profileSectionsSettings);
    setSelectedId((prev) => prev ?? state.sections[0]?.id ?? null);
  }, []);

  const fetchState = useCallback(
    async (force = false) => {
      if (force) setIsRefreshing(true);
      else setIsLoading(true);
      setError(null);
      try {
        const data = await loadCivitaiShowcaseState({ force });
        applyServerState(data);
      } catch (err: unknown) {
        setError(getErrorMessage(err, 'Failed to load Civitai showcase sections.'));
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [applyServerState]
  );

  const loadSchedules = useCallback(async () => {
    setIsLoadingSchedules(true);
    try {
      const res = await api.listCivitaiShowcaseSchedules();
      setSchedules(res.items ?? []);
    } catch {
      // Non-blocking if schedule list fails
    } finally {
      setIsLoadingSchedules(false);
    }
  }, []);

  useEffect(() => {
    void fetchState(false);
    void loadSchedules();
  }, [fetchState, loadSchedules]);

  useEffect(() => {
    return subscribeCivitaiShowcaseSchedulesChanged(() => {
      void loadSchedules();
    });
  }, [loadSchedules]);

  const pendingScheduleCount = useMemo(
    () => schedules.filter((s) => s.status === 'pending' || s.status === 'failed').length,
    [schedules]
  );

  const isDirty = useMemo(() => {
    if (!serverState) return false;
    return (
      JSON.stringify(draftSections) !== JSON.stringify(serverState.sections) ||
      JSON.stringify(draftSettings) !== JSON.stringify(serverState.profileSectionsSettings)
    );
  }, [draftSections, draftSettings, serverState]);

  // Keep in sync if the user quick-adds an item from another tab while this draft is clean
  useEffect(() => {
    return subscribeCivitaiShowcase((next) => {
      if (next && !isDirty) {
        applyServerState(next);
      }
    });
  }, [applyServerState, isDirty]);

  // Pending Publish jobs for sections that do not exist in draftSections/live yet
  const scheduledOnlyEntries = useMemo<ScheduledOnlySectionEntry[]>(() => {
    const liveOrDraftIds = new Set(draftSections.map((s) => s.id));
    const seen = new Set<string>();
    const entries: ScheduledOnlySectionEntry[] = [];

    for (const job of schedules) {
      if (job.status !== 'pending' && job.status !== 'failed') continue;
      if (job.actionType !== 'upsert_section' || !job.payload.section?.id) continue;
      const baseSection = job.payload.section;
      if (liveOrDraftIds.has(baseSection.id) || seen.has(baseSection.id)) continue;
      seen.add(baseSection.id);

      const baseSetting: CivitaiProfileSectionSetting = job.payload.setting ?? {
        key: `custom:${baseSection.id}`,
        enabled: true,
        width: 'full',
      };
      const edited = scheduledEdits[job.id];
      const currentSection = edited?.section ?? baseSection;
      const currentSetting = edited?.setting ?? baseSetting;
      const entryDirty =
        Boolean(edited) &&
        (JSON.stringify(currentSection) !== JSON.stringify(baseSection) ||
          JSON.stringify(currentSetting) !== JSON.stringify(baseSetting));

      entries.push({
        job,
        section: currentSection,
        setting: currentSetting,
        isDirty: entryDirty,
      });
    }
    return entries;
  }, [draftSections, schedules, scheduledEdits]);

  const pendingScheduleCountBySectionId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const job of schedules) {
      if (job.status !== 'pending' && job.status !== 'failed') continue;
      const secId = job.payload.section?.id || job.payload.sectionId;
      if (!secId || secId === '__classic__' || secId === '__new__') continue;
      counts.set(secId, (counts.get(secId) ?? 0) + 1);
    }
    return counts;
  }, [schedules]);

  // Keep selectedId valid across live sections and italicized scheduled-only sections
  useEffect(() => {
    if (!selectedId) {
      const firstId = draftSections[0]?.id ?? scheduledOnlyEntries[0]?.section.id ?? null;
      if (firstId) setSelectedId(firstId);
      return;
    }
    const stillExists =
      draftSections.some((s) => s.id === selectedId) ||
      scheduledOnlyEntries.some((e) => e.section.id === selectedId);
    if (!stillExists) {
      setSelectedId(draftSections[0]?.id ?? scheduledOnlyEntries[0]?.section.id ?? null);
    }
  }, [draftSections, scheduledOnlyEntries, selectedId]);

  const selectedScheduledEntry = useMemo(
    () => scheduledOnlyEntries.find((e) => e.section.id === selectedId) ?? null,
    [scheduledOnlyEntries, selectedId]
  );

  const selectedLiveSection = useMemo(
    () => draftSections.find((s) => s.id === selectedId) ?? null,
    [draftSections, selectedId]
  );

  const activeSection = selectedScheduledEntry?.section ?? selectedLiveSection;

  const getSettingForSection = useCallback(
    (sectionId: string): CivitaiProfileSectionSetting => {
      const key = `custom:${sectionId}`;
      return (
        draftSettings.find((entry) => entry.key === key) ?? {
          key,
          enabled: true,
          width: 'full',
        }
      );
    },
    [draftSettings]
  );

  const activeSetting = useMemo(() => {
    if (selectedScheduledEntry) return selectedScheduledEntry.setting;
    if (selectedLiveSection) return getSettingForSection(selectedLiveSection.id);
    return null;
  }, [selectedScheduledEntry, selectedLiveSection, getSettingForSection]);

  // Warn only if a visible *live/draft* section (not a scheduled-only section) includes unreleased items
  const visibleUnreleasedSections = useMemo(() => {
    if (!serverState) return [];
    return draftSections.filter((section) => {
      const setting = getSettingForSection(section.id);
      if (!setting.enabled) return false;
      return Boolean(getShowcaseReleaseLock(section.items, serverState.itemCatalog[section.type]));
    });
  }, [draftSections, getSettingForSection, serverState]);

  const maxSections = serverState?.limits.maxSections ?? 10;

  const handleAddSection = (type: CivitaiShowcaseSectionType) => {
    if (draftSections.length >= maxSections) return;
    const id = createClientSectionId();
    const newSection: CivitaiShowcaseSection = {
      id,
      type,
      title: DEFAULT_TITLES[type],
      items: [],
      hiddenOn: 0,
    };
    setDraftSections((prev) => [...prev, newSection]);
    setDraftSettings((prev) => [...prev, { key: `custom:${id}`, enabled: true, width: 'full' }]);
    setSelectedId(id);
  };

  const handleUpdateSection = (updated: CivitaiShowcaseSection) => {
    if (selectedScheduledEntry && selectedScheduledEntry.section.id === updated.id) {
      const jobId = selectedScheduledEntry.job.id;
      setScheduledEdits((prev) => ({
        ...prev,
        [jobId]: { section: updated, setting: selectedScheduledEntry.setting },
      }));
      return;
    }
    setDraftSections((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  };

  const handleUpdateSetting = (updated: CivitaiProfileSectionSetting) => {
    if (selectedScheduledEntry && updated.key === `custom:${selectedScheduledEntry.section.id}`) {
      const jobId = selectedScheduledEntry.job.id;
      setScheduledEdits((prev) => ({
        ...prev,
        [jobId]: { section: selectedScheduledEntry.section, setting: updated },
      }));
      return;
    }
    setDraftSettings((prev) => {
      const exists = prev.some((entry) => entry.key === updated.key);
      if (!exists) return [...prev, updated];
      return prev.map((entry) => (entry.key === updated.key ? updated : entry));
    });
  };

  const handleSaveScheduledSnapshot = async () => {
    if (!selectedScheduledEntry || !selectedScheduledEntry.isDirty || isSavingScheduledEdit) return;
    const { job, section, setting } = selectedScheduledEntry;
    setIsSavingScheduledEdit(true);
    setError(null);
    try {
      await api.updateCivitaiShowcaseSchedule(job.id, {
        payload: { ...job.payload, section, setting },
      });
      setScheduledEdits((prev) => {
        const next = { ...prev };
        delete next[job.id];
        return next;
      });
      notifyCivitaiShowcaseSchedulesChanged();
      await loadSchedules();
      onPushToast?.(`Updated scheduled section "${section.title || 'Untitled'}".`, 'success');
    } catch (err: unknown) {
      const msg = getErrorMessage(err, 'Failed to update scheduled section.');
      setError(msg);
      onPushToast?.(msg, 'error');
    } finally {
      setIsSavingScheduledEdit(false);
    }
  };

  const handleDeleteSection = async (sectionId: string) => {
    // If deleting an italicized scheduled-only section, cancel its pending schedule(s) in Couchy
    if (selectedScheduledEntry && selectedScheduledEntry.section.id === sectionId) {
      const relatedJobs = schedules.filter(
        (s) =>
          (s.status === 'pending' || s.status === 'failed') &&
          (s.payload.section?.id === sectionId || s.payload.sectionId === sectionId)
      );
      try {
        for (const job of relatedJobs) {
          await api.deleteCivitaiShowcaseSchedule(job.id);
        }
        setScheduledEdits((prev) => {
          const next = { ...prev };
          delete next[selectedScheduledEntry.job.id];
          return next;
        });
        notifyCivitaiShowcaseSchedulesChanged();
        await loadSchedules();
        onPushToast?.(
          `Cancelled scheduled section "${selectedScheduledEntry.section.title || 'Untitled'}".`,
          'info'
        );
      } catch (err: unknown) {
        onPushToast?.(getErrorMessage(err, 'Failed to cancel scheduled section.'), 'error');
      }
      return;
    }

    setDraftSections((prev) => {
      const next = prev.filter((s) => s.id !== sectionId);
      setSelectedId((curr) => (curr === sectionId ? next[0]?.id ?? null : curr));
      return next;
    });
    setDraftSettings((prev) => prev.filter((entry) => entry.key !== `custom:${sectionId}`));
  };

  /** When a brand-new unsaved section is queued, convert it cleanly into an italicized scheduled entry. */
  const handleSectionScheduled = (
    sectionId: string,
    actionType: CivitaiShowcaseScheduleActionType
  ) => {
    if (actionType !== 'upsert_section') return;
    const existsLiveOnCivitai = Boolean(serverState?.sections.some((s) => s.id === sectionId));
    if (existsLiveOnCivitai) return;
    setDraftSections((prev) => prev.filter((s) => s.id !== sectionId));
    setDraftSettings((prev) => prev.filter((entry) => entry.key !== `custom:${sectionId}`));
    setSelectedId(sectionId);
  };

  const handleMoveSection = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= draftSections.length) return;
    const keyA = `custom:${draftSections[index].id}`;
    const keyB = `custom:${draftSections[target].id}`;

    setDraftSections((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });

    // Also swap the two custom section slots in profileSectionsSettings so live profile order updates
    setDraftSettings((prev) => {
      const idxA = prev.findIndex((e) => e.key === keyA);
      const idxB = prev.findIndex((e) => e.key === keyB);
      if (idxA < 0 || idxB < 0) return prev;
      const next = [...prev];
      [next[idxA], next[idxB]] = [next[idxB], next[idxA]];
      return next;
    });
  };

  const handleSave = async () => {
    if (!serverState || isSaving) return;
    setIsSaving(true);
    setError(null);
    try {
      const saved = await api.saveCivitaiShowcaseSections({
        sections: draftSections,
        profileSectionsSettings: draftSettings,
      });
      setCachedCivitaiShowcase(saved);
      applyServerState(saved);
      onPushToast?.('Showcase sections saved to your Civitai profile.', 'success');
    } catch (err: unknown) {
      const msg = getErrorMessage(err, 'Failed to save showcase sections.');
      setError(msg);
      onPushToast?.(msg, 'error');
    } finally {
      setIsSaving(false);
    }
  };

  return {
    serverState,
    draftSections,
    selectedId,
    setSelectedId,
    schedules,
    isLoadingSchedules,
    isSavingScheduledEdit,
    showSchedulePanel,
    setShowSchedulePanel,
    isLoading,
    isRefreshing,
    isSaving,
    error,
    maxSections,
    pendingScheduleCount,
    isDirty,
    scheduledOnlyEntries,
    pendingScheduleCountBySectionId,
    selectedScheduledEntry,
    activeSection,
    activeSetting,
    visibleUnreleasedSections,
    getSettingForSection,
    fetchState,
    loadSchedules,
    handleAddSection,
    handleUpdateSection,
    handleUpdateSetting,
    handleSaveScheduledSnapshot,
    handleDeleteSection,
    handleSectionScheduled,
    handleMoveSection,
    handleSave,
  };
}
