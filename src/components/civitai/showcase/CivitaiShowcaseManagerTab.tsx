import React from 'react';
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
import type { AppToastMessage } from '../../../shared/types.ts';
import { CivitaiShowcaseSectionEditor } from './CivitaiShowcaseSectionEditor.tsx';
import { CivitaiShowcaseSchedulePanel } from './CivitaiShowcaseSchedulePanel.tsx';
import { CivitaiShowcaseSidebarList } from './CivitaiShowcaseSidebarList.tsx';
import { formatShortScheduleBadge } from './civitaiShowcaseReleaseUtils.ts';
import { useCivitaiShowcaseManager } from './useCivitaiShowcaseManager.ts';

interface CivitaiShowcaseManagerTabProps {
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
  onOpenScheduleTab?: () => void;
}

/**
 * Full manager for Civitai Profile Showcase Sections (custom Model/Article/Image rails),
 * allowing creation, ordering, item curation, CTA buttons, live save, and scheduled-only drafts.
 */
export const CivitaiShowcaseManagerTab: React.FC<CivitaiShowcaseManagerTabProps> = ({
  onPushToast,
  onOpenScheduleTab,
}) => {
  const {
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
  } = useCivitaiShowcaseManager({ onPushToast });

  if (isLoading && !serverState) {
    return (
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-10 flex items-center justify-center gap-2.5 text-zinc-400 text-xs">
        <Loader2 className="w-4 h-4 text-indigo-400 animate-spin" />
        <span>Loading Civitai showcase sections…</span>
      </div>
    );
  }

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
