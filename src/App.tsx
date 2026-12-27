/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { api } from './api/client.ts';
import type {
  AuthStatusResponse,
  AuthUser,
  GenerationReadinessResponse,
} from './shared/apiTypes.ts';
import type { GalleryFilterState } from './shared/types.ts';
import { TopNavHeader, type WorkspaceTab } from './components/TopNavHeader.tsx';
import { GalleryFilterBar, type GalleryViewLayout } from './components/GalleryFilterBar.tsx';
import { GalleryBulkActionsBar } from './components/gallery/GalleryBulkActionsBar.tsx';
import type { SystemSubTab } from './components/SystemAndBackupView.tsx';
import type { CivitaiScheduleFocusTarget } from './components/civitai/schedule/civitaiScheduleCalendarUtils.ts';
import { FloatingQuickGenBar, type QuickGenPrefill } from './components/FloatingQuickGenBar.tsx';
import { AuthGateScreen } from './components/auth/AuthGateScreen.tsx';
import { ReadinessBanner } from './components/ReadinessBanner.tsx';
import { WorkspaceTabViewport } from './components/WorkspaceTabViewport.tsx';
import { useAppToasts } from './hooks/useAppToasts.ts';
import { INITIAL_FILTERS, useWorkspaceData } from './hooks/useWorkspaceData.ts';
import { useLiveStatusPolling } from './hooks/useLiveStatusPolling.ts';
import { useGalleryImageActions } from './hooks/useGalleryImageActions.ts';
import { useCivitaiNotifications } from './hooks/useCivitaiNotifications.ts';
import { useCivitaiUploadMonitor } from './hooks/useCivitaiUploadMonitor.ts';
import { useInspectedImage } from './hooks/useInspectedImage.ts';
import { lazyNamed, scheduleIdlePrefetch } from './utils/lazyWithRetry.ts';
import { getErrorMessage } from './shared/errorUtils.ts';

const loadImageInspectorDrawer = () => import('./components/ImageInspectorDrawer.tsx');
const ImageInspectorDrawer = lazyNamed(loadImageInspectorDrawer, 'ImageInspectorDrawer');

const InspectorLoadingFallback: React.FC = () => (
  <div className="fixed inset-0 z-40 bg-black/75 backdrop-blur-sm flex items-center justify-center">
    <Loader2 className="w-5 h-5 text-indigo-400 animate-spin" />
  </div>
);

interface AuthenticatedAppProps {
  authUser: AuthUser | null;
  envAdminManaged: boolean;
  onLogout: () => Promise<void>;
}

function AuthenticatedApp({ authUser, envAdminManaged, onLogout }: AuthenticatedAppProps) {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('gallery');
  const [systemSubTab, setSystemSubTab] = useState<SystemSubTab>('tagger');
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [layout, setLayout] = useState<GalleryViewLayout>('standard');
  const [thumbScale, setThumbScale] = useState<'sm' | 'md' | 'lg'>('md');
  const [selectedCharacterId, setSelectedCharacterId] = useState<number | null>(null);
  const [quickGenPrefill, setQuickGenPrefill] = useState<QuickGenPrefill | null>(null);
  const [readinessOverride, setReadinessOverride] = useState<GenerationReadinessResponse | null>(
    null
  );
  const [civitaiUploadFocusToken, setCivitaiUploadFocusToken] = useState(0);
  const [civitaiScheduleFocus, setCivitaiScheduleFocus] =
    useState<CivitaiScheduleFocusTarget | null>(null);

  // Warm the inspector chunk once the initial gallery settles so first click feels instant
  useEffect(() => scheduleIdlePrefetch(loadImageInspectorDrawer, 1500), []);

  const handleClearQuickGenPrefill = useCallback(() => {
    setQuickGenPrefill(null);
  }, []);

  const openSystemSubTab = useCallback((subTab: SystemSubTab) => {
    setSystemSubTab(subTab);
    setActiveTab('system');
  }, []);

  const toasts = useAppToasts();
  const workspace = useWorkspaceData(activeTab);
  const activeCharacters = useMemo(
    () => workspace.characters.filter((c) => !c.isRetired),
    [workspace.characters]
  );

  const navigateToGalleryFilter = useCallback(
    (partial: Partial<GalleryFilterState>, scrollTop = false) => {
      workspace.setGalleryPage(1);
      workspace.setFilters({ ...INITIAL_FILTERS, ...partial });
      setActiveTab('gallery');
      if (scrollTop) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [workspace.setGalleryPage, workspace.setFilters]
  );

  const inspector = useInspectedImage({
    images: workspace.images,
    infiniteScroll: workspace.infiniteScroll,
    currentGalleryPage: workspace.currentGalleryPage,
    hasMoreGalleryImages: workspace.hasMoreGalleryImages,
    loadAdjacentPageForInspector: workspace.loadAdjacentPageForInspector,
  });

  const livePolling = useLiveStatusPolling({
    visibleImages: workspace.images,
    characters: workspace.characters,
    pushToast: toasts.pushToast,
    onRefreshWorkspace: workspace.refreshWorkspaceData,
    setQuickGenPrefill,
  });

  // Combined refresh updates live ComfyUI queue status alongside workspace entities
  const refreshAll = useCallback(
    async (options?: { skipGalleryFetch?: boolean }) => {
      livePolling.refreshComfyStatus();
      await workspace.refreshWorkspaceData(options);
    },
    [livePolling.refreshComfyStatus, workspace.refreshWorkspaceData]
  );

  const civitaiNotifications = useCivitaiNotifications({
    refreshVersion: workspace.refreshVersion,
    notificationsEnabled: workspace.healthData?.config?.civitaiActivityNotificationsEnabled !== false,
    pushToast: toasts.pushToast,
    onRefreshAll: refreshAll,
    onOpenImage: inspector.openImageById,
    onFilterGalleryUnseen: () => {
      navigateToGalleryFilter({ civitaiShareMode: 'unseen_activity' });
    },
    onClearGalleryUnseenFilter: () => {
      if (workspace.filters.civitaiShareMode !== 'unseen_activity') return false;
      workspace.setGalleryPage(1);
      workspace.setFilters({ ...INITIAL_FILTERS });
      return true;
    },
  });

  const imageActions = useGalleryImageActions({
    activeTab,
    setActiveTab,
    inspectedImageId: inspector.inspectedImageId,
    setInspectedImageId: inspector.setInspectedImageId,
    images: workspace.images,
    setImages: workspace.setImages,
    characters: workspace.characters,
    models: workspace.models,
    filters: workspace.filters,
    lmStudioOnline: livePolling.lmStudioStatus.online,
    pushToast: toasts.pushToast,
    onRefreshAll: refreshAll,
    beginRejectMutation: workspace.beginRejectMutation,
    settleRejectMutation: workspace.settleRejectMutation,
    setQuickGenPrefill,
  });

  const hasCivitaiKey = Boolean(workspace.healthData?.config?.hasCivitaiKey);
  const isCivitaiSplitScroll = activeTab === 'civitai' && hasCivitaiKey;
  const showQuickGenBar =
    workspace.healthData?.config?.quickGenBoxEnabled !== false && activeTab !== 'generation';

  const civitaiUpload = useCivitaiUploadMonitor({
    enabled: hasCivitaiKey,
    pushToast: toasts.pushToast,
    onUploadCompleted: () => {
      void workspace.refreshWorkspaceData({ skipGalleryFetch: true });
    },
  });

  // Fall back to Gallery if Civitai API key becomes unavailable while viewing the Civitai tab
  useEffect(() => {
    if (workspace.healthData && !hasCivitaiKey && activeTab === 'civitai') {
      setActiveTab('gallery');
    }
  }, [workspace.healthData, hasCivitaiKey, activeTab]);

  const activeGalleryCollection = useMemo(
    () =>
      workspace.filters.collectionId != null
        ? workspace.collections.find((c) => c.id === workspace.filters.collectionId) ?? null
        : null,
    [workspace.filters.collectionId, workspace.collections]
  );

  return (
    <div
      className={`min-h-screen w-full max-w-full overflow-x-clip bg-zinc-950 text-zinc-100 flex flex-col ${
        isCivitaiSplitScroll ? 'lg:h-dvh lg:overflow-hidden' : ''
      }`}
    >
      {/* Unified Sticky Chrome: Top Navigation across all tabs + Gallery Search/Filters flush below on Gallery */}
      <div className="sticky top-0 z-40 w-full shrink-0 bg-zinc-950/95 backdrop-blur-md">
        <TopNavHeader
          activeTab={activeTab}
          onSelectTab={(tab) => {
            if (tab === 'characters') {
              setSelectedCharacterId(null);
            }
            setActiveTab(tab);
            setIsMobileMenuOpen(false);
          }}
          comfyStatus={livePolling.comfyStatus}
          queueItems={livePolling.activeQueueItems}
          onCancelJob={livePolling.cancelGhostJob}
          onCancelAllJobs={livePolling.cancelAllGhostJobs}
          activeToast={toasts.activeToast}
          messages={toasts.messages}
          onClearMessages={toasts.clearMessages}
          isMobileMenuOpen={isMobileMenuOpen}
          onMobileMenuOpenChange={setIsMobileMenuOpen}
          lmStudioStatus={livePolling.lmStudioStatus}
          civitaiAlert={civitaiNotifications.civitaiAlert}
          onOpenCivitaiAlert={civitaiNotifications.handleOpenCivitaiAlert}
          onMarkCivitaiAccountPostSeen={civitaiNotifications.handleMarkCivitaiAccountPostSeen}
          onDismissCivitaiAlert={civitaiNotifications.handleDismissCivitaiAlert}
          activeCivitaiUpload={civitaiUpload.activeUploadJob}
          onOpenCivitaiUpload={() => {
            setCivitaiUploadFocusToken((n) => n + 1);
            setActiveTab('civitai');
          }}
          hasCivitaiKey={hasCivitaiKey}
          authUser={authUser}
          onLogout={() => {
            void onLogout();
          }}
          onOpenAccountSettings={() => openSystemSubTab('account')}
        />

        {activeTab === 'gallery' && (
          <GalleryFilterBar
            filters={workspace.filters}
            onChange={(nextFilters) => {
              workspace.setGalleryPage(1);
              workspace.setFilters(nextFilters);
            }}
            onReset={() => {
              workspace.setGalleryPage(1);
              workspace.setFilters(INITIAL_FILTERS);
            }}
            layout={layout}
            onLayoutChange={setLayout}
            thumbScale={thumbScale}
            onThumbScaleChange={setThumbScale}
            totalMatching={workspace.totalImages}
            page={workspace.currentGalleryPage}
            totalPages={workspace.totalGalleryPages}
            onPageChange={workspace.handleGalleryPageChange}
            infiniteScroll={workspace.infiniteScroll}
            onInfiniteScrollChange={workspace.handleInfiniteScrollChange}
            characters={workspace.characters}
            loras={workspace.visibleLoras}
            checkpoints={workspace.checkpoints}
            collections={workspace.collections}
            onCollectionsChanged={refreshAll}
            tags={workspace.tags}
            savedSearches={workspace.savedSearches}
            onSaveSearch={async (name) => {
              await api.saveSearchPreset(name, workspace.filters.query, workspace.filters);
              await workspace.loadMetadataAndEntities();
              toasts.pushToast(`Saved search preset "${name}"`, 'success');
            }}
            onDeleteSavedSearch={async (id) => {
              await api.deleteSearchPreset(id);
              await workspace.loadMetadataAndEntities();
              toasts.pushToast('Deleted saved search preset', 'info');
            }}
            onExportFilteredZip={() => {
              toasts.pushToast('Preparing filtered ZIP archive...', 'info');
              api.exportImagesZip({
                filters: workspace.filters,
                archiveName: 'couchy-filtered-export',
              });
            }}
            isHiddenOnMobile={isMobileMenuOpen}
          />
        )}

        {/* Sticky Bulk-Actions Bar flush beneath Gallery Search/Filters when images are selected */}
        {activeTab === 'gallery' && imageActions.selectedIds.size > 0 && (
          <div
            className={`px-4 sm:px-6 py-2 bg-zinc-950/95 backdrop-blur-md border-b border-zinc-800/80 ${
              isMobileMenuOpen ? 'hidden md:block' : 'block'
            }`}
          >
            <GalleryBulkActionsBar
              selectedCount={imageActions.selectedIds.size}
              characters={activeCharacters}
              collections={workspace.collections}
              activeCollection={activeGalleryCollection}
              onCollectionsChanged={refreshAll}
              onBulkAction={async (payload) => {
                const count = imageActions.selectedIds.size;
                await api.bulkUpdateImages({
                  imageIds: Array.from(imageActions.selectedIds),
                  ...payload,
                });
                await refreshAll();
                toasts.pushToast(`Updated ${count} selected image(s)`, 'success');
              }}
              onExportSelectedZip={() => {
                toasts.pushToast(
                  `Exporting ${imageActions.selectedIds.size} selected image(s) as ZIP...`,
                  'info'
                );
                api.exportImagesZip({
                  imageIds: Array.from(imageActions.selectedIds),
                  archiveName: 'couchy-selected-export',
                });
              }}
              onClearSelection={imageActions.handleClearSelection}
            />
          </div>
        )}
      </div>

      {/* Main Content Area */}
      <main
        className={`flex-1 w-full max-w-full min-w-0 overflow-x-clip ${
          isCivitaiSplitScroll
            ? `lg:min-h-0 lg:flex lg:flex-col lg:overflow-hidden ${showQuickGenBar ? 'pb-36 md:pb-28 lg:pb-0' : ''}`
            : showQuickGenBar
            ? 'pb-36 md:pb-28'
            : ''
        }`}
      >
        <ReadinessBanner
          readinessOverride={readinessOverride}
          hidden={activeTab === 'system'}
          onOpenSetup={() => openSystemSubTab('comfyui')}
        />

        <WorkspaceTabViewport
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          systemSubTab={systemSubTab}
          onOpenSystemSubTab={openSystemSubTab}
          layout={layout}
          thumbScale={thumbScale}
          selectedCharacterId={selectedCharacterId}
          setSelectedCharacterId={setSelectedCharacterId}
          hasCivitaiKey={hasCivitaiKey}
          civitaiUploadFocusToken={civitaiUploadFocusToken}
          civitaiScheduleFocus={civitaiScheduleFocus}
          activeCharacters={activeCharacters}
          workspace={workspace}
          livePolling={livePolling}
          imageActions={imageActions}
          civitaiUpload={civitaiUpload}
          toasts={toasts}
          onRefreshAll={refreshAll}
          onOpenInspectedImage={inspector.openInspectedImage}
          onNavigateToGalleryFilter={navigateToGalleryFilter}
          onSetQuickGenPrefill={setQuickGenPrefill}
          onReadinessUpdated={setReadinessOverride}
          authUser={authUser}
          envAdminManaged={envAdminManaged}
          onLogout={onLogout}
        />
      </main>

      {/* Full-Resolution Lightbox & Inspector Drawer */}
      {inspector.inspectedImage && (
        <Suspense fallback={<InspectorLoadingFallback />}>
          <ImageInspectorDrawer
            image={inspector.inspectedImage}
            initialIterationId={inspector.inspectedIterationId}
            galleryCards={workspace.images}
            galleryFilter={{
              sortBy: workspace.filters.sortBy,
              rejectedMode: workspace.filters.rejectedMode,
              archivedMode: workspace.filters.archivedMode,
            }}
            loras={workspace.visibleLoras}
            models={workspace.models}
            presets={workspace.presets}
            pillTypeSettings={workspace.pillTypeSettings}
            ghostItems={livePolling.activeGhostItems}
            onCancelGhost={livePolling.cancelGhostJob}
            onClose={() => inspector.openInspectedImage(null)}
            onSelectGalleryCard={(cardId, iterationId, seriesId) =>
              inspector.openInspectedImage(cardId, iterationId ?? null, null, seriesId)
            }
            onPrev={inspector.onPrev}
            onNext={inspector.onNext}
            onUpdated={refreshAll}
            onPushToast={toasts.pushToast}
            onRateImage={imageActions.handleQuickRate}
            onToggleFavoriteImage={imageActions.handleQuickFavorite}
            onRejectImage={imageActions.handleQuickReject}
            onAdvanceAfterReject={(rejectedCardId) => {
              inspector.setInspectedIterationId(null);
              imageActions.handleAdvanceAfterReject(rejectedCardId);
            }}
            onNavigateToImage={inspector.openImageById}
            onOpenConversation={imageActions.handleOpenConversationForImage}
            onReusePrompt={imageActions.handleReusePrompt}
            characters={activeCharacters}
            collections={workspace.collections}
            onFilterByLora={(loraName) => {
              navigateToGalleryFilter({ loras: [loraName] });
            }}
            onFilterByCharacter={(charId) => {
              navigateToGalleryFilter({ characterIds: [charId] });
            }}
            onFilterByCollection={(collectionId) => {
              navigateToGalleryFilter({ collectionId });
            }}
            visualTaggerEnabled={Boolean(workspace.healthData?.visualTagger?.enabled)}
            civitaiActivityNotificationsEnabled={
              workspace.healthData?.config?.civitaiActivityNotificationsEnabled !== false
            }
            onOpenCivitaiSchedule={
              hasCivitaiKey
                ? (target) => {
                    inspector.openInspectedImage(null);
                    setCivitaiScheduleFocus((prev) => ({
                      postId: target.postId ?? null,
                      scheduledAt: target.scheduledAt ?? null,
                      token: (prev?.token ?? 0) + 1,
                    }));
                    setActiveTab('civitai');
                  }
                : undefined
            }
            onFilterByVisualKeyword={(keyword) => {
              navigateToGalleryFilter({
                query: keyword.includes(' ') ? `"${keyword}"` : keyword,
              });
            }}
          />
        </Suspense>
      )}

      {/* Floating Quick Generation Bar (Visible across all tabs and over Image Inspector) */}
      {showQuickGenBar && (
        <FloatingQuickGenBar
          characters={activeCharacters}
          loras={workspace.visibleLoras}
          models={workspace.models}
          presets={workspace.presets}
          tags={workspace.tags}
          workflows={workspace.workflows}
          prefillPayload={quickGenPrefill}
          onClearPrefill={handleClearQuickGenPrefill}
          onRefreshAll={refreshAll}
          onPushToast={toasts.pushToast}
          lmStudioOnline={livePolling.lmStudioStatus.online}
          pillTypeSettings={workspace.pillTypeSettings}
          isInspectorOpen={Boolean(inspector.inspectedImage)}
          lastIndexedAt={livePolling.comfyStatus.lastIndexedAt}
        />
      )}
    </div>
  );
}

/**
 * Top-level entry point that checks opt-in auth status before mounting the workspace,
 * preventing unauthorized polling or data loading while signed out.
 */
export default function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authLoadError, setAuthLoadError] = useState<string | null>(null);

  const loadAuthStatus = useCallback(async () => {
    try {
      setAuthLoadError(null);
      const status = await api.getAuthStatus();
      setAuthStatus(status);
    } catch (err: unknown) {
      setAuthLoadError(getErrorMessage(err, 'Unable to reach Couchy server.'));
    }
  }, []);

  useEffect(() => {
    void loadAuthStatus();
  }, [loadAuthStatus]);

  useEffect(() => {
    const handleAuthRequired = () => {
      setAuthStatus((prev) =>
        prev
          ? { ...prev, authEnabled: true, user: null }
          : { authEnabled: true, needsSetup: false, envAdminManaged: false, user: null }
      );
      void loadAuthStatus();
    };
    window.addEventListener('couchy:auth-required', handleAuthRequired);
    return () => {
      window.removeEventListener('couchy:auth-required', handleAuthRequired);
    };
  }, [loadAuthStatus]);

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Clear local session state even if network request fails
    }
    setAuthStatus((prev) => (prev ? { ...prev, user: null } : prev));
  }, []);

  if (!authStatus) {
    return (
      <div className="min-h-screen w-full bg-zinc-950 text-zinc-200 flex items-center justify-center p-6">
        {authLoadError ? (
          <div className="max-w-sm w-full bg-zinc-900 border border-zinc-800 rounded-2xl p-5 text-center space-y-3">
            <AlertTriangle className="w-6 h-6 text-amber-400 mx-auto" />
            <p className="text-sm text-zinc-200">{authLoadError}</p>
            <button
              type="button"
              onClick={() => void loadAuthStatus()}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : (
          <Loader2 className="w-5 h-5 text-indigo-400 animate-spin" />
        )}
      </div>
    );
  }

  if (authStatus.authEnabled && !authStatus.user) {
    return (
      <AuthGateScreen
        needsSetup={authStatus.needsSetup}
        onAuthenticated={(user) =>
          setAuthStatus((prev) =>
            prev
              ? { ...prev, needsSetup: false, user }
              : { authEnabled: true, needsSetup: false, envAdminManaged: false, user }
          )
        }
      />
    );
  }

  return (
    <AuthenticatedApp
      authUser={authStatus.user}
      envAdminManaged={authStatus.envAdminManaged}
      onLogout={handleLogout}
    />
  );
}
