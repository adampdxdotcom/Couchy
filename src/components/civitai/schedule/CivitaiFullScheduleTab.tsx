import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarDays,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
} from 'lucide-react';
import { api } from '../../../api/client.ts';
import type { AppToastMessage } from '../../../shared/types.ts';
import type {
  CivitaiDraftModelItem,
  CivitaiPastScheduledEventItem,
  CivitaiScheduledImagePostItem,
} from '../../../shared/civitaiUploadTypes.ts';
import type { CivitaiShowcaseScheduleRecord } from '../../../shared/civitaiShowcaseTypes.ts';
import type { CivitaiPromoteBatchJob } from '../../../shared/civitaiPromoteTypes.ts';
import {
  buildMonthGrid,
  buildRescheduledIsoForDay,
  extractScheduledReleasesByDay,
  toLocalDayKey,
  type CivitaiScheduleFocusTarget,
  type ScheduledReleaseEntry,
} from './civitaiScheduleCalendarUtils.ts';
import { CivitaiScheduleLegend } from './CivitaiScheduleDayTooltip.tsx';
import { CivitaiCalendarDayCell } from './CivitaiCalendarDayCell.tsx';
import { CivitaiCalendarSidePanel } from './CivitaiCalendarSidePanel.tsx';
import { formatDateTimeLabel } from '../upload/civitaiUploadHelpers.ts';
import { invalidateCivitaiScheduleCache } from './useCivitaiScheduleData.ts';
import { notifyCivitaiShowcaseSchedulesChanged } from '../showcase/civitaiShowcaseCache.ts';
import { CivitaiEditPostModal } from '../../inspector/CivitaiEditPostModal.tsx';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

type ScheduleFilterMode = 'all' | 'model' | 'image' | 'showcase';

const WEEKDAY_HEADERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const IMAGE_MIN_LEAD_MS = 10 * 60 * 1000;

interface CivitaiFullScheduleTabProps {
  drafts: CivitaiDraftModelItem[];
  scheduledImages: CivitaiScheduledImagePostItem[];
  pastScheduledEvents?: CivitaiPastScheduledEventItem[];
  showcaseSchedules?: CivitaiShowcaseScheduleRecord[];
  isLoading: boolean;
  focusTarget?: CivitaiScheduleFocusTarget | null;
  onRefreshDrafts: () => Promise<void> | void;
  onEditModel: (modelId: number, versionId?: number | null) => void;
  onOpenShowcaseTab?: () => void;
  onOpenPromoteModel?: () => void;
  activePromoteJob?: CivitaiPromoteBatchJob | null;
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
}

/**
 * Full-width Civitai Schedule tab displaying scheduled models/versions, image posts, and
 * Couchy-orchestrated showcase jobs on a 7-column interactive month grid.
 */
export const CivitaiFullScheduleTab: React.FC<CivitaiFullScheduleTabProps> = ({
  drafts,
  scheduledImages,
  pastScheduledEvents = [],
  showcaseSchedules = [],
  isLoading,
  focusTarget = null,
  onRefreshDrafts,
  onEditModel,
  onOpenShowcaseTab,
  onOpenPromoteModel,
  activePromoteJob = null,
  onPushToast,
}) => {
  const today = useMemo(() => new Date(), []);
  const [viewYear, setViewYear] = useState(() => today.getFullYear());
  const [viewMonth, setViewMonth] = useState(() => today.getMonth());
  const [filterMode, setFilterMode] = useState<ScheduleFilterMode>('all');
  const [isInspectorOpen, setIsInspectorOpen] = useState<boolean>(false);
  const [focusedDayKey, setFocusedDayKey] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dropTargetDayKey, setDropTargetDayKey] = useState<string | null>(null);
  const [editingPostId, setEditingPostId] = useState<number | null>(null);

  // Jump to the target post's month, focus its day cell, and expand the inspector when navigated from Metadata Inspector
  useEffect(() => {
    if (!focusTarget || focusTarget.token <= 0) return;
    setActionError(null);
    setFilterMode((prev) => (prev === 'model' ? 'all' : prev));
    if (focusTarget.scheduledAt) {
      const targetDate = new Date(focusTarget.scheduledAt);
      if (!Number.isNaN(targetDate.getTime())) {
        setViewYear(targetDate.getFullYear());
        setViewMonth(targetDate.getMonth());
        setFocusedDayKey(toLocalDayKey(targetDate));
      }
    }
    if (focusTarget.postId) {
      setSelectedKey(`post-${focusTarget.postId}`);
    }
    setIsInspectorOpen(true);
  }, [focusTarget?.token]);

  const allScheduledByDay = useMemo(
    () =>
      extractScheduledReleasesByDay(
        drafts,
        null,
        scheduledImages,
        pastScheduledEvents,
        showcaseSchedules
      ),
    [drafts, scheduledImages, pastScheduledEvents, showcaseSchedules]
  );

  const { filteredByDay, entryByKey, upcomingEntries, hasPastEvents, counts } = useMemo(() => {
    const filtered = new Map<string, ScheduledReleaseEntry[]>();
    const index = new Map<string, ScheduledReleaseEntry>();
    const activeList: ScheduledReleaseEntry[] = [];
    let modelCount = 0;
    let imageCount = 0;
    let showcaseCount = 0;
    let anyPast = false;

    for (const [dayKey, entries] of allScheduledByDay.entries()) {
      const kept: ScheduledReleaseEntry[] = [];
      for (const entry of entries) {
        index.set(entry.key, entry);
        if (entry.isPast) anyPast = true;
        if (entry.kind === 'image') imageCount += 1;
        else if (entry.kind === 'showcase') showcaseCount += 1;
        else modelCount += 1;
        if (filterMode === 'all' || entry.kind === filterMode) {
          kept.push(entry);
          if (!entry.isPast) {
            activeList.push(entry);
          }
        }
      }
      if (kept.length > 0) filtered.set(dayKey, kept);
    }

    activeList.sort((a, b) => new Date(a.iso).getTime() - new Date(b.iso).getTime());
    const nowMs = Date.now();
    const upcoming = activeList.filter((e) => new Date(e.iso).getTime() >= nowMs);

    return {
      filteredByDay: filtered,
      entryByKey: index,
      upcomingEntries: upcoming.length > 0 ? upcoming : activeList,
      hasPastEvents: anyPast,
      counts: {
        total: modelCount + imageCount + showcaseCount,
        models: modelCount,
        images: imageCount,
        showcases: showcaseCount,
      },
    };
  }, [allScheduledByDay, filterMode]);

  const selectedEntry = selectedKey ? entryByKey.get(selectedKey) ?? null : null;
  const focusedDayEntries = focusedDayKey ? filteredByDay.get(focusedDayKey) ?? [] : [];
  const cells = useMemo(() => buildMonthGrid(viewYear, viewMonth), [viewYear, viewMonth]);
  const monthHeading = useMemo(
    () =>
      new Date(viewYear, viewMonth, 1).toLocaleDateString(undefined, {
        month: 'long',
        year: 'numeric',
      }),
    [viewYear, viewMonth]
  );

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  const jumpToToday = () => {
    const now = new Date();
    setViewYear(now.getFullYear());
    setViewMonth(now.getMonth());
  };

  const handleSelectEntry = (entry: ScheduledReleaseEntry) => {
    setSelectedKey(entry.key);
    setFocusedDayKey(entry.dayKey);
    setIsInspectorOpen(true);
    setActionError(null);
    const d = new Date(entry.iso);
    if (!Number.isNaN(d.getTime())) {
      setViewYear(d.getFullYear());
      setViewMonth(d.getMonth());
    }
  };

  const handleSelectDay = (dayKey: string) => {
    const dayEntries = filteredByDay.get(dayKey) ?? [];
    setFocusedDayKey(dayKey);
    setIsInspectorOpen(true);
    setActionError(null);
    // Auto-open the single scheduled item directly; otherwise show that day's list in the inspector
    if (dayEntries.length === 1) {
      setSelectedKey(dayEntries[0].key);
    } else {
      setSelectedKey(null);
    }
  };

  const handleReschedule = async (entry: ScheduledReleaseEntry, nextIso: string) => {
    setBusyKey(entry.key);
    setActionError(null);
    try {
      if (entry.kind === 'showcase') {
        if (!entry.showcaseScheduleId) throw new Error('Missing showcase schedule ID.');
        await api.updateCivitaiShowcaseSchedule(entry.showcaseScheduleId, { scheduledAt: nextIso });
        notifyCivitaiShowcaseSchedulesChanged();
      } else if (entry.kind === 'image') {
        if (!entry.civitaiPostId) throw new Error('Missing Civitai post ID for image post.');
        await api.publishOrScheduleCivitaiPost(entry.civitaiPostId, {
          action: 'schedule',
          scheduledAt: nextIso,
        });
      } else {
        if (!entry.modelId) throw new Error('Missing Civitai model ID.');
        await api.publishOrRescheduleCivitaiModel({
          targetType: entry.targetType ?? 'model',
          modelId: entry.modelId,
          versionId: entry.targetType === 'version' ? entry.versionId ?? undefined : undefined,
          versionIds: entry.targetType !== 'version' ? entry.versionIds : undefined,
          action: 'schedule',
          scheduledAt: nextIso,
        });
      }
      invalidateCivitaiScheduleCache();
      await onRefreshDrafts();
      const when = formatDateTimeLabel(nextIso) ?? nextIso;
      onPushToast?.(`Rescheduled "${entry.label}" to ${when}`, 'success');
    } catch (err: unknown) {
      const msg = getErrorMessage(err, 'Failed to reschedule item.');
      setActionError(msg);
      onPushToast?.(msg, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handlePublishNow = async (entry: ScheduledReleaseEntry) => {
    setBusyKey(entry.key);
    setActionError(null);
    try {
      if (entry.kind === 'showcase') {
        if (!entry.showcaseScheduleId) throw new Error('Missing showcase schedule ID.');
        await api.runCivitaiShowcaseScheduleNow(entry.showcaseScheduleId);
        notifyCivitaiShowcaseSchedulesChanged();
      } else if (entry.kind === 'image') {
        if (!entry.civitaiPostId) throw new Error('Missing Civitai post ID for image post.');
        await api.publishOrScheduleCivitaiPost(entry.civitaiPostId, {
          action: 'publish',
          scheduledAt: null,
        });
      } else {
        if (!entry.modelId) throw new Error('Missing Civitai model ID.');
        await api.publishOrRescheduleCivitaiModel({
          targetType: entry.targetType ?? 'model',
          modelId: entry.modelId,
          versionId: entry.targetType === 'version' ? entry.versionId ?? undefined : undefined,
          versionIds: entry.targetType !== 'version' ? entry.versionIds : undefined,
          action: 'publish',
        });
      }
      invalidateCivitaiScheduleCache();
      setSelectedKey(null);
      await onRefreshDrafts();
      onPushToast?.(
        entry.kind === 'showcase'
          ? `Executed "${entry.label}" on Civitai`
          : `Published "${entry.label}" on Civitai`,
        'success'
      );
    } catch (err: unknown) {
      const msg = getErrorMessage(err, 'Failed to execute item on Civitai.');
      setActionError(msg);
      onPushToast?.(msg, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteShowcase = async (entry: ScheduledReleaseEntry) => {
    if (entry.kind !== 'showcase' || !entry.showcaseScheduleId) return;
    setBusyKey(entry.key);
    setActionError(null);
    try {
      await api.deleteCivitaiShowcaseSchedule(entry.showcaseScheduleId);
      notifyCivitaiShowcaseSchedulesChanged();
      setSelectedKey(null);
      await onRefreshDrafts();
      onPushToast?.(`Removed scheduled showcase "${entry.label}"`, 'info');
    } catch (err: unknown) {
      const msg = getErrorMessage(err, 'Failed to cancel scheduled showcase.');
      setActionError(msg);
      onPushToast?.(msg, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeletePost = async (entry: ScheduledReleaseEntry) => {
    if (entry.kind !== 'image' || !entry.civitaiPostId) return;
    setBusyKey(entry.key);
    setActionError(null);
    try {
      const res = await api.deleteCivitaiPost(entry.civitaiPostId);
      invalidateCivitaiScheduleCache();
      setSelectedKey(null);
      await onRefreshDrafts();
      onPushToast?.(
        res.alreadyDeletedRemotely
          ? `Removed "${entry.label}" from Couchy schedule (already deleted on Civitai)`
          : `Deleted "${entry.label}" from Civitai`,
        'success'
      );
    } catch (err: unknown) {
      const msg = getErrorMessage(err, 'Failed to delete post on Civitai.');
      setActionError(msg);
      onPushToast?.(msg, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDropOnDay = (targetDayKey: string, droppedKey: string | null) => {
    setDraggingKey(null);
    setDropTargetDayKey(null);
    if (!droppedKey || busyKey) return;
    const entry = entryByKey.get(droppedKey);
    if (!entry || entry.isPast || entry.dayKey === targetDayKey) return;

    const nextIso = buildRescheduledIsoForDay(entry.iso, targetDayKey);
    const minLeadMs = entry.kind === 'image' ? IMAGE_MIN_LEAD_MS - 30_000 : 0;
    if (!nextIso || new Date(nextIso).getTime() <= Date.now() + minLeadMs) {
      const msg =
        entry.kind === 'image'
          ? `Cannot move "${entry.label}" to that date/time — image posts must be scheduled at least 10 minutes ahead.`
          : `Cannot move "${entry.label}" to a time in the past.`;
      onPushToast?.(msg, 'warning');
      setSelectedKey(entry.key);
      setFocusedDayKey(entry.dayKey);
      setIsInspectorOpen(true);
      setActionError(msg);
      return;
    }

    setSelectedKey(entry.key);
    setFocusedDayKey(targetDayKey);
    void handleReschedule(entry, nextIso);
  };

  return (
    <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
      {/* Toolbar header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <CalendarDays className="w-4 h-4 text-indigo-400 shrink-0" />
          <div>
            <h3 className="text-sm font-display font-semibold text-zinc-100">
              Release Schedule
            </h3>
            <p className="text-[11px] text-zinc-400">
              Click any item to edit or reschedule, or drag a row onto another date.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Type filter */}
          <div className="inline-flex rounded-lg bg-zinc-950 border border-zinc-800 p-0.5 text-[11px]">
            {(
              [
                { id: 'all', label: `All (${counts.total})` },
                { id: 'model', label: `Models (${counts.models})` },
                { id: 'image', label: `Images (${counts.images})` },
                { id: 'showcase', label: `Showcases (${counts.showcases})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilterMode(opt.id)}
                className={`px-2.5 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap font-mono tabular-nums ${
                  filterMode === opt.id
                    ? 'bg-zinc-800 text-zinc-100 font-medium'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Month controls */}
          <div className="inline-flex items-center gap-1 rounded-lg bg-zinc-950 border border-zinc-800 px-1 py-0.5">
            <button
              type="button"
              onClick={() => shiftMonth(-1)}
              aria-label="Previous month"
              className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <span className="text-xs font-semibold text-zinc-100 tabular-nums min-w-[116px] text-center select-none">
              {monthHeading}
            </span>
            <button
              type="button"
              onClick={() => shiftMonth(1)}
              aria-label="Next month"
              className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={jumpToToday}
            className="px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-zinc-100 text-[11px] font-medium cursor-pointer"
          >
            Today
          </button>

          <button
            type="button"
            disabled={isLoading}
            onClick={() => void onRefreshDrafts()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-zinc-100 text-[11px] font-medium cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          {onOpenPromoteModel && (
            <button
              type="button"
              onClick={onOpenPromoteModel}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                activePromoteJob?.status === 'running'
                  ? 'bg-indigo-600/20 border border-indigo-500/60 text-indigo-200 hover:border-indigo-400'
                  : 'bg-indigo-600 hover:bg-indigo-500 text-white'
              }`}
            >
              {activePromoteJob?.status === 'running' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span className="font-mono tabular-nums">
                    Drip{' '}
                    {activePromoteJob.scheduledCount +
                      activePromoteJob.draftFallbackCount +
                      activePromoteJob.failedCount}
                    /{activePromoteJob.totalPosts}
                  </span>
                </>
              ) : (
                <>
                  <CalendarPlus className="w-3.5 h-3.5" />
                  <span>Promote Model</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            aria-expanded={isInspectorOpen}
            onClick={() => setIsInspectorOpen((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors ${
              isInspectorOpen
                ? 'bg-indigo-600/20 border-indigo-500/55 text-indigo-200 hover:border-indigo-400'
                : 'bg-zinc-950 border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-zinc-100'
            }`}
          >
            {isInspectorOpen ? (
              <PanelRightClose className="w-3.5 h-3.5" />
            ) : (
              <PanelRightOpen className="w-3.5 h-3.5" />
            )}
            <span>Inspector</span>
          </button>
        </div>
      </div>

      {/* Main layout: full-width month grid when collapsed, split with side panel when expanded */}
      <div
        className={
          isInspectorOpen
            ? 'grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_316px] gap-4 items-start'
            : 'grid grid-cols-1 gap-4 items-start'
        }
      >
        <div className="space-y-2 min-w-0">
          <div className="grid grid-cols-7 gap-1.5 text-center">
            {WEEKDAY_HEADERS.map((day) => (
              <div
                key={day}
                className="text-[11px] font-medium text-zinc-400 py-1 select-none"
              >
                {day}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1.5">
            {cells.map((cell, index) => (
              <CivitaiCalendarDayCell
                key={cell.dayKey}
                cell={cell}
                cellIndex={index}
                entries={filteredByDay.get(cell.dayKey) ?? []}
                selectedKey={selectedKey}
                isFocusedDay={isInspectorOpen && focusedDayKey === cell.dayKey}
                busyKey={busyKey}
                draggingKey={draggingKey}
                isDropTarget={
                  Boolean(draggingKey) &&
                  dropTargetDayKey === cell.dayKey &&
                  entryByKey.get(draggingKey!)?.dayKey !== cell.dayKey
                }
                onSelectDay={handleSelectDay}
                onSelectEntry={handleSelectEntry}
                onDragStartEntry={(entry) => setDraggingKey(entry.key)}
                onDragEndEntry={() => {
                  setDraggingKey(null);
                  setDropTargetDayKey(null);
                }}
                onDragOverDay={(dayKey) => setDropTargetDayKey(dayKey)}
                onDragLeaveDay={(dayKey) =>
                  setDropTargetDayKey((prev) => (prev === dayKey ? null : prev))
                }
                onDropOnDay={handleDropOnDay}
              />
            ))}
          </div>

          <CivitaiScheduleLegend showPast={hasPastEvents} />
        </div>

        {isInspectorOpen && (
          <CivitaiCalendarSidePanel
            selectedEntry={selectedEntry}
            focusedDayKey={focusedDayKey}
            focusedDayEntries={focusedDayEntries}
            upcomingEntries={upcomingEntries}
            drafts={drafts}
            scheduledImages={scheduledImages}
            isBusy={Boolean(busyKey)}
            actionError={actionError}
            onSelectEntry={handleSelectEntry}
            onClearFocusedDay={() => setFocusedDayKey(null)}
            onCloseSelection={() => {
              setSelectedKey(null);
              setActionError(null);
            }}
            onCollapse={() => setIsInspectorOpen(false)}
            onReschedule={handleReschedule}
            onPublishNow={handlePublishNow}
            onEditModel={onEditModel}
            onEditPost={(postId) => setEditingPostId(postId)}
            onDeletePost={handleDeletePost}
            onDeleteShowcase={handleDeleteShowcase}
            onOpenShowcaseTab={onOpenShowcaseTab}
          />
        )}
      </div>

      {editingPostId != null && (
        <CivitaiEditPostModal
          postId={editingPostId}
          onClose={() => setEditingPostId(null)}
          onSaved={() => {
            invalidateCivitaiScheduleCache();
            void onRefreshDrafts();
          }}
          onPushToast={onPushToast}
        />
      )}
    </section>
  );
};
