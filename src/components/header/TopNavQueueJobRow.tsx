import React from 'react';
import { CheckCircle2, Clock, Loader2, X } from 'lucide-react';
import type { ComfyUiLiveStatus, QueuedGhostCardItem } from '../../shared/types.ts';

interface TopNavQueueJobRowProps {
  job: QueuedGhostCardItem;
  comfyStatus: ComfyUiLiveStatus;
  queuedPosition: number | null;
  inGroup?: boolean;
  isCancelling: boolean;
  canCancel: boolean;
  onCancel: () => void;
}

/**
 * Renders an individual ComfyUI job row inside the Queue tab—either standalone
 * or nested inside a bordered multi-image batch group.
 */
export const TopNavQueueJobRow: React.FC<TopNavQueueJobRowProps> = ({
  job,
  comfyStatus,
  queuedPosition,
  inGroup = false,
  isCancelling,
  canCancel,
  onCancel,
}) => {
  const isRunning = job.state === 'generating';
  const isIndexing = job.state === 'indexing';
  const isPendingPrompt = !job.prompt && !job.comfyuiPromptId && !isRunning && !isIndexing;

  const standaloneTitle =
    job.characterName || job.workflowName || job.checkpointName || 'ComfyUI Generation';
  const shotLabel = `Shot ${job.itemIndex || job.batchCurrentNumber || 1}/${job.batchTotalCount || 1}`;
  const titleLabel = inGroup ? shotLabel : standaloneTitle;
  const showWorkflowSubtitle =
    !inGroup &&
    Boolean(job.characterName && job.workflowName && job.workflowName !== job.characterName);

  const progressPct = isRunning
    ? job.progressPercent ?? comfyStatus.progressPercent
    : isIndexing
    ? 100
    : null;
  const showStepInfo = isRunning && comfyStatus.step !== null && comfyStatus.maxSteps !== null;

  return (
    <div
      className={`${inGroup ? 'px-3 py-2' : 'px-4 py-2.5'} space-y-1.5 transition-colors ${
        isRunning ? 'bg-indigo-500/[0.07]' : 'hover:bg-zinc-900/50'
      }`}
    >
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
              className={`${inGroup ? 'font-mono text-[11px] font-medium' : 'font-semibold'} truncate ${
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

            {!isRunning && !isIndexing && queuedPosition !== null && (
              <span className="px-1.5 py-0.5 rounded bg-zinc-800/90 text-[10px] font-mono tabular-nums text-zinc-400 shrink-0">
                #{queuedPosition}
              </span>
            )}
          </div>

          {showWorkflowSubtitle && (
            <div className="text-[10px] text-zinc-500 truncate pl-5">{job.workflowName}</div>
          )}

          {job.prompt ? (
            <p className="text-[11px] text-zinc-400 truncate pl-5" title={job.prompt}>
              {job.prompt}
            </p>
          ) : isPendingPrompt ? (
            <p className="text-[11px] text-zinc-500 italic truncate pl-5">Preparing prompt...</p>
          ) : null}
        </div>

        {/* Individual Per-Job Cancel Button */}
        {!isIndexing && canCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={isCancelling}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-400 hover:text-rose-200 bg-zinc-900/90 hover:bg-rose-500/15 border border-zinc-800 hover:border-rose-500/35 shrink-0 cursor-pointer transition-colors disabled:opacity-50"
            title={
              isRunning
                ? inGroup
                  ? `Interrupt and cancel ${shotLabel}`
                  : 'Interrupt and cancel running job'
                : inGroup
                ? `Cancel ${shotLabel} only`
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
};
