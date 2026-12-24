import React from 'react';
import { Camera, ExternalLink, Heart, Images, X } from 'lucide-react';
import type { TimeScaledPostCluster } from './civitaiModelChartScale.ts';

interface CivitaiModelPostMarkerPopoverProps {
  cluster: TimeScaledPostCluster;
  isPinned: boolean;
  onClose: () => void;
}

function formatPostDateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * Compact detail strip shown beneath the Performance Over Time chart when a
 * photo-post marker is hovered or clicked (pinned), linking straight to Civitai.
 */
export const CivitaiModelPostMarkerPopover: React.FC<CivitaiModelPostMarkerPopoverProps> = ({
  cluster,
  isPinned,
  onClose,
}) => {
  return (
    <div className="rounded-lg border border-amber-500/30 bg-zinc-950/90 px-3 py-2 space-y-2">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-1.5 text-amber-300 font-medium">
          <Camera className="w-3.5 h-3.5 shrink-0" />
          <span>
            {cluster.posts.length === 1
              ? 'Photo Post Published'
              : `${cluster.posts.length} Photo Posts Published`}
          </span>
          {!isPinned && (
            <span className="text-[10px] font-normal text-zinc-500">· Click pin to keep open</span>
          )}
        </div>
        {isPinned && (
          <button
            type="button"
            onClick={onClose}
            className="text-zinc-500 hover:text-zinc-200 transition-colors cursor-pointer"
            title="Close post details"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {cluster.posts.map((post) => (
          <div
            key={post.postId}
            className="flex items-center gap-2.5 rounded-md bg-zinc-900/90 border border-zinc-800/80 p-1.5 min-w-0"
          >
            {post.thumbnailUrl ? (
              <img
                src={post.thumbnailUrl}
                alt={post.title || `Post #${post.postId}`}
                className="w-9 h-9 rounded object-cover shrink-0 bg-zinc-800"
                loading="lazy"
              />
            ) : (
              <div className="w-9 h-9 rounded bg-zinc-800 flex items-center justify-center shrink-0">
                <Camera className="w-4 h-4 text-zinc-500" />
              </div>
            )}

            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-zinc-100 truncate">
                {post.title || `Civitai Post #${post.postId}`}
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-zinc-400 font-mono tabular-nums mt-0.5">
                <span>{formatPostDateTime(post.postedAt)}</span>
                <span className="inline-flex items-center gap-0.5 text-zinc-300">
                  <Images className="w-2.5 h-2.5 text-zinc-500" />
                  {post.imageCount}
                </span>
                <span className="inline-flex items-center gap-0.5 text-amber-300">
                  <Heart className="w-2.5 h-2.5" />
                  {post.reactionCount.toLocaleString()}
                </span>
              </div>
            </div>

            <a
              href={post.civitaiUrl}
              target="_blank"
              rel="noreferrer"
              className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] font-medium text-zinc-200 transition-colors"
              title="Open post on Civitai"
            >
              <span>Open</span>
              <ExternalLink className="w-2.5 h-2.5" />
            </a>
          </div>
        ))}
      </div>
    </div>
  );
};
