import React, { useEffect, useMemo, useState } from 'react';
import { Layers, Loader2, Upload, X, XCircle } from 'lucide-react';
import type { CivitaiModelUploadJob } from '../../shared/civitaiUploadTypes.ts';
import type { ComfyUiLiveStatus, QueuedGhostCardItem } from '../../shared/types.ts';
import type { getCivitaiUploadProgressSummary } from '../../hooks/useCivitaiUploadMonitor.ts';
import { TopNavQueueJobRow } from './TopNavQueueJobRow.tsx';

export type CancelJobPayload = Pick<
  QueuedGhostCardItem,
  'itemId' | 'batchId' | 'comfyuiPromptId' | 'batchTotalCount'
> & {
  scope?: 'item' | 'batch';
  itemIndex?: number;
};

interface TopNavQueueTabProps {
  comfyStatus: ComfyUiLiveStatus;
  queueItems: QueuedGhostCardItem[];
  onCancelJob?: (ghost: CancelJobPayload) => Promise<void> | void;
  onCancelAllJobs?: () => Promise<void> | void;
  activeCivitaiUpload?: CivitaiModelUploadJob | null;
  uploadProgress?: ReturnType<typeof getCivitaiUploadProgressSummary> | null;
  onOpenCivitaiUpload?: () => void;
  onCloseDropdown: () => void;
}

const STATE_SORT_ORDER: Record<QueuedGhostCardItem['state'], number> = {
  generating: 0,
  indexing: 1,
  queued: 2,
};

type QueueDisplayEntry =
  | { kind: 'single'; job: QueuedGhostCardItem }
  | { kind: 'group'; batchId: number; jobs: QueuedGhostCardItem[] };

/**
 * Queue tab panel inside the top-right activity dropdown.
 * Lists every active/queued job individually (grouping multi-image batches inside
 * a subtle bordered container) with per-job Cancel, per-batch Cancel, and Cancel All controls.
 */
export const TopNavQueueTab: React.FC<TopNavQueueTabProps> = ({
  comfyStatus,
  queueItems,
  onCancelJob,
  onCancelAllJobs,
  activeCivitaiUpload = null,
  uploadProgress = null,
  onOpenCivitaiUpload,
  onCloseDropdown,
}) => {
  const [cancellingItemIds, setCancellingItemIds] = useState<Set<number>>(new Set());
  const [cancellingBatchIds, setCancellingBatchIds] = useState<Set<number>>(new Set());
  const [isCancellingAll, setIsCancellingAll] = useState(false);
  const [confirmCancelAll, setConfirmCancelAll] = useState(false);

  const isComfyBusy = comfyStatus.runningCount > 0 || comfyStatus.queuedCount > 0;
  const totalComfyJobs = comfyStatus.runningCount + comfyStatus.queuedCount;
  const isCivitaiUploading = Boolean(uploadProgress?.isActive && activeCivitaiUpload);

  // Order running jobs first, then indexing, then queued jobs in FIFO execution order
  const { sortedJobs, queuedPosByItemId, displayEntries } = useMemo(() => {
    const sorted = [...queueItems].sort((a, b) => {
      const rankDiff = STATE_SORT_ORDER[a.state] - STATE_SORT_ORDER[b.state];
      if (rankDiff !== 0) return rankDiff;
      const ta = Date.parse(a.createdAt) || 0;
      const tb = Date.parse(b.createdAt) || 0;
      if (ta !== tb) return ta - tb;
      if (a.batchId !== b.batchId) return a.batchId - b.batchId;
      return a.itemIndex - b.itemIndex;
    });

    const posMap = new Map<number, number>();
    let qPos = 0;
    for (const job of sorted) {
      if (job.state === 'queued') {
        qPos += 1;
        posMap.set(job.itemId, qPos);
      }
    }

    // Count items per real generation batch so multi-shot batches render in bordered groups
    const batchCounts = new Map<number, number>();
    for (const job of sorted) {
      if (job.batchId > 0 && job.batchId < 1_000_000) {
        batchCounts.set(job.batchId, (batchCounts.get(job.batchId) ?? 0) + 1);
      }
    }

    const entries: QueueDisplayEntry[] = [];
    const groupByBatchId = new Map<number, { kind: 'group'; batchId: number; jobs: QueuedGhostCardItem[] }>();
    for (const job of sorted) {
      const isRealBatch = job.batchId > 0 && job.batchId < 1_000_000;
      const isMultiImageGroup =
        isRealBatch && ((job.batchTotalCount ?? 1) > 1 || (batchCounts.get(job.batchId) ?? 0) > 1);
      if (isMultiImageGroup) {
        let group = groupByBatchId.get(job.batchId);
        if (!group) {
          group = { kind: 'group', batchId: job.batchId, jobs: [] };
          groupByBatchId.set(job.batchId, group);
          entries.push(group);
        }
        group.jobs.push(job);
      } else {
        entries.push({ kind: 'single', job });
      }
    }

    return { sortedJobs: sorted, queuedPosByItemId: posMap, displayEntries: entries };
  }, [queueItems]);

  const cancellableJobs = useMemo(
    () => sortedJobs.filter((job) => job.state !== 'indexing'),
    [sortedJobs]
  );

  const canCancelAll = Boolean(onCancelAllJobs && (cancellableJobs.length > 0 || isComfyBusy));
  const cancelAllCount = Math.max(cancellableJobs.length, totalComfyJobs);

  // Auto-reset the inline Cancel All confirmation after 4 seconds or if the queue clears
  useEffect(() => {
    if (!confirmCancelAll) return;
    if (!canCancelAll) {
      setConfirmCancelAll(false);
      return;
    }
    const timer = setTimeout(() => setConfirmCancelAll(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmCancelAll, canCancelAll]);

  const handleCancelSingle = async (job: QueuedGhostCardItem) => {
    if (
      !onCancelJob ||
      cancellingItemIds.has(job.itemId) ||
      cancellingBatchIds.has(job.batchId) ||
      isCancellingAll
    ) {
      return;
    }
    setCancellingItemIds((prev) => new Set(prev).add(job.itemId));
    try {
      await onCancelJob({
        itemId: job.itemId,
        batchId: job.batchId,
        comfyuiPromptId: job.comfyuiPromptId,
        batchTotalCount: job.batchTotalCount,
        itemIndex: job.itemIndex,
        scope: 'item',
      });
    } finally {
      setCancellingItemIds((prev) => {
        const next = new Set(prev);
        next.delete(job.itemId);
        return next;
      });
    }
  };

  const handleCancelBatch = async (batchId: number, firstJob: QueuedGhostCardItem) => {
    if (!onCancelJob || cancellingBatchIds.has(batchId) || isCancellingAll) return;
    setCancellingBatchIds((prev) => new Set(prev).add(batchId));
    try {
      await onCancelJob({
        itemId: firstJob.itemId,
        batchId,
        comfyuiPromptId: firstJob.comfyuiPromptId,
        batchTotalCount: firstJob.batchTotalCount,
        scope: 'batch',
      });
    } finally {
      setCancellingBatchIds((prev) => {
        const next = new Set(prev);
        next.delete(batchId);
        return next;
      });
    }
  };

  const executeCancelAll = async () => {
    if (!onCancelAllJobs || isCancellingAll) return;
    setConfirmCancelAll(false);
    setIsCancellingAll(true);
    try {
      await onCancelAllJobs();
    } finally {
      setIsCancellingAll(false);
    }
  };

  const handleCancelAllClick = () => {
    if (isCancellingAll) return;
    if (cancelAllCount >= 2 && !confirmCancelAll) {
      setConfirmCancelAll(true);
      return;
    }
    void executeCancelAll();
  };

  const hasAnyQueueContent = sortedJobs.length > 0 || isComfyBusy || isCivitaiUploading;

  if (!hasAnyQueueContent) {
    return (
      <div className="p-6 text-center text-zinc-500">
        Queue is empty. Active generations and uploads will appear here.
      </div>
    );
  }

  return (
    <div>
      {/* Queue Sub-Header with Summary & Cancel All Action */}
      {(sortedJobs.length > 0 || isComfyBusy) && (
        <div className="px-4 py-2 border-b border-zinc-800/60 flex items-center justify-between gap-2 text-[11px]">
          <span className="font-mono tabular-nums text-zinc-400">
            {isComfyBusy
              ? `${comfyStatus.runningCount} running · ${comfyStatus.queuedCount} queued`
              : `${sortedJobs.length} finishing`}
          </span>

          {canCancelAll && (
            <div className="flex items-center gap-1.5 shrink-0">
              {confirmCancelAll ? (
                <>
                  <button
                    type="button"
                    onClick={() => void executeCancelAll()}
                    disabled={isCancellingAll}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/45 text-rose-200 font-medium cursor-pointer transition-colors disabled:opacity-50"
                    title="Confirm cancelling all running and queued jobs"
                  >
                    <XCircle className="w-3 h-3" />
                    <span>Cancel all ({cancelAllCount})?</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmCancelAll(false)}
                    className="p-0.5 rounded text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 cursor-pointer transition-colors"
                    aria-label="Keep queue"
                    title="Keep queue"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleCancelAllClick}
                  disabled={isCancellingAll}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 hover:text-rose-200 font-medium cursor-pointer transition-colors disabled:opacity-50"
                  title="Stop running generation and clear all queued jobs"
                >
                  {isCancellingAll ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <XCircle className="w-3 h-3" />
                  )}
                  <span>{isCancellingAll ? 'Cancelling...' : 'Cancel All'}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Scrollable Queue Rows */}
      <div className="max-h-80 overflow-y-auto divide-y divide-zinc-800/60">
        {/* Active Civitai Background Upload Card */}
        {isCivitaiUploading && activeCivitaiUpload && uploadProgress && (
          <button
            type="button"
            onClick={() => {
              onCloseDropdown();
              onOpenCivitaiUpload?.();
            }}
            className="w-full px-4 py-2.5 text-left hover:bg-zinc-900/60 transition-colors space-y-1.5 group cursor-pointer"
            title="Open Civitai Model Uploader"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Upload className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <span className="font-semibold text-indigo-100 group-hover:text-white truncate">
                  Civitai Upload · {activeCivitaiUpload.localModelName}
                </span>
              </div>
              <span className="font-mono tabular-nums text-[11px] text-indigo-300 shrink-0">
                {activeCivitaiUpload.completedSteps}/{activeCivitaiUpload.totalSteps}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-zinc-400">
              <span className="truncate">{uploadProgress.stepText}</span>
              <span className="text-indigo-300 shrink-0">{uploadProgress.percent}%</span>
            </div>
            <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-indigo-500 transition-all duration-300"
                style={{ width: `${Math.max(5, uploadProgress.percent)}%` }}
              />
            </div>
          </button>
        )}

        {/* Active ComfyUI Jobs (Standalone Rows + Bordered Multi-Image Batch Groups) */}
        {displayEntries.map((entry) => {
          if (entry.kind === 'single') {
            const { job } = entry;
            return (
              <TopNavQueueJobRow
                key={`${job.batchId}-${job.itemId}-${job.comfyuiPromptId || 'local'}`}
                job={job}
                comfyStatus={comfyStatus}
                queuedPosition={queuedPosByItemId.get(job.itemId) ?? null}
                isCancelling={cancellingItemIds.has(job.itemId) || isCancellingAll}
                canCancel={Boolean(onCancelJob)}
                onCancel={() => void handleCancelSingle(job)}
              />
            );
          }

          const head = entry.jobs[0];
          const groupTitle =
            head.characterName || head.workflowName || head.checkpointName || 'Batch Generation';
          const showGroupWorkflow =
            Boolean(head.characterName && head.workflowName && head.workflowName !== head.characterName);
          const cancellableInGroup = entry.jobs.filter((j) => j.state !== 'indexing');
          const isBatchCancelling = cancellingBatchIds.has(entry.batchId) || isCancellingAll;
          const totalShots = Math.max(head.batchTotalCount ?? 1, entry.jobs.length);

          return (
            <div key={`batch-group-${entry.batchId}`} className="px-3 py-2">
              <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/30 overflow-hidden">
                {/* Group Header */}
                <div className="px-3 py-1.5 bg-zinc-900/80 border-b border-zinc-800/80 flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Layers className="w-3 h-3 text-indigo-400 shrink-0" />
                      <span className="font-semibold text-zinc-100 truncate" title={groupTitle}>
                        {groupTitle}
                      </span>
                      <span className="text-[10px] font-mono tabular-nums text-zinc-400 shrink-0">
                        · {entry.jobs.length}/{totalShots} left
                      </span>
                    </div>
                    {showGroupWorkflow && (
                      <div className="text-[10px] text-zinc-500 truncate pl-[18px]">
                        {head.workflowName}
                      </div>
                    )}
                  </div>

                  {onCancelJob && cancellableInGroup.length >= 2 && (
                    <button
                      type="button"
                      onClick={() => void handleCancelBatch(entry.batchId, head)}
                      disabled={isBatchCancelling}
                      className="text-[10px] font-medium text-zinc-400 hover:text-rose-300 shrink-0 cursor-pointer transition-colors disabled:opacity-50"
                      title={`Cancel all ${cancellableInGroup.length} remaining shots in this batch`}
                    >
                      {isBatchCancelling ? 'Cancelling...' : 'Cancel batch'}
                    </button>
                  )}
                </div>

                {/* Individual Shots Inside the Group */}
                <div className="divide-y divide-zinc-800/60">
                  {entry.jobs.map((job) => (
                    <TopNavQueueJobRow
                      key={`${job.batchId}-${job.itemId}-${job.comfyuiPromptId || 'local'}`}
                      job={job}
                      comfyStatus={comfyStatus}
                      queuedPosition={queuedPosByItemId.get(job.itemId) ?? null}
                      inGroup
                      isCancelling={
                        cancellingItemIds.has(job.itemId) || isBatchCancelling
                      }
                      canCancel={Boolean(onCancelJob)}
                      onCancel={() => void handleCancelSingle(job)}
                    />
                  ))}
                </div>
              </div>
            </div>
          );
        })}

        {/* Fallback Row when ComfyUI reports busy before queue metadata arrives */}
        {sortedJobs.length === 0 && isComfyBusy && (
          <div className="px-4 py-3 space-y-1.5 bg-indigo-500/[0.06]">
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-indigo-200">
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin" />
                <span>
                  Running job
                  {comfyStatus.step !== null && comfyStatus.maxSteps !== null
                    ? ` (Step ${comfyStatus.step}/${comfyStatus.maxSteps})`
                    : ''}
                </span>
              </span>
              <span>
                {comfyStatus.progressPercent !== null
                  ? `${comfyStatus.progressPercent}%`
                  : 'Executing...'}
              </span>
            </div>
            <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-indigo-500 transition-all duration-300"
                style={{ width: `${comfyStatus.progressPercent ?? 15}%` }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
