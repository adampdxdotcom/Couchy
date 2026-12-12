/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import { api } from './api/client.ts';
import type {
  AuthStatusResponse,
  AuthUser,
  GenerationReadinessResponse,
} from './shared/apiTypes.ts';
import type { ImageRecord } from './shared/types.ts';
import { TopNavHeader, type WorkspaceTab } from './components/TopNavHeader.tsx';
import { GalleryFilterBar, type GalleryViewLayout } from './components/GalleryFilterBar.tsx';
import { GalleryGridView } from './components/GalleryGridView.tsx';
import type { SystemSubTab } from './components/SystemAndBackupView.tsx';
import type { CivitaiScheduleFocusTarget } from './components/civitai/civitaiScheduleCalendarUtils.ts';
import { FloatingQuickGenBar, type QuickGenPrefill } from './components/FloatingQuickGenBar.tsx';
import { AuthGateScreen } from './components/auth/AuthGateScreen.tsx';
import { useAppToasts } from './hooks/useAppToasts.ts';
import { INITIAL_FILTERS, useWorkspaceData } from './hooks/useWorkspaceData.ts';
import { useLiveStatusPolling } from './hooks/useLiveStatusPolling.ts';
import { useGalleryImageActions } from './hooks/useGalleryImageActions.ts';
import { useCivitaiNotifications } from './hooks/useCivitaiNotifications.ts';
import { useCivitaiUploadMonitor } from './hooks/useCivitaiUploadMonitor.ts';
import { lazyNamed, scheduleIdlePrefetch } from './utils/lazyWithRetry.ts';

const loadImageInspectorDrawer = () => import('./components/ImageInspectorDrawer.tsx');
const ImageInspectorDrawer = lazyNamed(loadImageInspectorDrawer, 'ImageInspectorDrawer');
const CharacterExplorerView = lazyNamed(
  () => import('./components/CharacterExplorerView.tsx'),
  'CharacterExplorerView'
);
const GenerationStudioView = lazyNamed(
  () => import('./components/GenerationStudioView.tsx'),
  'GenerationStudioView'
);
const LoraAndModelManagerView = lazyNamed(
  () => import('./components/LoraAndModelManagerView.tsx'),
  'LoraAndModelManagerView'
);
const CivitaiWorkspaceView = lazyNamed(
  () => import('./components/CivitaiWorkspaceView.tsx'),
  'CivitaiWorkspaceView'
);
const SystemAndBackupView = lazyNamed(
  () => import('./components/SystemAndBackupView.tsx'),
  'SystemAndBackupView'
);

const WorkspaceTabLoadingFallback: React.FC = () => (
  <div className="flex-1 min-h-[280px] flex items-center justify-center p-10 text-zinc-400">
    <div className="inline-flex items-center gap-2.5 text-xs">
      <Loader2 className="w-4 h-4 text-indigo-400 animate-spin" />
      <span>Loading workspace…</span>
    </div>
  </div>
);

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
  const [inspectedImageId, setInspectedImageId] = useState<number | null>(null);
  const [inspectedSeriesId, setInspectedSeriesId] = useState<number | null>(null);
  const [inspectedIterationId, setInspectedIterationId] = useState<number | null>(null);
  const [inspectedFallbackImage, setInspectedFallbackImage] = useState<ImageRecord | null>(null);
  const [selectedCharacterId, setSelectedCharacterId] = useState<number | null>(null);
  const [quickGenPrefill, setQuickGenPrefill] = useState<QuickGenPrefill | null>(null);
  const [readiness, setReadiness] = useState<GenerationReadinessResponse | null>(null);
  const [readinessDismissed, setReadinessDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('couchy_readiness_banner_dismissed') === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    let active = true;
    // Defer non-critical readiness probe briefly so initial gallery & settings get HTTP/1.1 connection priority
    const timer = window.setTimeout(() => {
      api
        .getGenerationReadiness()
        .then((res) => {
          if (active) setReadiness(res);
        })
        .catch(() => {
          // ignore startup check failure
        });
    }, 450);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);

  // Warm the inspector chunk once the initial gallery settles so first click feels instant
  useEffect(() => scheduleIdlePrefetch(loadImageInspectorDrawer, 1500), []);

  const [civitaiUploadFocusToken, setCivitaiUploadFocusToken] = useState(0);
  const [civitaiScheduleFocus, setCivitaiScheduleFocus] =
    useState<CivitaiScheduleFocusTarget | null>(null);
  const handleClearQuickGenPrefill = useCallback(() => {
    setQuickGenPrefill(null);
  }, []);

  const openInspectedImage = useCallback(
    (
      cardId: number | null,
      iterationId: number | null = null,
      seedRecord: ImageRecord | null = null,
      seriesId: number | null | undefined = undefined
    ) => {
      const resolvedSeriesId =
        cardId === null
          ? null
          : seriesId !== undefined
          ? seriesId
          : seedRecord?.seriesId ?? null;
      setInspectedImageId(cardId);
      setInspectedSeriesId(resolvedSeriesId);
      setInspectedIterationId(cardId === null ? null : iterationId);
      if (cardId === null) {
        setInspectedFallbackImage(null);
      } else if (seedRecord && seedRecord.id === cardId) {
        setInspectedFallbackImage(seedRecord);
      }
    },
    []
  );

  const toasts = useAppToasts();
  const workspace = useWorkspaceData(activeTab);
  const activeCharacters = useMemo(
    () => workspace.characters.filter((c) => !c.isRetired),
    [workspace.characters]
  );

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
    onOpenImage: (imageId) => {
      const parentCard = workspace.images.find(
        (c) => c.id === imageId || c.seriesItems?.some((si) => si.imageId === imageId)
      );
      if (parentCard) {
        openInspectedImage(parentCard.id, parentCard.id === imageId ? null : imageId);
      } else {
        openInspectedImage(imageId, null);
      }
    },
    onFilterGalleryUnseen: () => {
      workspace.setGalleryPage(1);
      workspace.setFilters({
        ...INITIAL_FILTERS,
        civitaiShareMode: 'unseen_activity',
      });
      setActiveTab('gallery');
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
    inspectedImageId,
    setInspectedImageId,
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

  const matchesInspectedCard = (i: ImageRecord) =>
    i.id === inspectedImageId &&
    (inspectedSeriesId === null || (i.seriesId ?? null) === inspectedSeriesId);

  const inspectedFromGallery =
    inspectedImageId !== null
      ? workspace.images.find(matchesInspectedCard) ||
        workspace.images.find((i) => i.id === inspectedImageId) ||
        null
      : null;

  // Fetch full record on demand when opening an image ID that is outside the active gallery page
  useEffect(() => {
    if (inspectedImageId === null) {
      setInspectedFallbackImage(null);
      return;
    }
    if (inspectedFromGallery) return;
    if (
      inspectedFallbackImage?.id === inspectedImageId &&
      (inspectedSeriesId === null || (inspectedFallbackImage.seriesId ?? null) === inspectedSeriesId)
    ) {
      return;
    }

    let cancelled = false;
    api
      .getImageDetail(inspectedImageId, inspectedSeriesId)
      .then((res) => {
        if (!cancelled && res.image) {
          setInspectedFallbackImage(res.image);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setInspectedImageId(null);
          setInspectedSeriesId(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    inspectedImageId,
    inspectedSeriesId,
    inspectedFromGallery,
    inspectedFallbackImage?.id,
    inspectedFallbackImage?.seriesId,
  ]);

  const inspectedImage =
    inspectedFromGallery ||
    (inspectedFallbackImage && inspectedFallbackImage.id === inspectedImageId
      ? inspectedFallbackImage
      : null);

  const inspectedIdx =
    inspectedImageId !== null
      ? (() => {
          const exactIdx = workspace.images.findIndex(matchesInspectedCard);
          return exactIdx >= 0
            ? exactIdx
            : workspace.images.findIndex((i) => i.id === inspectedImageId);
        })()
      : -1;
  const hasCivitaiKey = Boolean(workspace.healthData?.config?.hasCivitaiKey);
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

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-clip bg-zinc-950 text-zinc-100 flex flex-col">
      {/* Unified Sticky Chrome: Top Navigation across all tabs + Gallery Search/Filters flush below on Gallery */}
      <div className="sticky top-0 z-40 w-full bg-zinc-950/95 backdrop-blur-md">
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
          onOpenAccountSettings={() => {
            setSystemSubTab('account');
            setActiveTab('system');
          }}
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
      </div>

      {/* Main Content Area */}
      <main className={`flex-1 w-full max-w-full min-w-0 overflow-x-clip ${showQuickGenBar ? 'pb-36 md:pb-28' : ''}`}>
        {readiness?.needsAttention && !readinessDismissed && activeTab !== 'system' && (
          <div className="max-w-7xl mx-auto px-4 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="truncate">
                  {!readiness.defaultUnetName
                    ? 'First-run Krea 2 setup: pick your default base model to enable generation.'
                    : 'Krea 2 setup needs attention: one or more required ComfyUI nodes or default weights are missing.'}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setSystemSubTab('comfyui');
                    setActiveTab('system');
                  }}
                  className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 font-medium cursor-pointer"
                >
                  Open Setup
                </button>
                <button
                  type="button"
                  aria-label="Dismiss setup notice"
                  onClick={() => {
                    setReadinessDismissed(true);
                    try {
                      localStorage.setItem('couchy_readiness_banner_dismissed', '1');
                    } catch {
                      // ignore storage error
                    }
                  }}
                  className="p-1 rounded-lg text-amber-300/80 hover:text-amber-100 hover:bg-amber-500/15 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}
        {activeTab === 'gallery' && (
          <GalleryGridView
            images={workspace.images}
            loras={workspace.visibleLoras}
            models={workspace.models}
            galleryPillColorsEnabled={workspace.healthData?.config?.galleryPillColorsEnabled === true}
            civitaiActivityNotificationsEnabled={
              workspace.healthData?.config?.civitaiActivityNotificationsEnabled !== false
            }
            pillTypeSettings={workspace.pillTypeSettings}
            ghostItems={livePolling.activeGhostItems}
            filters={workspace.filters}
            page={workspace.currentGalleryPage}
            pageSize={workspace.galleryPageSize}
            totalImages={workspace.totalImages}
            hasMore={workspace.hasMoreGalleryImages}
            isLoadingMore={workspace.isLoadingMore}
            onLoadMore={() => {
              void workspace.loadMoreGalleryImages();
            }}
            infiniteScroll={workspace.infiniteScroll}
            isLoading={workspace.isLoadingImages}
            layout={layout}
            thumbScale={thumbScale}
            selectedIds={imageActions.selectedIds}
            onToggleSelect={imageActions.handleToggleSelect}
            onSelectAll={() =>
              imageActions.setSelectedIds(new Set(workspace.images.map((i) => i.id)))
            }
            onClearSelection={imageActions.handleClearSelection}
            onOpenInspector={(img) => openInspectedImage(img.id, null, img, img.seriesId ?? null)}
            onOpenCharacterGallery={(charId) => {
              const target = workspace.characters.find((c) => c.id === charId);
              if (target?.isRetired) {
                workspace.setGalleryPage(1);
                workspace.setFilters({
                  ...INITIAL_FILTERS,
                  characterIds: [charId],
                });
                window.scrollTo({ top: 0, behavior: 'smooth' });
                return;
              }
              setSelectedCharacterId(charId);
              setActiveTab('characters');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onReusePrompt={imageActions.handleReusePrompt}
            onOpenConversation={imageActions.handleOpenConversationForImage}
            onQuickRate={imageActions.handleQuickRate}
            onQuickFavorite={imageActions.handleQuickFavorite}
            onQuickReject={imageActions.handleQuickReject}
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
            characters={activeCharacters}
            collections={workspace.collections}
            mountedOutputDir={workspace.healthData?.config?.comfyuiOutputDir || '/data/output'}
            onTriggerScan={imageActions.handleTriggerScan}
            onOpenSystemSettings={() => {
              setSystemSubTab('comfyui');
              setActiveTab('system');
            }}
            onCancelGhost={livePolling.cancelGhostJob}
          />
        )}

        {activeTab !== 'gallery' && (
          <Suspense fallback={<WorkspaceTabLoadingFallback />}>
            {activeTab === 'characters' && (
              <CharacterExplorerView
                characters={workspace.characters}
                refreshVersion={workspace.refreshVersion}
                ghostItems={livePolling.activeGhostItems}
                loras={workspace.visibleLoras}
                models={workspace.models}
                workflows={workspace.workflows}
                collections={workspace.collections}
                pillTypeSettings={workspace.pillTypeSettings}
                civitaiApiActive={Boolean(workspace.healthData?.config?.hasCivitaiKey)}
                selectedCharacterId={selectedCharacterId}
                onSelectCharacterId={setSelectedCharacterId}
                onRefresh={refreshAll}
                onOpenImage={(img) => openInspectedImage(img.id, null, img)}
                onFilterGalleryByCharacter={(charId, addonFilter) => {
                  workspace.setGalleryPage(1);
                  workspace.setFilters({
                    ...INITIAL_FILTERS,
                    characterIds: [charId],
                    checkpoint: addonFilter?.checkpoint || '',
                    loras: addonFilter?.loraName ? [addonFilter.loraName] : [],
                  });
                  setActiveTab('gallery');
                }}
                onLaunchNewImage={({ character: char, checkpointName, loras: pickedLoras }) => {
                  setQuickGenPrefill({
                    prompt: '',
                    character: char,
                    checkpointName: checkpointName || null,
                    loras: pickedLoras,
                    batchCount: 1,
                    timestamp: Date.now(),
                  });
                  const extraParts = [
                    checkpointName ? 'base model' : null,
                    pickedLoras.length > 0 ? `${pickedLoras.length} LoRA(s)` : null,
                  ].filter(Boolean);
                  toasts.pushToast(
                    extraParts.length > 0
                      ? `Prepared ${char.name} + ${extraParts.join(' + ')} in Quick Gen`
                      : `Prepared ${char.name} in Quick Gen`,
                    'success'
                  );
                }}
                onReusePrompt={imageActions.handleReusePrompt}
                onOpenConversation={imageActions.handleOpenConversationForImage}
                onQuickRate={imageActions.handleQuickRate}
                onQuickFavorite={imageActions.handleQuickFavorite}
                onQuickReject={imageActions.handleQuickReject}
                onPushToast={toasts.pushToast}
                onCancelGhost={livePolling.cancelGhostJob}
              />
            )}

            {activeTab === 'generation' && (
              <GenerationStudioView
                characters={activeCharacters}
                loras={workspace.visibleLoras}
                models={workspace.models}
                workflows={workspace.workflows}
                checkpoints={workspace.checkpoints}
                onRefreshAll={refreshAll}
                onOpenImageId={(imageId) => openInspectedImage(imageId)}
                onOpenSystemSettings={() => {
                  setSystemSubTab('lm_studio');
                  setActiveTab('system');
                }}
              />
            )}

            {activeTab === 'loras' && (
              <LoraAndModelManagerView
                loras={workspace.loras}
                models={workspace.models}
                presets={workspace.presets}
                refreshVersion={workspace.refreshVersion}
                pillTypeSettings={workspace.pillTypeSettings}
                civitaiActivityNotificationsEnabled={
                  workspace.healthData?.config?.civitaiActivityNotificationsEnabled !== false
                }
                onRefresh={refreshAll}
                onOpenImage={(img) => openInspectedImage(img.id, null, img)}
                onFilterGalleryByLora={(loraFilename) => {
                  workspace.setFilters({ ...INITIAL_FILTERS, loras: [loraFilename] });
                  setActiveTab('gallery');
                }}
                onFilterGalleryByModel={(modelFilename) => {
                  workspace.setFilters({ ...INITIAL_FILTERS, checkpoint: modelFilename });
                  setActiveTab('gallery');
                }}
                onPushToast={toasts.pushToast}
              />
            )}

            {activeTab === 'civitai' && hasCivitaiKey && (
              <CivitaiWorkspaceView
                characters={activeCharacters}
                onOpenCharacter={(charId) => {
                  setSelectedCharacterId(charId);
                  setActiveTab('characters');
                }}
                onOpenCharactersTab={() => {
                  setSelectedCharacterId(null);
                  setActiveTab('characters');
                }}
                activeUploadJob={civitaiUpload.activeUploadJob}
                onUploadStarted={civitaiUpload.trackStartedUpload}
                onUploadJobUpdated={civitaiUpload.syncUploadJob}
                onClearUploadJob={civitaiUpload.clearUploadJob}
                onPushToast={toasts.pushToast}
                focusUploadToken={civitaiUploadFocusToken}
                scheduleFocusTarget={civitaiScheduleFocus}
              />
            )}

            {activeTab === 'system' && (
              <SystemAndBackupView
                healthData={workspace.healthData}
                onRefreshAll={refreshAll}
                initialSubTab={systemSubTab}
                onReadinessUpdated={setReadiness}
                workflows={workspace.workflows}
                refreshVersion={workspace.refreshVersion}
                models={workspace.models}
                loras={workspace.visibleLoras}
                checkpoints={workspace.checkpoints}
                onOpenImage={(img) => openInspectedImage(img.id, null, img)}
                onPushToast={toasts.pushToast}
                authUser={authUser}
                envAdminManaged={envAdminManaged}
                onLogout={onLogout}
              />
            )}
          </Suspense>
        )}
      </main>

      {/* Full-Resolution Lightbox & Inspector Drawer */}
      {inspectedImage && (
        <Suspense fallback={<InspectorLoadingFallback />}>
          <ImageInspectorDrawer
          image={inspectedImage}
          initialIterationId={inspectedIterationId}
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
          onClose={() => openInspectedImage(null)}
          onSelectGalleryCard={(cardId, iterationId, seriesId) =>
            openInspectedImage(cardId, iterationId ?? null, null, seriesId)
          }
          onPrev={
            inspectedIdx > 0
              ? () => {
                  const prevCard = workspace.images[inspectedIdx - 1];
                  openInspectedImage(prevCard.id, null, prevCard, prevCard.seriesId ?? null);
                }
              : inspectedIdx === 0 && !workspace.infiniteScroll && workspace.currentGalleryPage > 1
              ? () => {
                  void workspace.loadAdjacentPageForInspector('prev').then((target) => {
                    if (target) openInspectedImage(target.id, null, target, target.seriesId ?? null);
                  });
                }
              : undefined
          }
          onNext={
            inspectedIdx >= 0 && inspectedIdx < workspace.images.length - 1
              ? () => {
                  const nextCard = workspace.images[inspectedIdx + 1];
                  openInspectedImage(nextCard.id, null, nextCard, nextCard.seriesId ?? null);
                }
              : inspectedIdx === workspace.images.length - 1 && workspace.hasMoreGalleryImages
              ? () => {
                  void workspace.loadAdjacentPageForInspector('next').then((target) => {
                    if (target) openInspectedImage(target.id, null, target, target.seriesId ?? null);
                  });
                }
              : undefined
          }
          onUpdated={refreshAll}
          onPushToast={toasts.pushToast}
          onRateImage={imageActions.handleQuickRate}
          onToggleFavoriteImage={imageActions.handleQuickFavorite}
          onRejectImage={imageActions.handleQuickReject}
          onAdvanceAfterReject={(rejectedCardId) => {
            setInspectedIterationId(null);
            imageActions.handleAdvanceAfterReject(rejectedCardId);
          }}
          onNavigateToImage={(targetId) => {
            const parentCard = workspace.images.find(
              (c) => c.id === targetId || c.seriesItems?.some((si) => si.imageId === targetId)
            );
            if (parentCard) {
              openInspectedImage(parentCard.id, parentCard.id === targetId ? null : targetId);
            } else {
              openInspectedImage(targetId, null);
            }
          }}
          onOpenConversation={imageActions.handleOpenConversationForImage}
          onReusePrompt={imageActions.handleReusePrompt}
          characters={activeCharacters}
          collections={workspace.collections}
          onFilterByLora={(loraName) => {
            workspace.setFilters({ ...INITIAL_FILTERS, loras: [loraName] });
            setActiveTab('gallery');
          }}
          onFilterByCharacter={(charId) => {
            workspace.setFilters({ ...INITIAL_FILTERS, characterIds: [charId] });
            setActiveTab('gallery');
          }}
          visualTaggerEnabled={Boolean(workspace.healthData?.visualTagger?.enabled)}
          civitaiActivityNotificationsEnabled={
            workspace.healthData?.config?.civitaiActivityNotificationsEnabled !== false
          }
          onOpenCivitaiSchedule={
            hasCivitaiKey
              ? (target) => {
                  openInspectedImage(null);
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
              workspace.setFilters({
                ...INITIAL_FILTERS,
                query: keyword.includes(' ') ? `"${keyword}"` : keyword,
              });
              setActiveTab('gallery');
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
          workflows={workspace.workflows}
          prefillPayload={quickGenPrefill}
          onClearPrefill={handleClearQuickGenPrefill}
          onRefreshAll={refreshAll}
          onPushToast={toasts.pushToast}
          lmStudioOnline={livePolling.lmStudioStatus.online}
          pillTypeSettings={workspace.pillTypeSettings}
          isInspectorOpen={Boolean(inspectedImage)}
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
    } catch (err: any) {
      setAuthLoadError(err?.message || 'Unable to reach Couchy server.');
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
