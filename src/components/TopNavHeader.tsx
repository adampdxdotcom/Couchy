import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Heart,
  Images,
  Info,
  KeyRound,
  Layers,
  Loader2,
  LogOut,
  Menu,
  MessageSquare,
  Settings,
  Share2,
  Trash2,
  Upload,
  User,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import type { AuthUser, CivitaiActivityAlertSummary } from '../shared/apiTypes.ts';
import type { CivitaiModelUploadJob } from '../shared/civitaiUploadTypes.ts';
import type { AppToastMessage, ComfyUiLiveStatus } from '../shared/types.ts';
import { getCivitaiUploadProgressSummary } from '../hooks/useCivitaiUploadMonitor.ts';
import { useCivitaiRedDomain } from './civitai/civitaiDomainPref.ts';

export type WorkspaceTab =
  | 'gallery'
  | 'characters'
  | 'generation'
  | 'loras'
  | 'civitai'
  | 'system';

interface TopNavHeaderProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  comfyStatus: ComfyUiLiveStatus;
  activeToast: AppToastMessage | null;
  messages: AppToastMessage[];
  onClearMessages: () => void;
  isMobileMenuOpen?: boolean;
  onMobileMenuOpenChange?: (open: boolean) => void;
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
  onOpenCivitaiUpload?: () => void;
  hasCivitaiKey?: boolean;
  authUser?: AuthUser | null;
  onLogout?: () => void;
  onOpenAccountSettings?: () => void;
}

/**
 * 3-Zone Top Navigation Header:
 * Zone 1: Mobile Hamburger Toggle + Brand Wordmark
 * Zone 2: Workspace Navigation Links (Desktop)
 * Zone 3: Unified ComfyUI Live Progress & Toast Message Dropdown Area
 */
export const TopNavHeader: React.FC<TopNavHeaderProps> = ({
  activeTab,
  onSelectTab,
  comfyStatus,
  activeToast,
  messages,
  onClearMessages,
  isMobileMenuOpen,
  onMobileMenuOpenChange,
  lmStudioStatus,
  civitaiAlert,
  onOpenCivitaiAlert,
  onMarkCivitaiAccountPostSeen,
  onDismissCivitaiAlert,
  activeCivitaiUpload = null,
  onOpenCivitaiUpload,
  hasCivitaiKey = false,
  authUser = null,
  onLogout,
  onOpenAccountSettings,
}) => {
  const { resolveUrl: resolveCivitaiUrl } = useCivitaiRedDomain();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [internalMobileMenuOpen, setInternalMobileMenuOpen] = useState(false);
  const mobileMenuOpen = isMobileMenuOpen !== undefined ? isMobileMenuOpen : internalMobileMenuOpen;

  const setMobileMenuOpenState = (valueOrUpdater: boolean | ((prev: boolean) => boolean)) => {
    const next = typeof valueOrUpdater === 'function' ? valueOrUpdater(mobileMenuOpen) : valueOrUpdater;
    if (isMobileMenuOpen === undefined) {
      setInternalMobileMenuOpen(next);
    }
    onMobileMenuOpenChange?.(next);
  };

  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const mobileMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (dropdownRef.current && !dropdownRef.current.contains(target)) {
        setDropdownOpen(false);
      }
      if (
        mobileMenuRef.current &&
        !mobileMenuRef.current.contains(target) &&
        !(target as HTMLElement).closest?.('[data-mobile-menu-trigger]')
      ) {
        setMobileMenuOpenState(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDropdownOpen(false);
        setMobileMenuOpenState(false);
      }
    };

    const handleResize = () => {
      if (window.innerWidth >= 768) {
        setMobileMenuOpenState(false);
      }
    };

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [mobileMenuOpen, isMobileMenuOpen]);

  const navItems: {
    id: WorkspaceTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'gallery', label: 'Gallery', icon: Images },
    { id: 'characters', label: 'Characters', icon: Users },
    { id: 'loras', label: 'LoRAs & Models', icon: Layers },
    ...(hasCivitaiKey ? [{ id: 'civitai' as WorkspaceTab, label: 'Civitai', icon: Share2 }] : []),
    { id: 'system', label: 'System', icon: Settings },
  ];

  const isComfyBusy = comfyStatus.runningCount > 0 || comfyStatus.queuedCount > 0;
  const totalJobs = comfyStatus.runningCount + comfyStatus.queuedCount;
  const uploadProgress = activeCivitaiUpload
    ? getCivitaiUploadProgressSummary(activeCivitaiUpload)
    : null;
  const isCivitaiUploading = Boolean(uploadProgress?.isActive);
  const hasCivitaiAlert = Boolean(civitaiAlert && civitaiAlert.imageCount > 0);
  const civitaiPillText = civitaiAlert
    ? civitaiAlert.imageCount === 1
      ? `Civitai: ${[
          civitaiAlert.reactionCount > 0
            ? `${civitaiAlert.reactionCount} ${civitaiAlert.reactionCount === 1 ? 'like' : 'likes'}`
            : '',
          civitaiAlert.commentCount > 0
            ? `${civitaiAlert.commentCount} ${civitaiAlert.commentCount === 1 ? 'comment' : 'comments'}`
            : '',
        ]
          .filter(Boolean)
          .join(' · ') || 'New activity'}`
      : `Civitai: ${civitaiAlert.imageCount} posts updated`
    : '';

  const renderToastIcon = (type: AppToastMessage['type']) => {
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
  };

  const getToastPillStyle = (type: AppToastMessage['type']) => {
    switch (type) {
      case 'success':
        return 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200';
      case 'warning':
        return 'bg-amber-950/60 border-amber-500/50 text-amber-200';
      case 'error':
        return 'bg-rose-950/60 border-rose-500/50 text-rose-200';
      default:
        return 'bg-indigo-950/60 border-indigo-500/50 text-indigo-200';
    }
  };

  return (
    <header className="relative z-30 flex items-center justify-between gap-3 sm:gap-6 px-3.5 sm:px-6 py-2 sm:py-2.5 bg-zinc-950 border-b border-zinc-800/80">
      {/* Zone 1: Mobile Hamburger Toggle & Brand Wordmark */}
      <div className="flex items-center gap-2 sm:gap-3 shrink-0">
        <button
          type="button"
          data-mobile-menu-trigger="true"
          onClick={() => {
            setMobileMenuOpenState((prev) => !prev);
            if (dropdownOpen) setDropdownOpen(false);
          }}
          className="md:hidden inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-xl text-zinc-300 hover:text-zinc-100 hover:bg-zinc-900 border border-zinc-800/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer transition-colors"
          aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
          aria-expanded={mobileMenuOpen}
        >
          {mobileMenuOpen ? (
            <X className="w-5 h-5 text-zinc-200" />
          ) : (
            <Menu className="w-5 h-5 text-zinc-200" />
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectTab('gallery');
            setMobileMenuOpenState(false);
          }}
          className="inline-flex items-center gap-2 text-lg font-display font-bold tracking-tight text-zinc-100 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded cursor-pointer py-1"
        >
          <img
            src="/android-chrome-192x192-dark.png"
            alt=""
            aria-hidden="true"
            className="w-6 h-6 rounded-md object-contain shrink-0"
          />
          <span>Couchy</span>
        </button>
      </div>

      {/* Zone 2: Navigation Links (Desktop only, hidden on mobile) */}
      <nav className="hidden md:flex items-center gap-6 overflow-x-auto min-w-0">
        {navItems.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`text-sm font-medium transition-colors whitespace-nowrap shrink-0 py-1 border-b-2 cursor-pointer ${
                isActive
                  ? 'text-zinc-100 border-indigo-500'
                  : 'text-zinc-400 border-transparent hover:text-zinc-200 hover:border-zinc-700'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: Unified Status & Toast Message Dropdown Area */}
      <div ref={dropdownRef} className="relative shrink-0">
        <button
          type="button"
          onClick={() => {
            setDropdownOpen((prev) => !prev);
            if (mobileMenuOpen) setMobileMenuOpenState(false);
          }}
          className={`relative overflow-hidden inline-flex items-center justify-between gap-2 px-2.5 sm:px-3.5 py-1.5 rounded-xl border text-xs font-medium transition-colors w-[170px] sm:w-[250px] lg:w-[270px] shrink-0 cursor-pointer ${
            activeToast
              ? getToastPillStyle(activeToast.type)
              : isComfyBusy || isCivitaiUploading
              ? 'bg-zinc-900 border-indigo-500/50 text-indigo-100'
              : hasCivitaiAlert
              ? 'bg-amber-950/60 hover:bg-amber-950/80 border-amber-500/50 text-amber-200'
              : 'bg-zinc-900/90 hover:bg-zinc-900 border-zinc-800 text-zinc-300'
          }`}
          title={
            activeToast?.text ||
            (isCivitaiUploading && uploadProgress ? uploadProgress.pillText : undefined) ||
            (hasCivitaiAlert ? civitaiPillText : undefined) ||
            messages[0]?.text ||
            'Click to view recent messages and background activity'
          }
        >
          {/* Progress Bar Fill when ComfyUI or Civitai Upload is actively running */}
          {!activeToast && isComfyBusy && comfyStatus.progressPercent !== null && (
            <div
              className="absolute inset-y-0 left-0 bg-indigo-500/20 transition-all duration-300 pointer-events-none"
              style={{ width: `${comfyStatus.progressPercent}%` }}
            />
          )}
          {!activeToast && !isComfyBusy && isCivitaiUploading && uploadProgress && (
            <div
              className="absolute inset-y-0 left-0 bg-indigo-500/20 transition-all duration-300 pointer-events-none"
              style={{ width: `${Math.max(6, uploadProgress.percent)}%` }}
            />
          )}

          {/* Left Content: 3s Toast Override -> ComfyUI Progress -> Civitai Upload -> Civitai Alert -> Idle */}
          <div className="relative z-10 flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
            {activeToast ? (
              <>
                {renderToastIcon(activeToast.type)}
                <span className="truncate">{activeToast.text}</span>
              </>
            ) : isComfyBusy ? (
              <>
                <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin shrink-0" />
                <span className="font-mono tabular-nums truncate">
                  ComfyUI{' '}
                  {comfyStatus.progressPercent !== null
                    ? `${comfyStatus.progressPercent}%`
                    : 'Running'}
                </span>
                <span className="hidden sm:inline text-indigo-300/90 font-mono tabular-nums shrink-0">
                  · {totalJobs} {totalJobs === 1 ? 'job' : 'queued'}
                </span>
              </>
            ) : isCivitaiUploading && uploadProgress ? (
              <>
                <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin shrink-0" />
                <span className="truncate text-indigo-100">{uploadProgress.pillText}</span>
              </>
            ) : hasCivitaiAlert ? (
              <>
                <Heart className="w-3.5 h-3.5 text-amber-400 fill-amber-400/25 shrink-0" />
                <span className="truncate">{civitaiPillText}</span>
              </>
            ) : (
              <>
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    comfyStatus.online ? 'bg-emerald-400' : 'bg-zinc-500'
                  }`}
                />
                {messages.length > 0 ? (
                  <span className="truncate text-zinc-300">{messages[0].text}</span>
                ) : authUser ? (
                  <span className="inline-flex items-center gap-1.5 min-w-0 text-zinc-200">
                    <User className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
                    <span className="truncate">{authUser.username}</span>
                  </span>
                ) : (
                  <span className="truncate text-zinc-300">
                    {comfyStatus.online ? 'ComfyUI Ready' : 'ComfyUI Offline'}
                  </span>
                )}
              </>
            )}
          </div>

          {/* Right Badge & Chevron */}
          <div className="relative z-10 flex items-center gap-1.5 shrink-0 pl-1">
            {isComfyBusy && isCivitaiUploading && uploadProgress && (
              <span
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-indigo-500/20 border border-indigo-500/40 text-[10px] font-mono tabular-nums text-indigo-200"
                title={uploadProgress.pillText}
              >
                <Upload className="w-2.5 h-2.5 text-indigo-300" />
                {uploadProgress.percent}%
              </span>
            )}
            {hasCivitaiAlert && civitaiAlert && (
              <span
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-500/20 border border-amber-500/35 text-[10px] font-mono tabular-nums text-amber-200"
                title="Shared Civitai posts with unseen activity"
              >
                <Heart className="w-2.5 h-2.5 text-amber-300 fill-amber-300/30" />
                {civitaiAlert.imageCount}
              </span>
            )}
            {messages.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-md bg-zinc-800/90 text-[10px] font-mono tabular-nums text-zinc-300">
                {messages.length}
              </span>
            )}
            <ChevronDown
              className={`w-3.5 h-3.5 text-zinc-400 transition-transform ${
                dropdownOpen ? 'rotate-180' : ''
              }`}
            />
          </div>
        </button>

        {/* Dropdown Panel: Live ComfyUI Summary + Last 10 Messages */}
        {dropdownOpen && (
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
                        setDropdownOpen(false);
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
                        setDropdownOpen(false);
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

            {/* Live ComfyUI Queue Status Header */}
            <div className="px-4 py-3 bg-zinc-900/70 border-b border-zinc-800/80 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      isComfyBusy
                        ? 'bg-indigo-400 animate-pulse'
                        : comfyStatus.online
                        ? 'bg-emerald-400'
                        : 'bg-zinc-500'
                    }`}
                  />
                  <span className="font-semibold text-zinc-100">
                    {isComfyBusy
                      ? 'ComfyUI Generating'
                      : comfyStatus.online
                      ? 'ComfyUI Idle'
                      : 'ComfyUI Offline'}
                  </span>
                </div>
                <span className="font-mono tabular-nums text-zinc-400">
                  {comfyStatus.runningCount} running · {comfyStatus.queuedCount} queued
                </span>
              </div>

              {isComfyBusy && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-indigo-300">
                    <span>
                      Current Job Progress
                      {comfyStatus.step !== null && comfyStatus.maxSteps !== null
                        ? ` (Step ${comfyStatus.step}/${comfyStatus.maxSteps})`
                        : ''}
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

              {lmStudioStatus && (
                <div className="flex items-center justify-between pt-1.5 border-t border-zinc-800/60 text-[11px]">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        lmStudioStatus.online ? 'bg-emerald-400' : 'bg-zinc-500'
                      }`}
                    />
                    <span className="font-semibold text-zinc-200">
                      Local LLM {lmStudioStatus.online ? 'Online' : 'Offline'}
                    </span>
                  </div>
                  <span className="font-mono text-zinc-400 truncate max-w-[150px]">
                    {lmStudioStatus.online
                      ? lmStudioStatus.selectedModel || 'Connected'
                      : 'Disconnected'}
                  </span>
                </div>
              )}

              {/* Live Civitai Background Upload Progress */}
              {isCivitaiUploading && activeCivitaiUpload && uploadProgress && (
                <button
                  type="button"
                  onClick={() => {
                    setDropdownOpen(false);
                    onOpenCivitaiUpload?.();
                  }}
                  className="w-full text-left pt-2 border-t border-zinc-800/60 space-y-1.5 group cursor-pointer"
                  title="Open Civitai Model Uploader"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-2 h-2 rounded-full bg-indigo-400 animate-pulse shrink-0" />
                      <span className="font-semibold text-indigo-100 group-hover:text-white truncate">
                        Civitai Upload · {activeCivitaiUpload.localModelName}
                      </span>
                    </div>
                    <span className="font-mono tabular-nums text-indigo-300 shrink-0">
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
            </div>

            {/* Persistent Civitai Unseen Activity Banner */}
            {hasCivitaiAlert && civitaiAlert && (
              <div className="px-4 py-2.5 bg-amber-950/35 border-b border-amber-500/25 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  {civitaiAlert.imageCount === 1 && civitaiAlert.singlePostUrl ? (
                    <a
                      href={resolveCivitaiUrl(civitaiAlert.singlePostUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        setDropdownOpen(false);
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
                          setDropdownOpen(false);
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
                      onClick={() => {
                        onDismissCivitaiAlert();
                      }}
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
                      <span className="text-zinc-200 leading-relaxed break-words">
                        {msg.text}
                      </span>
                    </div>
                    <span className="text-[10px] font-mono tabular-nums text-zinc-500 shrink-0 mt-0.5">
                      {msg.createdAt}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Mobile Navigation Slide-Down Drawer */}
      {mobileMenuOpen && (
        <>
          {/* Scrim backdrop */}
          <div
            className="fixed inset-0 top-[49px] sm:top-[53px] bg-black/85 backdrop-blur-sm z-30 md:hidden"
            onClick={() => setMobileMenuOpenState(false)}
            aria-hidden="true"
          />

          {/* Slide-Down Menu Panel */}
          <div
            ref={mobileMenuRef}
            className="md:hidden absolute top-full left-0 right-0 bg-zinc-950 border-b border-zinc-800 shadow-2xl z-50 px-3 py-3 space-y-1 animate-in fade-in slide-in-from-top-2 duration-150"
          >
            <div className="px-3 py-1 text-[10px] font-mono uppercase tracking-wider text-zinc-500">
              Workspace Navigation
            </div>
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onSelectTab(item.id);
                    setMobileMenuOpenState(false);
                  }}
                  className={`w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-sm font-medium transition-colors text-left cursor-pointer min-h-[48px] ${
                    isActive
                      ? 'bg-indigo-600/15 text-indigo-200 border border-indigo-500/40'
                      : 'text-zinc-300 hover:text-zinc-100 hover:bg-zinc-900/80 border border-transparent'
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      isActive ? 'text-indigo-400' : 'text-zinc-400'
                    }`}
                  />
                  <span className="flex-1 font-medium">{item.label}</span>
                  {isActive && (
                    <span className="px-2 py-0.5 rounded text-[10px] font-mono uppercase bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                      Active
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}
    </header>
  );
};
