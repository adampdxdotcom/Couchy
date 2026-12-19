import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CalendarClock,
  Clock,
  ExternalLink,
  LayoutGrid,
  Loader2,
  RefreshCw,
  Save,
} from 'lucide-react';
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
import { CivitaiShowcaseSectionEditor } from './CivitaiShowcaseSectionEditor.tsx';
import { CivitaiShowcaseSchedulePanel } from './CivitaiShowcaseSchedulePanel.tsx';
import {
  CivitaiShowcaseSidebarList,
  type ScheduledOnlySectionEntry,
} from './CivitaiShowcaseSidebarList.tsx';
import {
  formatShortScheduleBadge,
  getShowcaseReleaseLock,
} from './civitaiShowcaseReleaseUtils.ts';

interface CivitaiShowcaseManagerTabProps {
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
  onOpenScheduleTab?: () => void;
}

const DEFAULT_TITLES: Record<CivitaiShowcaseSectionType, string> = {
  Model: 'Featured Models',
  Article: 'Featured Articles',
  Image: 'Featured Images',
};

function createClientSectionId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `cs_${Date.now().toString(36)}_${rand}`.slice(0, 28);
}

/**
 * Full manager for Civitai Profile Showcase Sections (custom Model/Article/Image rails),
 * allowing creation, ordering, item curation, CTA buttons, live save, and scheduled-only drafts.
 */
export const CivitaiShowcaseManagerTab: React.FC<CivitaiShowcaseManagerTabProps> = ({
  onPushToast,
  onOpenScheduleTab,
}) => {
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
      return Boolean(
        getShowcaseReleaseLock(section.items, serverState.itemCatalog[section.type])
      );
    });
  }, [draftSections, getSettingForSection, serverState]);

  const handleAddSection = (type: CivitaiShowcaseSectionType) => {
    const maxSections = serverState?.limits.maxSections ?? 10;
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

  if (isLoading && !serverState) {
    return (
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-10 flex items-center justify-center gap-2.5 text-zinc-400 text-xs">
        <Loader2 className="w-4 h-4 text-indigo-400 animate-spin" />
        <span>Loading Civitai showcase sections…</span>
      </div>
    );
  }

  const maxSections = serverState?.limits.maxSections ?? 10;

  return (
    <div className="space-y-4">
      {/* Top Action Bar */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <LayoutGrid className="w-4 h-4 text-indigo-400 shrink-0" />
            <h2 className="text-sm font-semibold text-zinc-100">Profile Showcase Sections</h2>
            <span className="px-2 py-0.5 rounded-md bg-zinc-800 text-[10px] font-medium text-zinc-300">
              {draftSections.length} / {maxSections}
            </span>
            {scheduledOnlyEntries.length > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-violet-500/15 border border-violet-500/35 text-[10px] font-medium text-violet-200">
                +{scheduledOnlyEntries.length} scheduled
              </span>
            )}
          </div>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            Organize custom Model, Article, and Image showcase rails displayed on your live Civitai
            profile.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowSchedulePanel((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
              showSchedulePanel
                ? 'bg-violet-600/20 border-violet-500/60 text-violet-200'
                : 'bg-zinc-800 hover:bg-zinc-700 border-zinc-700 text-zinc-200'
            }`}
          >
            <CalendarClock className="w-3.5 h-3.5 text-violet-400" />
            <span>Schedule</span>
            {pendingScheduleCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-md bg-violet-500/25 text-violet-200 font-mono text-[10px]">
                {pendingScheduleCount}
              </span>
            )}
          </button>

          {serverState?.profileUrl && (
            <a
              href={serverState.profileUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 text-xs font-medium transition-colors"
            >
              <span>View Profile</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}

          <button
            type="button"
            disabled={isRefreshing || isSaving}
            onClick={() => void fetchState(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 text-xs font-medium disabled:opacity-50 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            disabled={!isDirty || isSaving}
            onClick={() => void handleSave()}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              isDirty
                ? 'bg-indigo-600 hover:bg-indigo-500 text-white'
                : 'bg-zinc-800 text-zinc-500 border border-zinc-800 cursor-not-allowed'
            }`}
          >
            {isSaving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            <span>{isSaving ? 'Saving…' : 'Save to Civitai'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-800/70 bg-red-950/35 px-3.5 py-2.5 flex items-center gap-2 text-xs text-red-200">
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {visibleUnreleasedSections.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-200">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>
              Visible section
              {visibleUnreleasedSections.length === 1 ? '' : 's'}{' '}
              <span className="font-semibold text-amber-100">
                {visibleUnreleasedSections
                  .map((s) => `“${s.title.trim() || 'Untitled'}”`)
                  .join(', ')}
              </span>{' '}
              include unreleased scheduled items. Use the Showcase Scheduler to publish them after
              those items go live instead of saving live right now.
            </span>
          </div>
          {!showSchedulePanel && (
            <button
              type="button"
              onClick={() => setShowSchedulePanel(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-medium shrink-0 cursor-pointer transition-colors"
            >
              <CalendarClock className="w-3 h-3" />
              <span>Open Scheduler</span>
            </button>
          )}
        </div>
      )}

      {showSchedulePanel && (
        <CivitaiShowcaseSchedulePanel
          selectedSection={activeSection}
          selectedSetting={activeSetting}
          catalogItems={
            activeSection && serverState ? serverState.itemCatalog[activeSection.type] : []
          }
          sectionExistsOnCivitai={Boolean(
            activeSection && serverState?.sections.some((s) => s.id === activeSection.id)
          )}
          schedules={schedules}
          isLoading={isLoadingSchedules}
          onSchedulesChanged={loadSchedules}
          onShowcaseExecuted={() => fetchState(true)}
          onSectionScheduled={handleSectionScheduled}
          onOpenScheduleTab={onOpenScheduleTab}
          onPushToast={onPushToast}
        />
      )}

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-[300px_minmax(0,1fr)] gap-4 items-start">
        <CivitaiShowcaseSidebarList
          draftSections={draftSections}
          scheduledOnlyEntries={scheduledOnlyEntries}
          selectedId={selectedId}
          maxSections={maxSections}
          classicPinnedCount={serverState ? serverState.classicShowcaseItems.length : null}
          pendingScheduleCountBySectionId={pendingScheduleCountBySectionId}
          getSettingForSection={getSettingForSection}
          onSelectSection={setSelectedId}
          onAddSection={handleAddSection}
          onMoveSection={handleMoveSection}
        />

        {/* Right Panel: Selected Section Editor */}
        {activeSection && activeSetting && serverState ? (
          <div className="space-y-3">
            {selectedScheduledEntry && (
              <div className="rounded-xl border border-dashed border-violet-500/50 bg-violet-950/25 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-violet-200">
                <div className="flex items-center gap-2 min-w-0">
                  <Clock className="w-4 h-4 text-violet-300 shrink-0" />
                  <span>
                    Scheduled to publish{' '}
                    <span className="font-mono text-violet-100">
                      {formatShortScheduleBadge(selectedScheduledEntry.job.scheduledAt) ??
                        selectedScheduledEntry.job.scheduledAt}
                    </span>
                    . Edits here update the queued job without publishing live to Civitai.
                  </span>
                </div>
                <button
                  type="button"
                  disabled={!selectedScheduledEntry.isDirty || isSavingScheduledEdit}
                  onClick={() => void handleSaveScheduledSnapshot()}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium shrink-0 transition-colors cursor-pointer ${
                    selectedScheduledEntry.isDirty
                      ? 'bg-violet-600 hover:bg-violet-500 text-white'
                      : 'bg-zinc-900 border border-zinc-800 text-zinc-500 cursor-not-allowed'
                  }`}
                >
                  {isSavingScheduledEdit ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isSavingScheduledEdit ? 'Updating…' : 'Update Scheduled Section'}
                  </span>
                </button>
              </div>
            )}

            <CivitaiShowcaseSectionEditor
              section={activeSection}
              setting={activeSetting}
              catalogItems={serverState.itemCatalog[activeSection.type]}
              limits={serverState.limits}
              onChangeSection={handleUpdateSection}
              onChangeSetting={handleUpdateSetting}
              onDeleteSection={() => void handleDeleteSection(activeSection.id)}
              onOpenScheduler={() => setShowSchedulePanel(true)}
            />
          </div>
        ) : (
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-10 text-center space-y-2">
            <LayoutGrid className="w-7 h-7 text-zinc-600 mx-auto" />
            <div className="text-xs font-medium text-zinc-300">
              Select or create a showcase section
            </div>
            <p className="text-[11px] text-zinc-500 max-w-md mx-auto">
              Create up to {maxSections} custom sections for Models, Articles, or Images and choose
              which items appear at the top of your Civitai profile.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
