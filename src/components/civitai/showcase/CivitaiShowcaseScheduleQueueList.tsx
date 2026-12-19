import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Loader2,
  Pencil,
  Play,
  Trash2,
  X,
} from 'lucide-react';
import type { CivitaiShowcaseScheduleRecord } from '../../../shared/civitaiShowcaseTypes.ts';
import {
  formatDateTimeLabel,
  localDateTimeToIso,
  toDateTimeLocalValue,
} from '../upload/civitaiUploadHelpers.ts';

export interface UnifiedScheduleEditPayload {
  scheduledAtIso: string;
  /** Present when editing a Publish (`upsert_section`) job to control its paired finish job. */
  finishEnabled?: boolean;
  finishAction?: 'hide' | 'delete';
  finishAtIso?: string | null;
  pairedFinishJob?: CivitaiShowcaseScheduleRecord | null;
  /** Present when editing a standalone Hide/Delete job so the user can swap Hide ↔ Delete. */
  standaloneFinishAction?: 'hide' | 'delete';
}

interface CivitaiShowcaseScheduleQueueListProps {
  schedules: CivitaiShowcaseScheduleRecord[];
  isLoading: boolean;
  busyId: number | null;
  onSaveEdit: (
    item: CivitaiShowcaseScheduleRecord,
    edit: UnifiedScheduleEditPayload
  ) => Promise<void>;
  onRunNow: (item: CivitaiShowcaseScheduleRecord) => Promise<void>;
  onDelete: (item: CivitaiShowcaseScheduleRecord) => Promise<void>;
}

function getDefaultFinishAfterLocal(startLocal: string): string {
  const baseMs = Date.parse(startLocal);
  const start = Number.isFinite(baseMs) ? baseMs : Date.now();
  return toDateTimeLocalValue(new Date(start + 7 * 24 * 60 * 60 * 1000));
}

function isStandaloneFinishJob(item: CivitaiShowcaseScheduleRecord): boolean {
  return (
    item.actionType === 'delete_section' ||
    (item.actionType === 'set_visibility' && item.payload.enabled === false)
  );
}

function getActionMeta(item: CivitaiShowcaseScheduleRecord): {
  badge: string;
  badgeClass: string;
  Icon: React.FC<{ className?: string }>;
} {
  if (item.actionType === 'delete_section') {
    return {
      badge: 'Delete',
      badgeClass: 'bg-rose-950/70 border-rose-500/45 text-rose-200',
      Icon: Trash2,
    };
  }
  if (item.actionType === 'set_visibility' && item.payload.enabled === false) {
    return {
      badge: 'Hide',
      badgeClass: 'bg-amber-950/70 border-amber-500/45 text-amber-200',
      Icon: EyeOff,
    };
  }
  if (item.actionType === 'upsert_section' || item.actionType === 'set_visibility') {
    return {
      badge: 'Publish',
      badgeClass: 'bg-violet-950/70 border-violet-500/45 text-violet-200',
      Icon: Eye,
    };
  }
  return {
    badge: 'Add',
    badgeClass: 'bg-indigo-950/70 border-indigo-500/45 text-indigo-200',
    Icon: Clock,
  };
}

/**
 * Displays pending/failed and recently executed Civitai showcase jobs with a single unified
 * Edit control that mirrors the initial Start + Schedule finish (Hide/Delete) form.
 */
export const CivitaiShowcaseScheduleQueueList: React.FC<CivitaiShowcaseScheduleQueueListProps> = ({
  schedules,
  isLoading,
  busyId,
  onSaveEdit,
  onRunNow,
  onDelete,
}) => {
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editStartLocal, setEditStartLocal] = useState<string>('');
  const [editFinishEnabled, setEditFinishEnabled] = useState<boolean>(false);
  const [editFinishAction, setEditFinishAction] = useState<'hide' | 'delete'>('hide');
  const [editFinishLocal, setEditFinishLocal] = useState<string>('');
  const [editError, setEditError] = useState<string | null>(null);

  const { pendingOrFailed, completed, finishJobBySectionId } = useMemo(() => {
    const active: CivitaiShowcaseScheduleRecord[] = [];
    const done: CivitaiShowcaseScheduleRecord[] = [];
    const finishBySection = new Map<string, CivitaiShowcaseScheduleRecord>();

    for (const item of schedules) {
      if (item.status === 'completed') {
        done.push(item);
      } else {
        active.push(item);
        if (isStandaloneFinishJob(item) && item.payload.sectionId && !finishBySection.has(item.payload.sectionId)) {
          finishBySection.set(item.payload.sectionId, item);
        }
      }
    }
    return {
      pendingOrFailed: active,
      completed: done.slice(0, 6),
      finishJobBySectionId: finishBySection,
    };
  }, [schedules]);

  const openUnifiedEdit = (item: CivitaiShowcaseScheduleRecord) => {
    const parsedStart = new Date(item.scheduledAt);
    const startLocal = toDateTimeLocalValue(
      Number.isNaN(parsedStart.getTime()) ? new Date() : parsedStart
    );
    setEditingId(item.id);
    setEditStartLocal(startLocal);
    setEditError(null);

    if (item.actionType === 'upsert_section') {
      const sectionId = item.payload.section?.id;
      const pairedFinish = sectionId ? finishJobBySectionId.get(sectionId) ?? null : null;
      if (pairedFinish) {
        const parsedEnd = new Date(pairedFinish.scheduledAt);
        setEditFinishEnabled(true);
        setEditFinishAction(pairedFinish.actionType === 'delete_section' ? 'delete' : 'hide');
        setEditFinishLocal(
          toDateTimeLocalValue(Number.isNaN(parsedEnd.getTime()) ? new Date() : parsedEnd)
        );
      } else {
        setEditFinishEnabled(false);
        setEditFinishAction('hide');
        setEditFinishLocal(getDefaultFinishAfterLocal(startLocal));
      }
    } else if (isStandaloneFinishJob(item)) {
      setEditFinishEnabled(false);
      setEditFinishAction(item.actionType === 'delete_section' ? 'delete' : 'hide');
      setEditFinishLocal('');
    } else {
      setEditFinishEnabled(false);
      setEditFinishAction('hide');
      setEditFinishLocal('');
    }
  };

  const handleSave = async (item: CivitaiShowcaseScheduleRecord) => {
    const startIso = localDateTimeToIso(editStartLocal);
    if (!startIso || Date.parse(startIso) <= Date.now()) {
      setEditError('Choose a future date and time.');
      return;
    }

    if (item.actionType === 'upsert_section') {
      const sectionId = item.payload.section?.id;
      const pairedFinishJob = sectionId ? finishJobBySectionId.get(sectionId) ?? null : null;
      let finishAtIso: string | null = null;
      if (editFinishEnabled) {
        finishAtIso = localDateTimeToIso(editFinishLocal);
        if (!finishAtIso || Date.parse(finishAtIso) <= Date.parse(startIso)) {
          setEditError('Finish time must be after the start time.');
          return;
        }
      }
      setEditError(null);
      await onSaveEdit(item, {
        scheduledAtIso: startIso,
        finishEnabled: editFinishEnabled,
        finishAction: editFinishAction,
        finishAtIso,
        pairedFinishJob,
      });
      setEditingId(null);
      return;
    }

    if (isStandaloneFinishJob(item)) {
      setEditError(null);
      await onSaveEdit(item, {
        scheduledAtIso: startIso,
        standaloneFinishAction: editFinishAction,
      });
      setEditingId(null);
      return;
    }

    setEditError(null);
    await onSaveEdit(item, { scheduledAtIso: startIso });
    setEditingId(null);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-semibold uppercase tracking-wider text-zinc-400">
          Scheduled Queue ({pendingOrFailed.length})
        </span>
        {isLoading && <Loader2 className="w-3.5 h-3.5 text-violet-400 animate-spin" />}
      </div>

      {pendingOrFailed.length === 0 ? (
        <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 px-3 py-3 text-[11px] text-zinc-500">
          No pending showcase schedules. Queue a start/finish schedule above or use “Schedule for
          later” inside any item’s Showcase popover.
        </div>
      ) : (
        <div className="space-y-1.5 max-h-72 overflow-y-auto pr-0.5">
          {pendingOrFailed.map((item) => {
            const isFailed = item.status === 'failed';
            const isBusy = busyId === item.id;
            const isEditing = editingId === item.id;
            const meta = getActionMeta(item);
            const ActionIcon = meta.Icon;
            const isPublishJob = item.actionType === 'upsert_section';
            const isFinishJob = isStandaloneFinishJob(item);

            return (
              <div
                key={item.id}
                className={`px-3 py-2 rounded-lg border space-y-2 ${
                  isFailed
                    ? 'bg-rose-950/20 border-rose-800/50'
                    : 'bg-zinc-950/75 border-zinc-800'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {isFailed ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                      ) : (
                        <ActionIcon className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                      )}
                      <span
                        className={`px-1.5 py-0.2 rounded border text-[9px] font-semibold uppercase tracking-wide shrink-0 ${meta.badgeClass}`}
                      >
                        {meta.badge}
                      </span>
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
                      onClick={() => (isEditing ? setEditingId(null) : openUnifiedEdit(item))}
                      title="Edit schedule"
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] cursor-pointer disabled:opacity-40 transition-colors ${
                        isEditing
                          ? 'bg-violet-600/25 border-violet-500/60 text-violet-200'
                          : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-800 text-zinc-300 hover:text-zinc-100'
                      }`}
                    >
                      <Pencil className="w-3 h-3" />
                      <span>Edit</span>
                    </button>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void onRunNow(item)}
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
                      onClick={() => void onDelete(item)}
                      title="Cancel scheduled job"
                      className="p-1.5 rounded-md text-zinc-400 hover:text-rose-300 hover:bg-rose-950/40 cursor-pointer disabled:opacity-40 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Unified inline schedule editor matching the initial Start + Finish checkbox layout */}
                {isEditing && (
                  <div className="pt-2.5 border-t border-zinc-800/80 flex flex-wrap items-end gap-3">
                    {isFinishJob && (
                      <div>
                        <label className="block text-[10px] font-medium text-zinc-400 mb-1">
                          Finish Action
                        </label>
                        <div className="inline-flex rounded-lg bg-zinc-900 border border-zinc-700 p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setEditFinishAction('hide')}
                            className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                              editFinishAction === 'hide'
                                ? 'bg-amber-600 text-white font-medium'
                                : 'text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            Hide
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditFinishAction('delete')}
                            className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                              editFinishAction === 'delete'
                                ? 'bg-rose-600 text-white font-medium'
                                : 'text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    )}

                    <div>
                      <label className="block text-[10px] font-medium text-zinc-400 mb-1">
                        {isPublishJob
                          ? 'Start (Go Live At)'
                          : isFinishJob
                          ? editFinishAction === 'delete'
                            ? 'Delete At'
                            : 'Hide At'
                          : 'Scheduled At'}
                      </label>
                      <input
                        type="datetime-local"
                        value={editStartLocal}
                        onChange={(e) => {
                          setEditStartLocal(e.target.value);
                          setEditError(null);
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                      />
                    </div>

                    {isPublishJob && (
                      <div className="flex flex-wrap items-end gap-2.5">
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer pb-2">
                          <input
                            type="checkbox"
                            checked={editFinishEnabled}
                            onChange={(e) => {
                              const next = e.target.checked;
                              setEditFinishEnabled(next);
                              if (next && !editFinishLocal) {
                                setEditFinishLocal(getDefaultFinishAfterLocal(editStartLocal));
                              }
                            }}
                            className="rounded border-zinc-700 bg-zinc-900 text-violet-500"
                          />
                          <span>Schedule finish</span>
                        </label>

                        {editFinishEnabled && (
                          <>
                            <div>
                              <label className="block text-[10px] font-medium text-zinc-400 mb-1">
                                Finish Action
                              </label>
                              <div className="inline-flex rounded-lg bg-zinc-900 border border-zinc-700 p-0.5 text-[11px]">
                                <button
                                  type="button"
                                  onClick={() => setEditFinishAction('hide')}
                                  className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                                    editFinishAction === 'hide'
                                      ? 'bg-amber-600 text-white font-medium'
                                      : 'text-zinc-400 hover:text-zinc-200'
                                  }`}
                                >
                                  Hide
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditFinishAction('delete')}
                                  className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                                    editFinishAction === 'delete'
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
                                {editFinishAction === 'delete' ? 'Delete At' : 'Hide At'}
                              </label>
                              <input
                                type="datetime-local"
                                value={editFinishLocal}
                                min={editStartLocal}
                                onChange={(e) => {
                                  setEditFinishLocal(e.target.value);
                                  setEditError(null);
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                              />
                            </div>
                          </>
                        )}
                      </div>
                    )}

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleSave(item)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Save</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-zinc-200 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Cancel</span>
                      </button>
                    </div>

                    {editError && <span className="w-full text-[11px] text-rose-300">{editError}</span>}
                  </div>
                )}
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
                  onClick={() => void onDelete(item)}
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
  );
};
