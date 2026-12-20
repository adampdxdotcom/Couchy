import React from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  Check,
  Loader2,
  Lock,
  Sparkles,
} from 'lucide-react';
import type { AppToastMessage } from '../../../shared/types.ts';
import type {
  CivitaiProfileSectionSetting,
  CivitaiShowcaseCatalogItem,
  CivitaiShowcaseScheduleActionType,
  CivitaiShowcaseScheduleRecord,
  CivitaiShowcaseSection,
} from '../../../shared/civitaiShowcaseTypes.ts';
import { formatShortScheduleBadge } from './civitaiShowcaseReleaseUtils.ts';
import { CivitaiShowcaseScheduleQueueList } from './CivitaiShowcaseScheduleQueueList.tsx';
import { useShowcaseScheduleForm } from './useShowcaseScheduleForm.ts';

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
  const {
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
  } = useShowcaseScheduleForm({
    selectedSection,
    selectedSetting,
    catalogItems,
    sectionExistsOnCivitai,
    schedules,
    onSchedulesChanged,
    onShowcaseExecuted,
    onSectionScheduled,
    onPushToast,
  });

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
                onChange={(e) => handleStartLocalChange(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-violet-500 disabled:opacity-45 disabled:cursor-not-allowed"
              />
            </div>

            <div className="flex flex-wrap items-end gap-2.5">
              <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer pb-2">
                <input
                  type="checkbox"
                  checked={enableFinish}
                  onChange={(e) => handleToggleEnableFinish(e.target.checked)}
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
                      onChange={(e) => handleFinishLocalChange(e.target.value)}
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
