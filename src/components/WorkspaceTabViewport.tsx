import React, { Suspense } from 'react';
import { Loader2 } from 'lucide-react';
import { api } from '../api/client.ts';
import type { AuthUser, GenerationReadinessResponse } from '../shared/apiTypes.ts';
import type { CharacterProfile, GalleryFilterState, ImageRecord } from '../shared/types.ts';
import type { WorkspaceTab } from './TopNavHeader.tsx';
import type { GalleryViewLayout } from './GalleryFilterBar.tsx';
import { GalleryGridView } from './GalleryGridView.tsx';
import type { SystemSubTab } from './SystemAndBackupView.tsx';
import type { CivitaiScheduleFocusTarget } from './civitai/schedule/civitaiScheduleCalendarUtils.ts';
import type { QuickGenPrefill } from './FloatingQuickGenBar.tsx';
import type { useAppToasts } from '../hooks/useAppToasts.ts';
import type { useWorkspaceData } from '../hooks/useWorkspaceData.ts';
import type { useLiveStatusPolling } from '../hooks/useLiveStatusPolling.ts';
import type { useGalleryImageActions } from '../hooks/useGalleryImageActions.ts';
import type { useCivitaiUploadMonitor } from '../hooks/useCivitaiUploadMonitor.ts';
import { lazyNamed } from '../utils/lazyWithRetry.ts';

const CharacterExplorerView = lazyNamed(
  () => import('./CharacterExplorerView.tsx'),
  'CharacterExplorerView'
);
const GenerationStudioView = lazyNamed(
  () => import('./GenerationStudioView.tsx'),
  'GenerationStudioView'
);
const LoraAndModelManagerView = lazyNamed(
  () => import('./LoraAndModelManagerView.tsx'),
  'LoraAndModelManagerView'
);
const CivitaiWorkspaceView = lazyNamed(
  () => import('./CivitaiWorkspaceView.tsx'),
  'CivitaiWorkspaceView'
);
const SystemAndBackupView = lazyNamed(
  () => import('./SystemAndBackupView.tsx'),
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

interface WorkspaceTabViewportProps {
  activeTab: WorkspaceTab;
  setActiveTab: (tab: WorkspaceTab) => void;
  systemSubTab: SystemSubTab;
  onOpenSystemSubTab: (subTab: SystemSubTab) => void;
  layout: GalleryViewLayout;
  thumbScale: 'sm' | 'md' | 'lg';
  selectedCharacterId: number | null;
  setSelectedCharacterId: (id: number | null) => void;
  hasCivitaiKey: boolean;
  civitaiUploadFocusToken: number;
  civitaiScheduleFocus: CivitaiScheduleFocusTarget | null;
  activeCharacters: CharacterProfile[];
  workspace: ReturnType<typeof useWorkspaceData>;
  livePolling: ReturnType<typeof useLiveStatusPolling>;
  imageActions: ReturnType<typeof useGalleryImageActions>;
  civitaiUpload: ReturnType<typeof useCivitaiUploadMonitor>;
  toasts: ReturnType<typeof useAppToasts>;
  onRefreshAll: (options?: { skipGalleryFetch?: boolean }) => Promise<void>;
  onOpenInspectedImage: (
    cardId: number | null,
    iterationId?: number | null,
    seedRecord?: ImageRecord | null,
    seriesId?: number | null | undefined
  ) => void;
  onNavigateToGalleryFilter: (partial: Partial<GalleryFilterState>, scrollTop?: boolean) => void;
  onSetQuickGenPrefill: (prefill: QuickGenPrefill | null) => void;
  onReadinessUpdated: (readiness: GenerationReadinessResponse) => void;
  authUser: AuthUser | null;
  envAdminManaged: boolean;
  onLogout: () => Promise<void>;
}

/**
 * Renders the currently active workspace tab: eager GalleryGridView or one of the
 * five lazy-loaded secondary workspace tabs inside a Suspense boundary.
 */
export const WorkspaceTabViewport: React.FC<WorkspaceTabViewportProps> = ({
  activeTab,
  setActiveTab,
  systemSubTab,
  onOpenSystemSubTab,
  layout,
  thumbScale,
  selectedCharacterId,
  setSelectedCharacterId,
  hasCivitaiKey,
  civitaiUploadFocusToken,
  civitaiScheduleFocus,
  activeCharacters,
  workspace,
  livePolling,
  imageActions,
  civitaiUpload,
  toasts,
  onRefreshAll,
  onOpenInspectedImage,
  onNavigateToGalleryFilter,
  onSetQuickGenPrefill,
  onReadinessUpdated,
  authUser,
  envAdminManaged,
  onLogout,
}) => {
  if (activeTab === 'gallery') {
    return (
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
        onOpenInspector={(img) => onOpenInspectedImage(img.id, null, img, img.seriesId ?? null)}
        onOpenCharacterGallery={(charId) => {
          const target = workspace.characters.find((c) => c.id === charId);
          if (target?.isRetired) {
            onNavigateToGalleryFilter({ characterIds: [charId] }, true);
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
          await onRefreshAll();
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
        onCollectionsChanged={onRefreshAll}
        mountedOutputDir={workspace.healthData?.config?.comfyuiOutputDir || '/data/output'}
        onTriggerScan={imageActions.handleTriggerScan}
        onOpenSystemSettings={() => onOpenSystemSubTab('comfyui')}
        onCancelGhost={livePolling.cancelGhostJob}
      />
    );
  }

  return (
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
          civitaiApiActive={hasCivitaiKey}
          selectedCharacterId={selectedCharacterId}
          onSelectCharacterId={setSelectedCharacterId}
          onRefresh={onRefreshAll}
          onOpenImage={(img) => onOpenInspectedImage(img.id, null, img)}
          onFilterGalleryByCharacter={(charId, addonFilter) => {
            onNavigateToGalleryFilter({
              characterIds: [charId],
              checkpoint: addonFilter?.checkpoint || '',
              loras: addonFilter?.loraName ? [addonFilter.loraName] : [],
            });
          }}
          onLaunchNewImage={({ character: char, checkpointName, loras: pickedLoras }) => {
            onSetQuickGenPrefill({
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
          onRefreshAll={onRefreshAll}
          onOpenImageId={(imageId) => onOpenInspectedImage(imageId)}
          onOpenSystemSettings={() => onOpenSystemSubTab('lm_studio')}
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
          onRefresh={onRefreshAll}
          onOpenImage={(img) => onOpenInspectedImage(img.id, null, img)}
          onFilterGalleryByLora={(loraFilename) => {
            onNavigateToGalleryFilter({ loras: [loraFilename] });
          }}
          onFilterGalleryByModel={(modelFilename) => {
            onNavigateToGalleryFilter({ checkpoint: modelFilename });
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
          onRefreshAll={onRefreshAll}
          initialSubTab={systemSubTab}
          onReadinessUpdated={onReadinessUpdated}
          workflows={workspace.workflows}
          refreshVersion={workspace.refreshVersion}
          models={workspace.models}
          loras={workspace.visibleLoras}
          checkpoints={workspace.checkpoints}
          onOpenImage={(img) => onOpenInspectedImage(img.id, null, img)}
          onPushToast={toasts.pushToast}
          authUser={authUser}
          envAdminManaged={envAdminManaged}
          onLogout={onLogout}
        />
      )}
    </Suspense>
  );
};
