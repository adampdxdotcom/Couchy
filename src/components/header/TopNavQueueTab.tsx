import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Clock, Layers, Loader2, Upload, X, XCircle } from 'lucide-react';
import type { CivitaiModelUploadJob } from '../../shared/civitaiUploadTypes.ts';
import type { ComfyUiLiveStatus, QueuedGhostCardItem } from '../../shared/types.ts';
import type { getCivitaiUploadProgressSummary } from '../../hooks/useCivitaiUploadMonitor.ts';

export type CancelJobPayload = Pick<
  QueuedGhostCardItem,
  'itemId' | 'batchId' | 'comfyuiPromptId' | 'batchTotalCount'
>;

interface TopNavQueueTabProps {
  comfyStatus: ComfyUiLiveStatus;
  ghostItems: QueuedGhostCardItem[];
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

/**
 * Queue tab panel inside the top-right activity dropdown.
 * Shows currently generating, indexing, and queued ComfyUI jobs (plus any active Civitai upload)
 * with individual Cancel controls and a Cancel All action.
 */
export const TopNavQueueTab: React.FC<TopNavQueueTabProps> = ({
  comfyStatus,
  ghostItems,
  onCancelJob,
  onCancelAllJobs,
  activeCivitaiUpload = null,
  uploadProgress = null,
  onOpenCivitaiUpload,
  onCloseDropdown,
}) => {
  const [cancellingIds, setCancellingIds] = useState<Set<number>>(new Set());
  const [isCancellingAll, setIsCancellingAll] = useState(false);
  const [confirmCancelAll, setConfirmCancelAll] = useState(false);

  const isComfyBusy = comfyStatus.runningCount > 0 || comfyStatus.queuedCount > 0;
  const totalComfyJobs = comfyStatus.runningCount + comfyStatus.queuedCount;
  const isCivitaiUploading = Boolean(uploadProgress?.isActive && activeCivitaiUpload);

  // Order running jobs first, then indexing, then queued jobs in FIFO execution order
  const sortedJobs = useMemo(() => {
    return [...ghostItems].sort((a, b) => {
      const rankDiff = STATE_SORT_ORDER[a.state] - STATE_SORT_ORDER[b.state];
      if (rankDiff !== 0) return rankDiff;
      const ta = Date.parse(a.createdAt) || 0;
      const tb = Date.parse(b.createdAt) || 0;
      if (ta !== tb) return ta - tb;
      if (a.batchId !== b.batchId) return a.batchId - b.batchId;
      return a.itemIndex - b.itemIndex;
    });
  }, [ghostItems]);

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
    if (!onCancelJob || cancellingIds.has(job.itemId) || isCancellingAll) return;
    setCancellingIds((prev) => new Set(prev).add(job.itemId));
    try {
      await onCancelJob({
        itemId: job.itemId,
        batchId: job.batchId,
        comfyuiPromptId: job.comfyuiPromptId,
        batchTotalCount: job.batchTotalCount,
      });
    } finally {
      setCancellingIds((prev) => {
        const next = new Set(prev);
        next.delete(job.itemId);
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

  let queuedPosition = 0;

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
      <div className="max-h-72 overflow-y-auto divide-y divide-zinc-800/60">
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

        {/* Active ComfyUI Generation & Reproduction Jobs */}
        {sortedJobs.map((job) => {
          const isRunning = job.state === 'generating';
          const isIndexing = job.state === 'indexing';
          if (job.state === 'queued') queuedPosition += 1;

          const isSeriesBatch = (job.batchTotalCount ?? 1) > 1;
          const isCancelling = cancellingIds.has(job.itemId) || isCancellingAll;
          const titleLabel =
            job.characterName || job.workflowName || job.checkpointName || 'ComfyUI Generation';
          const showWorkflowSubtitle =
            Boolean(job.characterName && job.workflowName && job.workflowName !== job.characterName);

          const progressPct = isRunning
            ? job.progressPercent ?? comfyStatus.progressPercent
            : isIndexing
            ? 100
            : null;
          const showStepInfo =
            isRunning && comfyStatus.step !== null && comfyStatus.maxSteps !== null;

          return (
            <div
              key={`${job.batchId}-${job.itemId}-${job.comfyuiPromptId || 'local'}`}
              className={`px-4 py-2.5 space-y-1.5 transition-colors ${
                isRunning ? 'bg-indigo-500/[0.06]' : 'hover:bg-zinc-900/50'
              }`}
            >
              {/* Top Row: State + Title + Batch Badge + Cancel Button */}
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {isRunning ? (
                      <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin shrink-0" />
                    ) : isIndexing ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <Clock className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    )}

                    <span
                      className={`font-semibold truncate ${
                        isRunning
                          ? 'text-indigo-100'
                          : isIndexing
                          ? 'text-emerald-200'
                          : 'text-zinc-200'
                      }`}
                      title={titleLabel}
                    >
                      {titleLabel}
                    </span>

                    {isSeriesBatch && (
                      <span
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-[10px] font-mono tabular-nums text-indigo-200 shrink-0"
                        title={`Multi-shot batch (${job.batchCurrentNumber || 1} of ${job.batchTotalCount})`}
                      >
                        <Layers className="w-2.5 h-2.5" />
                        {job.batchCurrentNumber || 1}/{job.batchTotalCount}
                      </span>
                    )}

                    {!isRunning && !isIndexing && (
                      <span className="px-1.5 py-0.5 rounded bg-zinc-800/90 text-[10px] font-mono tabular-nums text-zinc-400 shrink-0">
                        #{queuedPosition}
                      </span>
                    )}
                  </div>

                  {showWorkflowSubtitle && (
                    <div className="text-[10px] text-zinc-500 truncate pl-5">{job.workflowName}</div>
                  )}

                  {job.prompt && (
                    <p
                      className="text-[11px] text-zinc-400 truncate pl-5"
                      title={job.prompt}
                    >
                      {job.prompt}
                    </p>
                  )}
                </div>

                {/* Per-Job Cancel Button (hidden once already finished & indexing) */}
                {!isIndexing && onCancelJob && (
                  <button
                    type="button"
                    onClick={() => void handleCancelSingle(job)}
                    disabled={isCancelling}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-400 hover:text-rose-200 bg-zinc-900/90 hover:bg-rose-500/15 border border-zinc-800 hover:border-rose-500/35 shrink-0 cursor-pointer transition-colors disabled:opacity-50"
                    title={
                      isSeriesBatch
                        ? `Cancel remaining batch (${job.batchTotalCount} shots)`
                        : isRunning
                        ? 'Interrupt and cancel running job'
                        : 'Remove job from queue'
                    }
                    aria-label={`Cancel ${titleLabel}`}
                  >
                    {isCancelling ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <X className="w-3 h-3" />
                    )}
                    <span>{isCancelling ? '...' : 'Cancel'}</span>
                  </button>
                )}
              </div>

              {/* Inline Progress Bar for Running / Indexing Jobs */}
              {(isRunning || isIndexing) && (
                <div className="pl-5 space-y-1">
                  <div className="flex items-center justify-between text-[10px] font-mono tabular-nums">
                    <span className={isIndexing ? 'text-emerald-300' : 'text-indigo-300'}>
                      {isIndexing
                        ? 'Saving to gallery...'
                        : showStepInfo
                        ? `Generating · Step ${comfyStatus.step}/${comfyStatus.maxSteps}`
                        : 'Generating...'}
                    </span>
                    <span className={isIndexing ? 'text-emerald-300' : 'text-indigo-300'}>
                      {progressPct !== null ? `${progressPct}%` : 'Working'}
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${
                        isIndexing ? 'bg-emerald-500' : 'bg-indigo-500'
                      }`}
                      style={{ width: `${progressPct ?? 12}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          );
        })}

        {/* Fallback Row when ComfyUI reports busy before ghost metadata arrives */}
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
