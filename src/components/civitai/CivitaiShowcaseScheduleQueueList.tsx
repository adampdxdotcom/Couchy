import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarPlus,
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
import type { CivitaiShowcaseScheduleRecord } from '../../shared/civitaiShowcaseTypes.ts';
import {
  formatDateTimeLabel,
  localDateTimeToIso,
  toDateTimeLocalValue,
} from './civitaiUploadHelpers.ts';

interface CivitaiShowcaseScheduleQueueListProps {
  schedules: CivitaiShowcaseScheduleRecord[];
  isLoading: boolean;
  busyId: number | null;
  onReschedule: (item: CivitaiShowcaseScheduleRecord, newIso: string) => Promise<void>;
  onAddFinish: (
    publishItem: CivitaiShowcaseScheduleRecord,
    finishAction: 'hide' | 'delete',
    finishIso: string
  ) => Promise<void>;
  onRunNow: (item: CivitaiShowcaseScheduleRecord) => Promise<void>;
  onDelete: (item: CivitaiShowcaseScheduleRecord) => Promise<void>;
}

function getDefaultFinishAfterIso(startIso: string): string {
  const baseMs = Date.parse(startIso);
  const start = Number.isFinite(baseMs) ? baseMs : Date.now();
  return toDateTimeLocalValue(new Date(start + 7 * 24 * 60 * 60 * 1000));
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
 * Displays pending/failed and recently executed Civitai showcase jobs with inline
 * date/time rescheduling and a quick "+ Finish" (Hide / Delete) shortcut on publish jobs.
 */
export const CivitaiShowcaseScheduleQueueList: React.FC<CivitaiShowcaseScheduleQueueListProps> = ({
  schedules,
  isLoading,
  busyId,
  onReschedule,
  onAddFinish,
  onRunNow,
  onDelete,
}) => {
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editLocal, setEditLocal] = useState<string>('');
  const [editError, setEditError] = useState<string | null>(null);

  const [addingFinishForId, setAddingFinishForId] = useState<number | null>(null);
  const [finishAction, setFinishAction] = useState<'hide' | 'delete'>('delete');
  const [finishLocal, setFinishLocal] = useState<string>('');
  const [finishError, setFinishError] = useState<string | null>(null);

  const { pendingOrFailed, completed, sectionsWithPendingFinish } = useMemo(() => {
    const active: CivitaiShowcaseScheduleRecord[] = [];
    const done: CivitaiShowcaseScheduleRecord[] = [];
    const finishSectionIds = new Set<string>();

    for (const item of schedules) {
      if (item.status === 'completed') {
        done.push(item);
      } else {
        active.push(item);
        const isFinishJob =
          item.actionType === 'delete_section' ||
          (item.actionType === 'set_visibility' && item.payload.enabled === false);
        if (isFinishJob && item.payload.sectionId) {
          finishSectionIds.add(item.payload.sectionId);
        }
      }
    }
    return {
      pendingOrFailed: active,
      completed: done.slice(0, 6),
      sectionsWithPendingFinish: finishSectionIds,
    };
  }, [schedules]);

  const startEdit = (item: CivitaiShowcaseScheduleRecord) => {
    setAddingFinishForId(null);
    setFinishError(null);
    setEditingId(item.id);
    const parsed = new Date(item.scheduledAt);
    setEditLocal(toDateTimeLocalValue(Number.isNaN(parsed.getTime()) ? new Date() : parsed));
    setEditError(null);
  };

  const handleSaveEdit = async (item: CivitaiShowcaseScheduleRecord) => {
    const nextIso = localDateTimeToIso(editLocal);
    if (!nextIso || Date.parse(nextIso) <= Date.now()) {
      setEditError('Choose a future date and time.');
      return;
    }
    setEditError(null);
    await onReschedule(item, nextIso);
    setEditingId(null);
  };

  const startAddFinish = (item: CivitaiShowcaseScheduleRecord) => {
    setEditingId(null);
    setEditError(null);
    setAddingFinishForId(item.id);
    setFinishAction('delete');
    setFinishLocal(getDefaultFinishAfterIso(item.scheduledAt));
    setFinishError(null);
  };

  const handleSaveFinish = async (item: CivitaiShowcaseScheduleRecord) => {
    const finishIso = localDateTimeToIso(finishLocal);
    const publishMs = Date.parse(item.scheduledAt);
    if (!finishIso || Date.parse(finishIso) <= Date.now()) {
      setFinishError('Choose a future finish date and time.');
      return;
    }
    if (Number.isFinite(publishMs) && Date.parse(finishIso) <= publishMs) {
      setFinishError('Finish time must be after the scheduled publish time.');
      return;
    }
    setFinishError(null);
    await onAddFinish(item, finishAction, finishIso);
    setAddingFinishForId(null);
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
            const isAddingFinish = addingFinishForId === item.id;
            const meta = getActionMeta(item);
            const ActionIcon = meta.Icon;
            const publishSectionId =
              item.actionType === 'upsert_section' ? item.payload.section?.id : null;
            const canQuickAddFinish =
              Boolean(publishSectionId) && !sectionsWithPendingFinish.has(publishSectionId!);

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
                    {canQuickAddFinish && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          isAddingFinish ? setAddingFinishForId(null) : startAddFinish(item)
                        }
                        title="Schedule a Hide or Delete finish time for this showcase"
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] cursor-pointer disabled:opacity-40 transition-colors ${
                          isAddingFinish
                            ? 'bg-rose-600/20 border-rose-500/50 text-rose-200'
                            : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-800 text-zinc-300 hover:text-zinc-100'
                        }`}
                      >
                        <CalendarPlus className="w-3 h-3" />
                        <span>+ Finish</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => (isEditing ? setEditingId(null) : startEdit(item))}
                      title="Adjust scheduled date and time"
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

                {/* Inline reschedule editor */}
                {isEditing && (
                  <div className="pt-2 border-t border-zinc-800/80 flex flex-wrap items-center gap-2">
                    <span className="text-[10px] font-medium text-zinc-400">New Time:</span>
                    <input
                      type="datetime-local"
                      value={editLocal}
                      onChange={(e) => {
                        setEditLocal(e.target.value);
                        setEditError(null);
                      }}
                      className="px-2 py-1 rounded-md bg-zinc-900 border border-zinc-700 text-[11px] text-zinc-100 focus:outline-none focus:border-violet-500"
                    />
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleSaveEdit(item)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      <Check className="w-3 h-3" />
                      <span>Save Time</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                      <span>Cancel</span>
                    </button>
                    {editError && <span className="w-full text-[11px] text-rose-300">{editError}</span>}
                  </div>
                )}

                {/* Inline "+ Finish" (Hide / Delete) quick form */}
                {isAddingFinish && (
                  <div className="pt-2 border-t border-zinc-800/80 flex flex-wrap items-center gap-2">
                    <span className="text-[10px] font-medium text-zinc-400">Finish Action:</span>
                    <div className="inline-flex rounded-md bg-zinc-900 border border-zinc-800 p-0.5 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setFinishAction('hide')}
                        className={`px-2 py-0.5 rounded cursor-pointer ${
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
                        className={`px-2 py-0.5 rounded cursor-pointer ${
                          finishAction === 'delete'
                            ? 'bg-rose-600 text-white font-medium'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        Delete
                      </button>
                    </div>
                    <input
                      type="datetime-local"
                      value={finishLocal}
                      min={toDateTimeLocalValue(new Date(item.scheduledAt))}
                      onChange={(e) => {
                        setFinishLocal(e.target.value);
                        setFinishError(null);
                      }}
                      className="px-2 py-1 rounded-md bg-zinc-900 border border-zinc-700 text-[11px] text-zinc-100 focus:outline-none focus:border-violet-500"
                    />
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleSaveFinish(item)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      <Check className="w-3 h-3" />
                      <span>Queue {finishAction === 'delete' ? 'Delete' : 'Hide'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setAddingFinishForId(null)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                      <span>Cancel</span>
                    </button>
                    {finishError && (
                      <span className="w-full text-[11px] text-rose-300">{finishError}</span>
                    )}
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
