import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Box,
  CalendarClock,
  ExternalLink,
  EyeOff,
  FileText,
  Image as ImageIcon,
  LayoutGrid,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
} from 'lucide-react';
import { api } from '../../api/client.ts';
import type { AppToastMessage } from '../../shared/types.ts';
import type {
  CivitaiProfileSectionSetting,
  CivitaiShowcaseScheduleRecord,
  CivitaiShowcaseSection,
  CivitaiShowcaseSectionType,
  CivitaiShowcaseStateResponse,
} from '../../shared/civitaiShowcaseTypes.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';
import {
  loadCivitaiShowcaseState,
  setCachedCivitaiShowcase,
  subscribeCivitaiShowcase,
  subscribeCivitaiShowcaseSchedulesChanged,
} from './civitaiShowcaseCache.ts';
import { CivitaiShowcaseSectionEditor } from './CivitaiShowcaseSectionEditor.tsx';
import { CivitaiShowcaseSchedulePanel } from './CivitaiShowcaseSchedulePanel.tsx';
import { getShowcaseReleaseLock } from './civitaiShowcaseReleaseUtils.ts';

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

function getSectionIcon(type: CivitaiShowcaseSectionType) {
  if (type === 'Model') return Box;
  if (type === 'Article') return FileText;
  return ImageIcon;
}

/**
 * Full manager for Civitai Profile Showcase Sections (custom Model/Article/Image rails),
 * allowing creation, ordering, item curation, CTA buttons, visibility toggles, and live save.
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
  const [isLoadingSchedules, setIsLoadingSchedules] = useState(false);
  const [showSchedulePanel, setShowSchedulePanel] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyServerState = useCallback((state: CivitaiShowcaseStateResponse) => {
    setServerState(state);
    setDraftSections(state.sections);
    setDraftSettings(state.profileSectionsSettings);
    setSelectedId((prev) =>
      prev && state.sections.some((s) => s.id === prev) ? prev : state.sections[0]?.id ?? null
    );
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

  const selectedSection = useMemo(
    () => draftSections.find((s) => s.id === selectedId) ?? null,
    [draftSections, selectedId]
  );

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

  // Warn if any visible section currently references scheduled items that haven't gone live yet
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
    setDraftSections((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  };

  const handleUpdateSetting = (updated: CivitaiProfileSectionSetting) => {
    setDraftSettings((prev) => {
      const exists = prev.some((entry) => entry.key === updated.key);
      if (!exists) return [...prev, updated];
      return prev.map((entry) => (entry.key === updated.key ? updated : entry));
    });
  };

  const handleDeleteSection = (sectionId: string) => {
    setDraftSections((prev) => {
      const next = prev.filter((s) => s.id !== sectionId);
      setSelectedId((curr) => (curr === sectionId ? next[0]?.id ?? null : curr));
      return next;
    });
    setDraftSettings((prev) => prev.filter((entry) => entry.key !== `custom:${sectionId}`));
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
          <div className="flex items-center gap-2">
            <LayoutGrid className="w-4 h-4 text-indigo-400 shrink-0" />
            <h2 className="text-sm font-semibold text-zinc-100">
              Profile Showcase Sections
            </h2>
            <span className="px-2 py-0.5 rounded-md bg-zinc-800 text-[10px] font-medium text-zinc-300">
              {draftSections.length} / {maxSections}
            </span>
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
          selectedSection={selectedSection}
          selectedSetting={selectedSection ? getSettingForSection(selectedSection.id) : null}
          catalogItems={
            selectedSection && serverState ? serverState.itemCatalog[selectedSection.type] : []
          }
          sectionExistsOnCivitai={Boolean(
            selectedSection && serverState?.sections.some((s) => s.id === selectedSection.id)
          )}
          schedules={schedules}
          isLoading={isLoadingSchedules}
          onSchedulesChanged={loadSchedules}
          onShowcaseExecuted={() => fetchState(true)}
          onOpenScheduleTab={onOpenScheduleTab}
          onPushToast={onPushToast}
        />
      )}

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-[300px_minmax(0,1fr)] gap-4 items-start">
        {/* Left Sidebar: Sections List & New Section Creator */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3 space-y-3">
          <div className="space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 px-1">
              Create New Section
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {(['Model', 'Article', 'Image'] as const).map((type) => {
                const Icon = getSectionIcon(type);
                return (
                  <button
                    key={type}
                    type="button"
                    disabled={draftSections.length >= maxSections}
                    onClick={() => handleAddSection(type)}
                    className="inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 hover:border-indigo-500/50 text-[11px] font-medium text-zinc-200 disabled:opacity-40 transition-colors cursor-pointer"
                  >
                    <Plus className="w-3 h-3 text-indigo-400" />
                    <Icon className="w-3 h-3 text-zinc-400" />
                    <span>{type}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="border-t border-zinc-800/80 pt-2.5 space-y-1.5">
            {draftSections.length === 0 ? (
              <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/50 p-4 text-center text-[11px] text-zinc-500">
                No custom showcase sections yet. Create one above to feature your work.
              </div>
            ) : (
              draftSections.map((section, idx) => {
                const Icon = getSectionIcon(section.type);
                const setting = getSettingForSection(section.id);
                const isSelected = section.id === selectedId;
                return (
                  <div
                    key={section.id}
                    onClick={() => setSelectedId(section.id)}
                    className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-600/15 border-indigo-500/60 text-zinc-100'
                        : 'bg-zinc-950/60 border-zinc-800/80 hover:border-zinc-700 text-zinc-300'
                    }`}
                  >
                    <Icon
                      className={`w-3.5 h-3.5 shrink-0 ${
                        isSelected ? 'text-indigo-400' : 'text-zinc-500'
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium truncate">
                        {section.title.trim() || 'Untitled Section'}
                      </div>
                      <div className="flex items-center gap-1.5 text-[10px] text-zinc-500">
                        <span>{section.type}</span>
                        <span>·</span>
                        <span>{section.items.length} items</span>
                        {!setting.enabled && (
                          <>
                            <span>·</span>
                            <span className="inline-flex items-center gap-0.5 text-amber-400/90">
                              <EyeOff className="w-2.5 h-2.5" />
                              Hidden
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                    <div
                      className="flex flex-col gap-0.5 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveSection(idx, -1)}
                        title="Move section up"
                        className="p-0.5 rounded text-zinc-500 hover:text-zinc-200 disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === draftSections.length - 1}
                        onClick={() => handleMoveSection(idx, 1)}
                        title="Move section down"
                        className="p-0.5 rounded text-zinc-500 hover:text-zinc-200 disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Classic Profile Showcase reference footer */}
          {serverState && (
            <div className="border-t border-zinc-800/80 pt-2.5 px-1 flex items-center justify-between text-[11px] text-zinc-400">
              <span className="inline-flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                Classic Profile Showcase
              </span>
              <span className="font-mono text-zinc-300">
                {serverState.classicShowcaseItems.length} pinned
              </span>
            </div>
          )}
        </div>

        {/* Right Panel: Selected Section Editor */}
        {selectedSection && serverState ? (
          <CivitaiShowcaseSectionEditor
            section={selectedSection}
            setting={getSettingForSection(selectedSection.id)}
            catalogItems={serverState.itemCatalog[selectedSection.type]}
            limits={serverState.limits}
            onChangeSection={handleUpdateSection}
            onChangeSetting={handleUpdateSetting}
            onDeleteSection={() => handleDeleteSection(selectedSection.id)}
            onOpenScheduler={() => setShowSchedulePanel(true)}
          />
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
