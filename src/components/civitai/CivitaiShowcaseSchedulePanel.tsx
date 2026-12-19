import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Play,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '../../api/client.ts';
import type { AppToastMessage } from '../../shared/types.ts';
import type {
  CivitaiProfileSectionSetting,
  CivitaiShowcaseCatalogItem,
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

interface CivitaiShowcaseSchedulePanelProps {
  selectedSection: CivitaiShowcaseSection | null;
  selectedSetting: CivitaiProfileSectionSetting | null;
  catalogItems?: CivitaiShowcaseCatalogItem[];
  sectionExistsOnCivitai: boolean;
  schedules: CivitaiShowcaseScheduleRecord[];
  isLoading: boolean;
  onSchedulesChanged: () => Promise<void> | void;
  onShowcaseExecuted: () => Promise<void> | void;
  onOpenScheduleTab?: () => void;
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
}

function getDefaultAutoHideLocalValue(startLocal: string): string {
  const baseMs = Date.parse(startLocal);
  const start = Number.isFinite(baseMs) ? baseMs : Date.now();
  return toDateTimeLocalValue(new Date(start + 7 * 24 * 60 * 60 * 1000));
}

/**
 * Scheduling panel inside the Showcase Manager tab.
 * Lets the creator schedule publishing/showing or hiding a showcase section (with optional
 * auto-hide end date) and manage pending/recent Couchy-orchestrated showcase jobs.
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
  onOpenScheduleTab,
  onPushToast,
}) => {
  const [mode, setMode] = useState<'publish' | 'hide'>('publish');
  const [startLocal, setStartLocal] = useState<string>(getDefaultScheduleLocalValue);
  const [enableAutoHide, setEnableAutoHide] = useState<boolean>(false);
  const [autoHideLocal, setAutoHideLocal] = useState<string>(() =>
    getDefaultAutoHideLocalValue(getDefaultScheduleLocalValue())
  );
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const releaseLock = useMemo(
    () =>
      selectedSection ? getShowcaseReleaseLock(selectedSection.items, catalogItems) : null,
    [selectedSection, catalogItems]
  );

  const minPublishLocal = useMemo(
    () => (releaseLock ? toDateTimeLocalValue(new Date(releaseLock.earliestAllowedMs)) : undefined),
    [releaseLock]
  );

  const releaseNounPlural = selectedSection?.type === 'Image' ? 'Photos' : `${selectedSection?.type ?? 'Item'}s`;

  // Auto-advance the start picker whenever unreleased items push the earliest valid time forward
  useEffect(() => {
    if (mode !== 'publish' || !releaseLock) return;
    const currentIso = localDateTimeToIso(startLocal);
    const currentMs = currentIso ? Date.parse(currentIso) : NaN;
    if (!Number.isFinite(currentMs) || currentMs < releaseLock.earliestAllowedMs) {
      const snappedLocal = toDateTimeLocalValue(new Date(releaseLock.earliestAllowedMs));
      setStartLocal(snappedLocal);
      if (enableAutoHide) {
        const hideIso = localDateTimeToIso(autoHideLocal);
        if (!hideIso || Date.parse(hideIso) <= releaseLock.earliestAllowedMs) {
          setAutoHideLocal(getDefaultAutoHideLocalValue(snappedLocal));
        }
      }
    }
  }, [mode, releaseLock, startLocal, enableAutoHide, autoHideLocal]);

  const { pendingOrFailed, completed } = useMemo(() => {
    const active: CivitaiShowcaseScheduleRecord[] = [];
    const done: CivitaiShowcaseScheduleRecord[] = [];
    for (const item of schedules) {
      if (item.status === 'completed') done.push(item);
      else active.push(item);
    }
    return { pendingOrFailed: active, completed: done.slice(0, 6) };
  }, [schedules]);

  const submitSectionSchedule = async (
    targetMode: 'publish' | 'hide',
    startIso: string,
    autoHideIso: string | null
  ) => {
    if (!selectedSection || isSubmitting) return;
    setIsSubmitting(true);
    try {
      if (targetMode === 'hide') {
        await api.createCivitaiShowcaseSchedule({
          actionType: 'set_visibility',
          scheduledAt: startIso,
          payload: {
            sectionId: selectedSection.id,
            sectionTitle: selectedSection.title.trim() || selectedSection.id,
            enabled: false,
          },
        });
      } else {
        await api.createCivitaiShowcaseSchedule({
          actionType: 'upsert_section',
          scheduledAt: startIso,
          autoHideAt: autoHideIso,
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
      const when = formatDateTimeLabel(startIso) ?? startIso;
      onPushToast?.(
        autoHideIso
          ? `Scheduled "${selectedSection.title}" for ${when} (with auto-hide).`
          : `Scheduled "${selectedSection.title}" for ${when}.`,
        'success'
      );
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

    let autoHideIso: string | null = null;
    if (mode === 'publish' && enableAutoHide) {
      autoHideIso = localDateTimeToIso(autoHideLocal);
      if (!autoHideIso || Date.parse(autoHideIso) <= Date.parse(startIso)) {
        setLocalError('Auto-hide time must be after the publish time.');
        return;
      }
    }

    await submitSectionSchedule(mode, startIso, autoHideIso);
  };

  /** One-click publish sync: queues the section 2 minutes after its latest scheduled item. */
  const handleReleaseWithItems = async () => {
    if (!selectedSection || !releaseLock || isSubmitting) return;
    setLocalError(null);
    setMode('publish');
    const snappedLocal = toDateTimeLocalValue(new Date(releaseLock.earliestAllowedMs));
    setStartLocal(snappedLocal);

    let autoHideIso: string | null = null;
    if (enableAutoHide) {
      const candidate = localDateTimeToIso(autoHideLocal);
      if (candidate && Date.parse(candidate) > releaseLock.earliestAllowedMs) {
        autoHideIso = candidate;
      } else {
        setLocalError('Auto-hide time must be after the synced release time.');
        return;
      }
    }

    await submitSectionSchedule('publish', releaseLock.earliestAllowedIso, autoHideIso);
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

  return (
    <div className="bg-zinc-900 border border-violet-500/35 rounded-xl p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-zinc-800">
        <div className="flex items-center gap-2">
          <CalendarClock className="w-4 h-4 text-violet-400 shrink-0" />
          <div>
            <h3 className="text-xs font-semibold text-zinc-100">
              Couchy Showcase Scheduler
            </h3>
            <p className="text-[11px] text-zinc-400">
              Runs automatically while Couchy is online (and catches up missed jobs on startup).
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
                onClick={() => setMode('publish')}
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
                disabled={!sectionExistsOnCivitai}
                title={
                  sectionExistsOnCivitai
                    ? 'Hide this showcase section at the scheduled time'
                    : 'Save section to Civitai first before scheduling a hide action'
                }
                onClick={() => setMode('hide')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer disabled:opacity-40 transition-colors ${
                  mode === 'hide'
                    ? 'bg-violet-600 text-white font-medium'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <EyeOff className="w-3 h-3" />
                <span>Hide Section</span>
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
                    Publish time is locked until{' '}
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
                {mode === 'publish' ? 'Go Live At' : 'Hide At'}
              </label>
              <input
                type="datetime-local"
                value={startLocal}
                min={mode === 'publish' ? minPublishLocal : undefined}
                onChange={(e) => {
                  setStartLocal(e.target.value);
                  setLocalError(null);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
              />
            </div>

            {mode === 'publish' && (
              <div className="flex flex-wrap items-end gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer pb-2">
                  <input
                    type="checkbox"
                    checked={enableAutoHide}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setEnableAutoHide(next);
                      if (next) setAutoHideLocal(getDefaultAutoHideLocalValue(startLocal));
                    }}
                    className="rounded border-zinc-700 bg-zinc-900 text-violet-500"
                  />
                  <span>Auto-hide later</span>
                </label>

                {enableAutoHide && (
                  <div>
                    <label className="block text-[10px] font-medium text-zinc-400 mb-1">
                      Hide At
                    </label>
                    <input
                      type="datetime-local"
                      value={autoHideLocal}
                      onChange={(e) => {
                        setAutoHideLocal(e.target.value);
                        setLocalError(null);
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                    />
                  </div>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium disabled:opacity-50 cursor-pointer transition-colors"
            >
              {isSubmitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CalendarClock className="w-3.5 h-3.5" />
              )}
              <span>Queue Schedule</span>
            </button>
          </div>
        </form>
      ) : (
        <div className="text-[11px] text-zinc-500">
          Select a showcase section below to schedule when it publishes or hides.
        </div>
      )}

      {localError && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-rose-950/40 border border-rose-800/60 text-xs text-rose-200">
          <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
          <span>{localError}</span>
        </div>
      )}

      {/* Active & Recent Queue */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-semibold uppercase tracking-wider text-zinc-400">
            Scheduled Queue ({pendingOrFailed.length})
          </span>
          {isLoading && <Loader2 className="w-3.5 h-3.5 text-violet-400 animate-spin" />}
        </div>

        {pendingOrFailed.length === 0 ? (
          <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 px-3 py-3 text-[11px] text-zinc-500">
            No pending showcase schedules. Queue a section drop above or use “Schedule for later”
            inside any item’s Showcase popover.
          </div>
        ) : (
          <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
            {pendingOrFailed.map((item) => {
              const isFailed = item.status === 'failed';
              const isBusy = busyId === item.id;
              return (
                <div
                  key={item.id}
                  className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border ${
                    isFailed
                      ? 'bg-rose-950/20 border-rose-800/50'
                      : 'bg-zinc-950/75 border-zinc-800'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {isFailed ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                      ) : (
                        <Clock className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                      )}
                      <span className="text-xs font-medium text-zinc-100 truncate">
                        {item.title}
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-zinc-400 mt-0.5">
                      {formatDateTimeLabel(item.scheduledAt) ?? item.scheduledAt}
                      {item.lastError ? (
                        <span
                          className={`font-sans ${isFailed ? 'text-rose-300' : 'text-amber-300'}`}
                        >
                          {' '}
                          · {item.lastError}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleRunNow(item)}
                      title="Run immediately on Civitai"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-900 hover:bg-emerald-600/25 border border-zinc-800 hover:border-emerald-500/50 text-[11px] text-emerald-300 cursor-pointer disabled:opacity-40 transition-colors"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Play className="w-3 h-3" />
                      )}
                      <span>Run Now</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDelete(item)}
                      title="Cancel scheduled job"
                      className="p-1.5 rounded-md text-zinc-400 hover:text-rose-300 hover:bg-rose-950/40 cursor-pointer disabled:opacity-40 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {completed.length > 0 && (
          <div className="pt-2 border-t border-zinc-800/70 space-y-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Recently Executed
            </div>
            {completed.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-zinc-950/40 border border-zinc-800/60 text-[11px] text-zinc-400"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <CheckCircle2 className="w-3 h-3 text-emerald-500/80 shrink-0" />
                  <span className="truncate">{item.title}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-[10px] text-zinc-500">
                    {formatDateTimeLabel(item.executedAt ?? item.scheduledAt)}
                  </span>
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => void handleDelete(item)}
                    title="Dismiss from history"
                    className="text-zinc-600 hover:text-zinc-300 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
