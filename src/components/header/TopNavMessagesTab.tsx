import React from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ExternalLink,
  Heart,
  Info,
  MessageSquare,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { CivitaiActivityAlertSummary } from '../../shared/apiTypes.ts';
import type { AppToastMessage } from '../../shared/types.ts';
import { useCivitaiRedDomain } from '../civitai/civitaiDomainPref.ts';

export function renderToastIcon(type: AppToastMessage['type']): React.ReactNode {
  switch (type) {
    case 'success':
      return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
    case 'warning':
      return <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />;
    case 'error':
      return <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />;
    default:
      return <Info className="w-3.5 h-3.5 text-indigo-400 shrink-0" />;
  }
}

interface TopNavMessagesTabProps {
  messages: AppToastMessage[];
  onClearMessages: () => void;
  civitaiAlert?: CivitaiActivityAlertSummary | null;
  onOpenCivitaiAlert?: () => void;
  onMarkCivitaiAccountPostSeen?: (postId: number) => void;
  onDismissCivitaiAlert?: () => void;
  onCloseDropdown: () => void;
}

/**
 * Messages tab panel inside the top-right activity dropdown.
 * Shows any unseen Civitai activity alert banner followed by the last 10 toast messages.
 */
export const TopNavMessagesTab: React.FC<TopNavMessagesTabProps> = ({
  messages,
  onClearMessages,
  civitaiAlert,
  onOpenCivitaiAlert,
  onMarkCivitaiAccountPostSeen,
  onDismissCivitaiAlert,
  onCloseDropdown,
}) => {
  const { resolveUrl: resolveCivitaiUrl } = useCivitaiRedDomain();
  const hasCivitaiAlert = Boolean(civitaiAlert && civitaiAlert.imageCount > 0);

  return (
    <div>
      {/* Civitai Unseen Activity Banner */}
      {hasCivitaiAlert && civitaiAlert && (
        <div className="px-4 py-2.5 bg-amber-950/35 border-b border-amber-500/25 space-y-2">
          <div className="flex items-center justify-between gap-2">
            {civitaiAlert.imageCount === 1 && civitaiAlert.singlePostUrl ? (
              <a
                href={resolveCivitaiUrl(civitaiAlert.singlePostUrl)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  onCloseDropdown();
                  if (civitaiAlert.singleAccountPostId) {
                    onMarkCivitaiAccountPostSeen?.(civitaiAlert.singleAccountPostId);
                  }
                }}
                className="flex-1 min-w-0 text-left group cursor-pointer"
              >
                <div className="flex items-center gap-1.5 text-amber-200 font-semibold group-hover:text-amber-100">
                  <Heart className="w-3.5 h-3.5 text-amber-400 fill-amber-400/25 shrink-0" />
                  <span className="truncate">1 Civitai post has new activity</span>
                </div>
                <div className="mt-1 flex items-center gap-3 text-[11px] text-amber-300/90 font-mono tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <Heart className="w-3 h-3" />
                    {civitaiAlert.reactionCount}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <MessageSquare className="w-3 h-3" />
                    {civitaiAlert.commentCount}
                  </span>
                  <span className="inline-flex items-center gap-1 font-sans text-amber-200/80 underline decoration-amber-500/40 group-hover:text-amber-100">
                    Open on Civitai
                    <ExternalLink className="w-3 h-3" />
                  </span>
                </div>
              </a>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (civitaiAlert.localImageCount > 0) {
                    onCloseDropdown();
                    onOpenCivitaiAlert?.();
                  }
                }}
                className={`flex-1 min-w-0 text-left group ${
                  civitaiAlert.localImageCount > 0 ? 'cursor-pointer' : 'cursor-default'
                }`}
              >
                <div className="flex items-center gap-1.5 text-amber-200 font-semibold group-hover:text-amber-100">
                  <Heart className="w-3.5 h-3.5 text-amber-400 fill-amber-400/25 shrink-0" />
                  <span className="truncate">
                    {civitaiAlert.imageCount === 1
                      ? '1 post has new Civitai activity'
                      : `${civitaiAlert.imageCount} posts have new Civitai activity`}
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-3 text-[11px] text-amber-300/90 font-mono tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <Heart className="w-3 h-3" />
                    {civitaiAlert.reactionCount}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <MessageSquare className="w-3 h-3" />
                    {civitaiAlert.commentCount}
                  </span>
                  {civitaiAlert.localImageCount > 0 && (
                    <span className="font-sans text-amber-200/80 underline decoration-amber-500/40 group-hover:text-amber-100">
                      {civitaiAlert.imageCount === 1 ? 'Open post' : 'Filter gallery'}
                    </span>
                  )}
                </div>
              </button>
            )}
            {onDismissCivitaiAlert && (
              <button
                type="button"
                onClick={onDismissCivitaiAlert}
                className="px-2 py-1 rounded-lg text-[11px] font-medium bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 shrink-0 cursor-pointer transition-colors"
                title="Mark all current Civitai reactions and comments as seen"
              >
                Mark seen
              </button>
            )}
          </div>

          {/* Direct links for unseen account-wide Civitai posts when multiple posts are active */}
          {civitaiAlert.accountPosts.length > 0 && civitaiAlert.imageCount > 1 && (
            <div className="pt-1.5 border-t border-amber-500/20 space-y-1 max-h-36 overflow-y-auto">
              {civitaiAlert.accountPosts.slice(0, 5).map((post) => (
                <a
                  key={post.civitaiPostId}
                  href={resolveCivitaiUrl(post.publishedUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => {
                    onMarkCivitaiAccountPostSeen?.(post.civitaiPostId);
                  }}
                  className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 text-[11px] text-amber-100 transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {post.thumbnailUrl && (
                      <img
                        src={post.thumbnailUrl}
                        alt=""
                        className="w-5 h-5 rounded object-cover shrink-0 bg-zinc-900"
                      />
                    )}
                    <span className="truncate font-mono text-amber-200">
                      Post #{post.civitaiPostId}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 font-mono text-[10px] text-amber-300">
                    {post.newReactionCount > 0 && <span>+{post.newReactionCount} ♥</span>}
                    {post.newCommentCount > 0 && <span>+{post.newCommentCount} 💬</span>}
                    <ExternalLink className="w-3 h-3 text-amber-200/80" />
                  </div>
                </a>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Last 10 Messages Header */}
      <div className="px-4 py-2 border-b border-zinc-800/60 flex items-center justify-between text-[11px] text-zinc-400">
        <div className="flex items-center gap-1.5">
          <Bell className="w-3 h-3" />
          <span>Recent Messages (Last {Math.min(10, messages.length)})</span>
        </div>
        {messages.length > 0 && (
          <button
            type="button"
            onClick={onClearMessages}
            className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-200 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            <span>Clear</span>
          </button>
        )}
      </div>

      {/* Last 10 Messages List */}
      {messages.length === 0 ? (
        <div className="p-6 text-center text-zinc-500">
          No recent messages yet. Actions and generation events will appear here.
        </div>
      ) : (
        <div className="max-h-72 overflow-y-auto divide-y divide-zinc-800/50">
          {messages.slice(0, 10).map((msg) => (
            <div
              key={msg.id}
              className="px-4 py-2.5 flex items-start justify-between gap-3 hover:bg-zinc-900/50"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="mt-0.5">{renderToastIcon(msg.type)}</div>
                <span className="text-zinc-200 leading-relaxed break-words">{msg.text}</span>
              </div>
              <span className="text-[10px] font-mono tabular-nums text-zinc-500 shrink-0 mt-0.5">
                {msg.createdAt}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
