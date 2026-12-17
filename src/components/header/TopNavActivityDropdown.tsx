import React, { useState } from 'react';
import { Bell, KeyRound, ListOrdered, LogOut, User } from 'lucide-react';
import type { AuthUser, CivitaiActivityAlertSummary } from '../../shared/apiTypes.ts';
import type { CivitaiModelUploadJob } from '../../shared/civitaiUploadTypes.ts';
import type { AppToastMessage, ComfyUiLiveStatus, QueuedGhostCardItem } from '../../shared/types.ts';
import type { getCivitaiUploadProgressSummary } from '../../hooks/useCivitaiUploadMonitor.ts';
import { TopNavMessagesTab } from './TopNavMessagesTab.tsx';
import { type CancelJobPayload, TopNavQueueTab } from './TopNavQueueTab.tsx';

type DropdownPanelTab = 'queue' | 'messages';

interface TopNavActivityDropdownProps {
  comfyStatus: ComfyUiLiveStatus;
  queueItems: QueuedGhostCardItem[];
  onCancelJob?: (ghost: CancelJobPayload) => Promise<void> | void;
  onCancelAllJobs?: () => Promise<void> | void;
  messages: AppToastMessage[];
  onClearMessages: () => void;
  lmStudioStatus?: {
    online: boolean;
    selectedModel?: string;
    baseUrl?: string;
  };
  civitaiAlert?: CivitaiActivityAlertSummary | null;
  onOpenCivitaiAlert?: () => void;
  onMarkCivitaiAccountPostSeen?: (postId: number) => void;
  onDismissCivitaiAlert?: () => void;
  activeCivitaiUpload?: CivitaiModelUploadJob | null;
  uploadProgress?: ReturnType<typeof getCivitaiUploadProgressSummary> | null;
  onOpenCivitaiUpload?: () => void;
  authUser?: AuthUser | null;
  onLogout?: () => void;
  onOpenAccountSettings?: () => void;
  onClose: () => void;
}

/**
 * Top-right status dropdown containing the compact Account & Service Health strip
 * above a two-tab panel switching between active Queue jobs and Messages/Alerts.
 */
export const TopNavActivityDropdown: React.FC<TopNavActivityDropdownProps> = ({
  comfyStatus,
  queueItems,
  onCancelJob,
  onCancelAllJobs,
  messages,
  onClearMessages,
  lmStudioStatus,
  civitaiAlert,
  onOpenCivitaiAlert,
  onMarkCivitaiAccountPostSeen,
  onDismissCivitaiAlert,
  activeCivitaiUpload = null,
  uploadProgress = null,
  onOpenCivitaiUpload,
  authUser = null,
  onLogout,
  onOpenAccountSettings,
  onClose,
}) => {
  const isComfyBusy = comfyStatus.runningCount > 0 || comfyStatus.queuedCount > 0;
  const totalComfyJobs = comfyStatus.runningCount + comfyStatus.queuedCount;
  const isCivitaiUploading = Boolean(uploadProgress?.isActive && activeCivitaiUpload);
  const hasCivitaiAlert = Boolean(civitaiAlert && civitaiAlert.imageCount > 0);

  const nonIndexingJobCount = queueItems.filter((g) => g.state !== 'indexing').length;
  const queueBadgeCount =
    Math.max(totalComfyJobs, nonIndexingJobCount) + (isCivitaiUploading ? 1 : 0);
  const hasActiveQueueWork = queueBadgeCount > 0 || queueItems.length > 0;

  // Auto-open on Queue when jobs/uploads are active, otherwise Messages; manual tab clicks persist while open
  const [panelTab, setPanelTab] = useState<DropdownPanelTab>(() =>
    hasActiveQueueWork ? 'queue' : 'messages'
  );

  return (
    <div className="absolute right-0 mt-2 w-[calc(100vw-1.75rem)] sm:w-96 max-w-sm bg-zinc-950/98 backdrop-blur-2xl border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden z-50 text-xs">
      {/* Signed-in Account Bar (shown only when AUTH_ENABLED=true) */}
      {authUser && (
        <div className="px-4 py-2.5 bg-zinc-900/95 border-b border-zinc-800/80 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-6 h-6 rounded-lg bg-indigo-500/15 border border-indigo-500/35 flex items-center justify-center shrink-0">
              <User className="w-3.5 h-3.5 text-indigo-300" />
            </div>
            <span className="font-semibold text-zinc-100 truncate">{authUser.username}</span>
            <span className="px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/80 text-[10px] font-mono uppercase text-zinc-300 shrink-0">
              {authUser.role}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {onOpenAccountSettings && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAccountSettings();
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-[11px] text-zinc-300 hover:text-zinc-100 cursor-pointer transition-colors"
                title="Manage password and active sessions"
              >
                <KeyRound className="w-3 h-3" />
                <span>Account</span>
              </button>
            )}
            {onLogout && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onLogout();
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-rose-500/10 border border-rose-500/30 hover:bg-rose-500/20 text-[11px] text-rose-200 cursor-pointer transition-colors"
                title="Sign out of Couchy"
              >
                <LogOut className="w-3 h-3" />
                <span>Sign Out</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Slim Service Health Strip (ComfyUI + Local LLM) */}
      <div className="px-4 py-2.5 bg-zinc-900/70 border-b border-zinc-800/80 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                isComfyBusy
                  ? 'bg-indigo-400 animate-pulse'
                  : comfyStatus.online
                  ? 'bg-emerald-400'
                  : 'bg-zinc-500'
              }`}
            />
            <span className="font-semibold text-zinc-100 truncate">
              {isComfyBusy
                ? 'ComfyUI Generating'
                : comfyStatus.online
                ? 'ComfyUI Idle'
                : 'ComfyUI Offline'}
            </span>
          </div>
          <span className="font-mono tabular-nums text-[11px] text-zinc-400 shrink-0">
            {comfyStatus.runningCount} running · {comfyStatus.queuedCount} queued
          </span>
        </div>

        {lmStudioStatus && (
          <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-zinc-800/60 text-[11px]">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  lmStudioStatus.online ? 'bg-emerald-400' : 'bg-zinc-500'
                }`}
              />
              <span className="font-semibold text-zinc-200">
                Local LLM {lmStudioStatus.online ? 'Online' : 'Offline'}
              </span>
            </div>
            <span className="font-mono text-zinc-400 truncate max-w-[155px]">
              {lmStudioStatus.online ? lmStudioStatus.selectedModel || 'Connected' : 'Disconnected'}
            </span>
          </div>
        )}
      </div>

      {/* 2-Tab Navigation Bar: Queue | Messages */}
      <div
        className="grid grid-cols-2 border-b border-zinc-800/80 bg-zinc-900/40"
        role="tablist"
        aria-label="Activity sections"
      >
        <button
          type="button"
          role="tab"
          aria-selected={panelTab === 'queue'}
          onClick={() => setPanelTab('queue')}
          className={`flex items-center justify-center gap-1.5 px-3 py-2 text-[11px] font-semibold border-b-2 transition-colors cursor-pointer ${
            panelTab === 'queue'
              ? 'border-indigo-500 text-zinc-100 bg-zinc-900/60'
              : 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/30'
          }`}
        >
          <ListOrdered className="w-3.5 h-3.5" />
          <span>Queue</span>
          {queueBadgeCount > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums ${
                panelTab === 'queue'
                  ? 'bg-indigo-500/25 text-indigo-200'
                  : 'bg-zinc-800 text-zinc-300'
              }`}
            >
              {queueBadgeCount}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={panelTab === 'messages'}
          onClick={() => setPanelTab('messages')}
          className={`flex items-center justify-center gap-1.5 px-3 py-2 text-[11px] font-semibold border-b-2 transition-colors cursor-pointer ${
            panelTab === 'messages'
              ? 'border-indigo-500 text-zinc-100 bg-zinc-900/60'
              : 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/30'
          }`}
        >
          <Bell className="w-3.5 h-3.5" />
          <span>Messages</span>
          {hasCivitaiAlert && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"
              title="Unseen Civitai activity"
            />
          )}
          {messages.length > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums ${
                panelTab === 'messages'
                  ? 'bg-zinc-800 text-zinc-200'
                  : 'bg-zinc-800/80 text-zinc-400'
              }`}
            >
              {Math.min(10, messages.length)}
            </span>
          )}
        </button>
      </div>

      {/* Active Tab Body */}
      {panelTab === 'queue' ? (
        <TopNavQueueTab
          comfyStatus={comfyStatus}
          queueItems={queueItems}
          onCancelJob={onCancelJob}
          onCancelAllJobs={onCancelAllJobs}
          activeCivitaiUpload={activeCivitaiUpload}
          uploadProgress={uploadProgress}
          onOpenCivitaiUpload={onOpenCivitaiUpload}
          onCloseDropdown={onClose}
        />
      ) : (
        <TopNavMessagesTab
          messages={messages}
          onClearMessages={onClearMessages}
          civitaiAlert={civitaiAlert}
          onOpenCivitaiAlert={onOpenCivitaiAlert}
          onMarkCivitaiAccountPostSeen={onMarkCivitaiAccountPostSeen}
          onDismissCivitaiAlert={onDismissCivitaiAlert}
          onCloseDropdown={onClose}
        />
      )}
    </div>
  );
};
