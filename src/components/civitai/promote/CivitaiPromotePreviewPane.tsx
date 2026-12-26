import React from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileWarning,
  Loader2,
  XCircle,
} from 'lucide-react';
import type {
  CivitaiPromoteBatchJob,
  CivitaiPromoteCandidateImage,
  CivitaiPromotePlannedSlot,
} from '../../../shared/civitaiPromoteTypes.ts';

interface CivitaiPromotePreviewPaneProps {
  plannedSlots: CivitaiPromotePlannedSlot[];
  candidateById: Map<number, CivitaiPromoteCandidateImage>;
  selectedImageCount: number;
  imagesPerPost: number;
  activeJob: CivitaiPromoteBatchJob | null;
  onCancelJob: () => void;
  onResetAfterJob: () => void;
  isCancelling: boolean;
}

function formatSlotTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatShortDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * Right-hand pane of the Promote Model modal: displays the deterministic Live Drip Preview
 * before launch, then switches into a live per-post Background Queue checklist during and after a run.
 */
export const CivitaiPromotePreviewPane: React.FC<CivitaiPromotePreviewPaneProps> = ({
  plannedSlots,
  candidateById,
  selectedImageCount,
  imagesPerPost,
  activeJob,
  onCancelJob,
  onResetAfterJob,
  isCancelling,
}) => {
  if (activeJob) {
    const doneCount =
      activeJob.scheduledCount +
      activeJob.draftFallbackCount +
      activeJob.failedCount +
      activeJob.cancelledCount;
    const pct =
      activeJob.totalPosts > 0 ? Math.round((doneCount / activeJob.totalPosts) * 100) : 0;
    const isRunning = activeJob.status === 'running';

    return (
      <div className="flex flex-col h-full min-h-0 space-y-3">
        <div className="rounded-lg bg-zinc-950 border border-zinc-800 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
              {isRunning ? (
                <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin" />
              ) : activeJob.status === 'completed' ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
              )}
              <span>
                {isRunning
                  ? 'Scheduling Drip Batch…'
                  : activeJob.status === 'completed'
                    ? 'Batch Scheduled on Civitai'
                    : activeJob.status === 'cancelled'
                      ? 'Batch Cancelled'
                      : 'Batch Finished with Notes'}
              </span>
            </div>
            <span className="text-[11px] font-mono tabular-nums text-zinc-400">
              {doneCount}/{activeJob.totalPosts}
            </span>
          </div>

          <div className="h-1.5 rounded-sm bg-zinc-900 border border-zinc-800 overflow-hidden">
            <div
              className="h-full bg-indigo-500 transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums text-zinc-400">
            <span className="text-emerald-400">{activeJob.scheduledCount} scheduled</span>
            {activeJob.draftFallbackCount > 0 && (
              <>
                <span className="text-zinc-600">·</span>
                <span className="text-amber-400">
                  {activeJob.draftFallbackCount} saved as Draft
                </span>
              </>
            )}
            {activeJob.failedCount > 0 && (
              <>
                <span className="text-zinc-600">·</span>
                <span className="text-rose-400">{activeJob.failedCount} failed</span>
              </>
            )}
            {activeJob.cancelledCount > 0 && (
              <>
                <span className="text-zinc-600">·</span>
                <span className="text-zinc-500">{activeJob.cancelledCount} cancelled</span>
              </>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            {isRunning ? (
              <p className="text-[11px] text-zinc-500">
                Safe to close this modal — uploads continue on the server.
              </p>
            ) : (
              <p className="text-[11px] text-zinc-500">
                Scheduled posts are now live in Couchy&apos;s Schedule tab and Civitai&apos;s planner.
              </p>
            )}
            {isRunning ? (
              <button
                type="button"
                disabled={isCancelling}
                onClick={onCancelJob}
                className="shrink-0 px-2.5 py-1 rounded-md border border-rose-500/40 bg-rose-950/30 hover:bg-rose-950/60 text-rose-200 text-[11px] font-medium cursor-pointer disabled:opacity-50"
              >
                {isCancelling ? 'Stopping…' : 'Cancel Remaining'}
              </button>
            ) : (
              <button
                type="button"
                onClick={onResetAfterJob}
                className="shrink-0 px-2.5 py-1 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 text-[11px] font-medium cursor-pointer"
              >
                Plan Another
              </button>
            )}
          </div>
        </div>

        {/* Per-post live progress list */}
        <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5">
          {activeJob.posts.map((post) => (
            <div
              key={post.slotIndex}
              className="rounded-lg bg-zinc-950/80 border border-zinc-800 p-2.5 space-y-1.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {post.coverThumbnailUrl && (
                    <img
                      src={post.coverThumbnailUrl}
                      alt=""
                      className="w-8 h-8 rounded object-cover border border-zinc-800 shrink-0"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-zinc-100 truncate">{post.title}</div>
                    <div className="text-[10px] font-mono tabular-nums text-zinc-400">
                      {formatSlotTime(post.scheduledAt)} · {post.imageIds.length}{' '}
                      {post.imageIds.length === 1 ? 'img' : 'imgs'}
                    </div>
                  </div>
                </div>

                <div className="shrink-0 flex items-center gap-1 text-[11px] font-medium">
                  {post.status === 'pending' && (
                    <span className="inline-flex items-center gap-1 text-zinc-500">
                      <Clock className="w-3 h-3" />
                      Queued
                    </span>
                  )}
                  {(post.status === 'uploading' || post.status === 'scanning') && (
                    <span className="inline-flex items-center gap-1 text-indigo-300">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      {post.status === 'scanning' ? 'Scanning…' : 'Uploading…'}
                    </span>
                  )}
                  {post.status === 'scheduled' && (
                    <span className="inline-flex items-center gap-1 text-emerald-400">
                      <CheckCircle2 className="w-3 h-3" />
                      Scheduled
                    </span>
                  )}
                  {post.status === 'draft_fallback' && (
                    <span className="inline-flex items-center gap-1 text-amber-400">
                      <FileWarning className="w-3 h-3" />
                      Draft
                    </span>
                  )}
                  {post.status === 'failed' && (
                    <span className="inline-flex items-center gap-1 text-rose-400">
                      <XCircle className="w-3 h-3" />
                      Failed
                    </span>
                  )}
                  {post.status === 'cancelled' && (
                    <span className="text-zinc-500">Cancelled</span>
                  )}
                </div>
              </div>

              {post.warning && (
                <div className="text-[11px] text-amber-300/90 leading-snug">{post.warning}</div>
              )}
              {post.error && (
                <div className="text-[11px] text-rose-300/90 leading-snug">{post.error}</div>
              )}

              {(post.draftUrl || post.publishedUrl) && (
                <div className="flex items-center gap-3 text-[11px] pt-0.5">
                  {post.status === 'draft_fallback' && post.draftUrl && (
                    <a
                      href={post.draftUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-amber-300 hover:text-amber-200 underline underline-offset-2"
                    >
                      <span>Open Draft on Civitai</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {post.status === 'scheduled' && post.publishedUrl && (
                    <a
                      href={post.publishedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200"
                    >
                      <span>View Post #{post.postId}</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Pre-launch Live Drip Preview mode
  const spanLabel =
    plannedSlots.length > 0
      ? `${formatShortDay(plannedSlots[0].scheduledAt)} → ${formatShortDay(
          plannedSlots[plannedSlots.length - 1].scheduledAt
        )}`
      : null;
  const collisionCount = plannedSlots.filter((s) => s.hasDateCollision).length;

  return (
    <div className="flex flex-col h-full min-h-0 space-y-2.5">
      <div className="rounded-lg bg-zinc-950 border border-zinc-800 p-3 space-y-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
            <CalendarClock className="w-3.5 h-3.5 text-indigo-400" />
            <span>Live Drip Preview</span>
          </div>
          <span className="text-[11px] font-mono tabular-nums text-zinc-300">
            {selectedImageCount} imgs → {plannedSlots.length}{' '}
            {plannedSlots.length === 1 ? 'post' : 'posts'}
          </span>
        </div>
        <div className="text-[11px] font-mono tabular-nums text-zinc-400">
          {imagesPerPost}/post
          {spanLabel ? ` · ${spanLabel}` : ''}
          {collisionCount > 0 && (
            <span className="text-amber-400"> · {collisionCount} date overlap</span>
          )}
        </div>
      </div>

      {plannedSlots.length === 0 ? (
        <div className="flex-1 rounded-lg bg-zinc-950/60 border border-zinc-800/80 p-6 flex items-center justify-center text-center text-xs text-zinc-500">
          Select at least 1 eligible image on the left to preview your scheduled Civitai drip posts.
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5">
          {plannedSlots.map((slot) => (
            <div
              key={slot.slotIndex}
              className="rounded-lg bg-zinc-950/80 border border-zinc-800 p-2.5 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                <span className="text-zinc-200 font-medium">
                  Post {slot.slotIndex + 1} · {formatSlotTime(slot.scheduledAt)}
                </span>
                <span className="text-zinc-500">
                  {slot.imageIds.length} {slot.imageIds.length === 1 ? 'img' : 'imgs'}
                </span>
              </div>

              <div className="text-xs text-zinc-300 truncate">{slot.title}</div>

              <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                {slot.imageIds.slice(0, 6).map((id) => {
                  const cand = candidateById.get(id);
                  return (
                    <img
                      key={id}
                      src={cand?.thumbnailUrl || `/api/images/${id}/thumbnail`}
                      alt={cand?.filename || `Image ${id}`}
                      className="w-9 h-9 rounded object-cover border border-zinc-800 shrink-0"
                    />
                  );
                })}
                {slot.imageIds.length > 6 && (
                  <span className="text-[10px] font-mono tabular-nums text-zinc-500 px-1">
                    +{slot.imageIds.length - 6}
                  </span>
                )}
              </div>

              {slot.hasDateCollision && (
                <div className="flex items-center gap-1 text-[11px] text-amber-400">
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  <span>Another Civitai post is already scheduled on this date.</span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
