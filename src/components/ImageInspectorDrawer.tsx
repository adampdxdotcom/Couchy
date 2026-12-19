import React, { useMemo, useState } from 'react';
import { Loader2, Play, RotateCcw } from 'lucide-react';
import { api } from '../api/client.ts';
import { SeriesIterationsStrip } from './inspector/SeriesIterationsStrip.tsx';
import { SeriesMiniGalleryModal } from './inspector/SeriesMiniGalleryModal.tsx';
import { SplitCompareView } from './inspector/SplitCompareView.tsx';
import { ComparePickerModal } from './inspector/ComparePickerModal.tsx';
import { CivitaiDraftModal } from './inspector/CivitaiDraftModal.tsx';
import { CivitaiEditPostModal } from './inspector/CivitaiEditPostModal.tsx';
import { InspectorSingleViewer } from './inspector/InspectorSingleViewer.tsx';
import { InspectorCivitaiFeedbackSection } from './inspector/InspectorCivitaiFeedbackSection.tsx';
import { InspectorCharacterSection } from './inspector/InspectorCharacterSection.tsx';
import { InspectorWorkflowSection } from './inspector/InspectorWorkflowSection.tsx';
import {
  InspectorPositivePromptSection,
  InspectorPromptAndParamsSection,
} from './inspector/InspectorPromptAndParamsSection.tsx';
import { InspectorTagsAndNotesSection } from './inspector/InspectorTagsAndNotesSection.tsx';
import { InspectorHeaderBar } from './inspector/InspectorHeaderBar.tsx';
import { useInspectorState } from './inspector/useInspectorState.ts';
import { useInspectorCivitaiShare } from './inspector/useInspectorCivitaiShare.ts';
import {
  createPresetFromImage,
  resolveNextUserPresetName,
} from './inspector/inspectorPresetHelper.ts';
import type {
  CharacterProfile,
  ImageRecord,
  LoraExplorerItem,
  LoraPreset,
  ModelInventoryItem,
  PillTypeSettings,
  QueuedGhostCardItem,
} from '../shared/types.ts';
import type { InspectorVisibilityFilter } from './inspector/inspectorNavigation.ts';
import { getErrorMessage } from '../shared/errorUtils.ts';

interface ImageInspectorDrawerProps {
  image: ImageRecord;
  initialIterationId?: number | null;
  galleryCards?: ImageRecord[];
  galleryFilter?: InspectorVisibilityFilter;
  loras?: LoraExplorerItem[];
  models?: ModelInventoryItem[];
  presets?: LoraPreset[];
  pillTypeSettings?: PillTypeSettings;
  ghostItems?: QueuedGhostCardItem[];
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  onSelectGalleryCard?: (
    cardId: number,
    iterationId?: number | null,
    seriesId?: number | null
  ) => void;
  onUpdated: () => void | Promise<void>;
  onPushToast?: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  onRateImage?: (imageId: number, rating: number) => Promise<void> | void;
  onToggleFavoriteImage?: (
    imageId: number,
    nextFavorite: boolean,
    seriesId?: number | null
  ) => Promise<void> | void;
  onRejectImage?: (imageId: number, nextRejected: boolean) => Promise<void> | void;
  onAdvanceAfterReject?: (rejectedCardId: number) => void;
  onNavigateToImage?: (imageId: number) => void;
  onOpenConversation?: (image: ImageRecord) => void;
  onReusePrompt?: (image: ImageRecord, options?: { stackFromSource?: boolean }) => void;
  characters: CharacterProfile[];
  collections: { id: number; name: string }[];
  onFilterByLora: (loraFilename: string) => void;
  onFilterByCharacter: (characterId: number) => void;
  onFilterByCollection?: (collectionId: number) => void;
  visualTaggerEnabled?: boolean;
  civitaiActivityNotificationsEnabled?: boolean;
  onFilterByVisualKeyword?: (keyword: string) => void;
  onCancelGhost?: (ghost: QueuedGhostCardItem) => Promise<void> | void;
  onOpenCivitaiSchedule?: (target: { postId?: number | null; scheduledAt?: string | null }) => void;
}

/**
 * Full-Screen Lightbox & Comprehensive Image Detail Inspector Coordinator.
 */
export const ImageInspectorDrawer: React.FC<ImageInspectorDrawerProps> = ({
  image,
  initialIterationId = null,
  galleryCards = [],
  galleryFilter,
  loras = [],
  models = [],
  presets = [],
  pillTypeSettings,
  ghostItems = [],
  onClose,
  onPrev,
  onNext,
  onSelectGalleryCard,
  onUpdated,
  onPushToast,
  onRateImage,
  onToggleFavoriteImage,
  onRejectImage,
  onAdvanceAfterReject,
  onNavigateToImage,
  onOpenConversation,
  onReusePrompt,
  characters,
  collections,
  onFilterByLora,
  onFilterByCharacter,
  onFilterByCollection,
  visualTaggerEnabled = false,
  civitaiActivityNotificationsEnabled = true,
  onFilterByVisualKeyword,
  onCancelGhost,
  onOpenCivitaiSchedule,
}) => {
  const {
    isFullScreen,
    setIsFullScreen,
    loupeEnabled,
    setLoupeEnabled,
    showShortcutsHelp,
    setShowShortcutsHelp,
    curationFeedback,
    handleRateActiveImage,
    handleToggleFavoriteActiveImage,
    handleRejectActiveImage,
    handleUndoReject,
    selectedIterationId,
    setSelectedIterationId,
    detailData,
    setDetailData,
    editablePositivePrompt,
    setEditablePositivePrompt,
    editableLoras,
    setEditableLoras,
    editableGenParams,
    setEditableGenParams,
    notes,
    setNotes,
    isRunningWorkflow,
    isUpscalingImage,
    reproStatusMsg,
    reproStatusIsError,
    showSeriesMiniGallery,
    setShowSeriesMiniGallery,
    isSplitMode,
    setIsSplitMode,
    setCompareSelection,
    setCompareDetailImage,
    showComparePicker,
    setShowComparePicker,
    activeImage,
    seriesContextId,
    compareImage,
    currentMegapixels,
    upscaleTargetMp,
    setUpscaleTargetMp,
    estimatedUpscaleDims,
    matchingPendingGhosts,
    refreshActiveDetail,
    handleSaveNotes,
    handleRunWorkflow,
    handleUpscaleImage,
    handleEnterSplitMode,
    handleSwapSplitSlots,
    handleSplitAnnotationRefresh,
    handlePrevPhoto,
    handleNextPhoto,
  } = useInspectorState({
    image,
    initialIterationId,
    galleryCards,
    galleryFilter,
    ghostItems,
    onClose,
    onPrev,
    onNext,
    onSelectGalleryCard,
    onUpdated,
    onRateImage,
    onToggleFavoriteImage,
    onRejectImage,
    onAdvanceAfterReject,
    onNavigateToImage,
  });

  const {
    civitaiShareStatus,
    isLoadingShareStatus,
    isRefreshingFeedback,
    showCivitaiDraftModal,
    setShowCivitaiDraftModal,
    civitaiVisualState,
    hasCivitaiFeedback,
    canOpenShareModal,
    refreshCivitaiShareStatus,
    handleRefreshCivitaiFeedback,
  } = useInspectorCivitaiShare({
    activeImage,
    seriesContextId,
    characters,
    onUpdated,
    onPushToast,
  });

  const [isCreatingPreset, setIsCreatingPreset] = useState(false);
  const [editingCivitaiPostId, setEditingCivitaiPostId] = useState<number | null>(null);

  const isManageableUnpublishedPost = Boolean(
    (civitaiVisualState.status === 'draft' || civitaiVisualState.status === 'scheduled') &&
      civitaiVisualState.primaryPostId != null
  );

  const showDesktopFeedbackSection = Boolean(
    civitaiVisualState.hasShare &&
      civitaiVisualState.primaryUrl &&
      (isManageableUnpublishedPost || (civitaiActivityNotificationsEnabled && hasCivitaiFeedback))
  );

  const nextUserPresetName = useMemo(() => resolveNextUserPresetName(presets), [presets]);
  const hasPresetModels = Boolean(
    activeImage.checkpointName?.trim() || (activeImage.loras && activeImage.loras.length > 0)
  );

  const handleCreatePresetFromImage = async () => {
    if (isCreatingPreset || !hasPresetModels) return;
    setIsCreatingPreset(true);
    try {
      await createPresetFromImage({
        activeImage,
        models,
        loras,
        presets,
        onUpdated,
        onPushToast,
      });
    } catch (err: unknown) {
      onPushToast?.(getErrorMessage(err, 'Failed to create preset from image.'), 'error');
    } finally {
      setIsCreatingPreset(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex flex-col lg:flex-row overflow-hidden">
      {isSplitMode ? (
        <SplitCompareView
          imageA={activeImage}
          imageB={compareImage}
          onSwap={handleSwapSplitSlots}
          onOpenPickerForB={() => setShowComparePicker(true)}
          onExitSplit={() => setIsSplitMode(false)}
          onRateImage={async (targetId, nextRating) => {
            await api.updateImageAnnotations(targetId, { rating: nextRating });
            handleSplitAnnotationRefresh();
          }}
          onToggleFavorite={async (targetId, nextFavorite) => {
            const targetSeriesId =
              targetId === activeImage.id
                ? seriesContextId
                : targetId === compareImage?.id
                  ? compareImage?.seriesId ?? null
                  : null;
            await api.updateImageAnnotations(targetId, {
              isFavorite: nextFavorite,
              ...(targetSeriesId ? { seriesId: targetSeriesId } : {}),
            });
            handleSplitAnnotationRefresh();
          }}
          onToggleReject={async (targetId, nextRejected) => {
            await api.updateImageAnnotations(targetId, { isRejected: nextRejected });
            handleSplitAnnotationRefresh();
          }}
          onReusePrompt={
            onReusePrompt
              ? (targetImg) => {
                  onReusePrompt(targetImg, { stackFromSource: false });
                }
              : undefined
          }
          onSelectStepA={(nextId) => setSelectedIterationId(nextId)}
          onSelectStepB={(nextId) => {
            setCompareSelection((prev) => ({
              imageId: nextId,
              seriesId: prev?.seriesId ?? compareImage?.seriesId ?? null,
            }));
          }}
        />
      ) : (
        <>
          <InspectorSingleViewer
            activeImage={activeImage}
            outerImageId={image.id}
            isFullScreen={isFullScreen}
            onSetFullScreen={setIsFullScreen}
            loupeEnabled={loupeEnabled}
            onSetLoupeEnabled={setLoupeEnabled}
            onClose={onClose}
            onPrev={handlePrevPhoto}
            onNext={handleNextPhoto}
            onEnterSplitMode={handleEnterSplitMode}
          />

          {/* Right Pane: Comprehensive Metadata, Character & Workflow Reproduction Inspector */}
          <aside
            className={`w-full max-w-full lg:w-[500px] xl:w-[540px] bg-zinc-900 border-l border-zinc-800 flex flex-col h-[55vh] lg:h-full overflow-hidden ${
              isFullScreen ? 'hidden' : ''
            }`}
          >
            <InspectorHeaderBar
              activeImage={activeImage}
              hasPresetModels={hasPresetModels}
              isCreatingPreset={isCreatingPreset}
              nextUserPresetName={nextUserPresetName}
              onRate={(star) => void handleRateActiveImage(star)}
              onToggleFavorite={() => void handleToggleFavoriteActiveImage()}
              onCreatePreset={() => void handleCreatePresetFromImage()}
              onReusePrompt={
                onReusePrompt
                  ? () =>
                      onReusePrompt(
                        {
                          ...activeImage,
                          positivePrompt: editablePositivePrompt,
                          loras: editableLoras ?? activeImage.loras,
                        },
                        { stackFromSource: true }
                      )
                  : undefined
              }
              onReject={() => void handleRejectActiveImage(true)}
              isLoadingShareStatus={isLoadingShareStatus}
              canOpenShareModal={canOpenShareModal}
              civitaiShareStatus={civitaiShareStatus}
              civitaiVisualState={civitaiVisualState}
              civitaiActivityNotificationsEnabled={civitaiActivityNotificationsEnabled}
              showDesktopFeedbackSection={showDesktopFeedbackSection}
              onOpenCivitaiDraftModal={() => setShowCivitaiDraftModal(true)}
              showShortcutsHelp={showShortcutsHelp}
              onToggleShortcutsHelp={() => setShowShortcutsHelp((prev) => !prev)}
              onClose={onClose}
            />

            {/* Inspector Body (independent scroll container) */}
            <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-4 sm:p-5 pb-8 space-y-5 text-xs min-w-0">
              {showDesktopFeedbackSection &&
                civitaiVisualState.status &&
                civitaiVisualState.primaryUrl && (
                  <InspectorCivitaiFeedbackSection
                    activeImageId={activeImage.id}
                    status={civitaiVisualState.status}
                    primaryPostId={civitaiVisualState.primaryPostId}
                    primaryCivitaiImageId={civitaiVisualState.primaryCivitaiImageId}
                    scheduledAt={civitaiVisualState.scheduledAt}
                    nsfwLevel={civitaiVisualState.nsfwLevel}
                    primaryUrl={civitaiVisualState.primaryUrl}
                    hasUnseenActivity={civitaiVisualState.hasUnseenActivity}
                    reactionCount={civitaiVisualState.reactionCount}
                    reactionBreakdown={civitaiVisualState.reactionBreakdown}
                    commentCount={civitaiVisualState.commentCount}
                    comments={civitaiVisualState.comments}
                    hasCivitaiKey={Boolean(civitaiShareStatus?.hasCivitaiKey)}
                    isRefreshing={isRefreshingFeedback}
                    onRefresh={() => void handleRefreshCivitaiFeedback()}
                    onPostStatusUpdated={() => {
                      void refreshCivitaiShareStatus();
                      void onUpdated();
                    }}
                    onPushToast={onPushToast}
                    onNavigateToImage={(targetId) => {
                      const isSameSeries = (activeImage.seriesItems || []).some(
                        (s) => s.imageId === targetId
                      );
                      if (isSameSeries) {
                        setSelectedIterationId(targetId);
                      } else {
                        onNavigateToImage?.(targetId);
                      }
                    }}
                    onOpenReleaseSchedule={onOpenCivitaiSchedule}
                    onEditPost={(postId) => setEditingCivitaiPostId(postId)}
                  />
                )}

              <InspectorCharacterSection
                activeImage={activeImage}
                characters={characters}
                onFilterByCharacter={onFilterByCharacter}
                onClose={onClose}
                onRefreshDetail={(id) => refreshActiveDetail(id)}
                onUpdated={onUpdated}
              />

              <InspectorPositivePromptSection
                activeImage={activeImage}
                editablePositivePrompt={editablePositivePrompt}
                onChangeEditablePositivePrompt={setEditablePositivePrompt}
              />

              <InspectorWorkflowSection
                currentMegapixels={currentMegapixels}
                upscaleTargetMp={upscaleTargetMp}
                onChangeUpscaleTargetMp={setUpscaleTargetMp}
                estimatedUpscaleDims={estimatedUpscaleDims}
                isRunningWorkflow={isRunningWorkflow}
                isUpscalingImage={isUpscalingImage}
                reproStatusMsg={reproStatusMsg}
                reproStatusIsError={reproStatusIsError}
                onUpscaleImage={handleUpscaleImage}
              />

              <SeriesIterationsStrip
                items={activeImage.seriesItems || []}
                activeImageId={activeImage.id}
                activeImage={activeImage}
                seriesKind={activeImage.seriesKind}
                pendingGhosts={matchingPendingGhosts}
                onSelectIteration={(nextId) => setSelectedIterationId(nextId)}
                onContinueConversation={
                  onOpenConversation && !activeImage.isUploadedReference
                    ? () => onOpenConversation(activeImage)
                    : undefined
                }
                onOpenMiniGallery={() => setShowSeriesMiniGallery(true)}
                onCancelGhost={onCancelGhost}
              />

              <InspectorPromptAndParamsSection
                activeImage={activeImage}
                editableLoras={editableLoras}
                onChangeEditableLoras={setEditableLoras}
                editableGenParams={editableGenParams}
                onChangeEditableGenParams={setEditableGenParams}
                loras={loras}
                models={models}
                pillTypeSettings={pillTypeSettings}
                onFilterByLora={onFilterByLora}
                onClose={onClose}
              />

              <InspectorTagsAndNotesSection
                activeImage={activeImage}
                detailData={detailData}
                onUpdateVisualTags={(visualTags) =>
                  setDetailData((prev) =>
                    prev
                      ? {
                          ...prev,
                          image: prev.image ? { ...prev.image, visualTags } : prev.image,
                        }
                      : prev
                  )
                }
                visualTaggerEnabled={visualTaggerEnabled}
                collections={collections}
                notes={notes}
                onChangeNotes={setNotes}
                onSaveNotes={handleSaveNotes}
                onFilterByVisualKeyword={onFilterByVisualKeyword}
                onFilterByCollection={onFilterByCollection}
                onClose={onClose}
                onRefreshDetail={(id) => refreshActiveDetail(id)}
                onUpdated={onUpdated}
              />
            </div>

            {/* Pinned Bottom Full-Width Run Workflow Footer */}
            {(activeImage.hasVisualWorkflow || activeImage.hasApiWorkflow) && (
              <div className="shrink-0 z-10 bg-zinc-900/95 backdrop-blur-xs border-t border-zinc-800 px-4 sm:px-5 py-3">
                <button
                  type="button"
                  onClick={handleRunWorkflow}
                  disabled={isRunningWorkflow || isUpscalingImage}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer transition-colors shadow-lg shadow-indigo-950/50"
                >
                  {isRunningWorkflow ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Play className="w-4 h-4" />
                  )}
                  <span>{isRunningWorkflow ? 'Running...' : 'Run Workflow'}</span>
                </button>
              </div>
            )}
          </aside>
        </>
      )}

      {showSeriesMiniGallery && !isSplitMode && (
        <SeriesMiniGalleryModal
          items={
            activeImage.seriesItems && activeImage.seriesItems.length > 0
              ? activeImage.seriesItems
              : [
                  {
                    seriesId: activeImage.seriesId || 0,
                    imageId: activeImage.id,
                    stepOrder: 0,
                    filename: activeImage.filename,
                    thumbnailUrl: activeImage.thumbnailUrl,
                    originalUrl: activeImage.originalUrl,
                    width: activeImage.width,
                    height: activeImage.height,
                    isFavorite: activeImage.isFavorite,
                    rating: activeImage.rating,
                    createdAt: activeImage.createdAt,
                    chatSnapshot: activeImage.chatSnapshot || [],
                  },
                ]
          }
          activeImageId={activeImage.id}
          seriesKind={activeImage.seriesKind}
          pendingGhosts={matchingPendingGhosts}
          onCancelGhost={onCancelGhost}
          onClose={() => setShowSeriesMiniGallery(false)}
          onSelectIteration={(nextId) => setSelectedIterationId(nextId)}
          onToggleFavorite={async (targetId, nextFavorite) => {
            await api.updateImageAnnotations(targetId, {
              isFavorite: nextFavorite,
              ...(seriesContextId ? { seriesId: seriesContextId } : {}),
            });
            refreshActiveDetail(selectedIterationId);
            onUpdated();
          }}
          onRejectIteration={async (targetId) => {
            const currentItems = activeImage.seriesItems || [];
            const remaining = currentItems.filter((it) => it.imageId !== targetId);
            await api.updateImageAnnotations(targetId, { isRejected: true });
            const nextId =
              targetId === selectedIterationId && remaining.length > 0
                ? remaining[remaining.length - 1].imageId
                : selectedIterationId;
            if (nextId !== selectedIterationId) {
              setSelectedIterationId(nextId);
            } else {
              refreshActiveDetail(nextId);
            }
            onUpdated();
          }}
          onOpenConversationForStep={
            onOpenConversation
              ? async (stepImageId) => {
                  let targetRecord = activeImage;
                  if (stepImageId !== activeImage.id) {
                    const res = await api.getImageDetail(stepImageId, seriesContextId);
                    targetRecord = res.image;
                  }
                  setShowSeriesMiniGallery(false);
                  onOpenConversation(targetRecord);
                }
              : undefined
          }
        />
      )}

      {showComparePicker && (
        <ComparePickerModal
          targetSlot="B"
          currentSlotAId={activeImage.id}
          currentSlotBId={compareImage?.id ?? null}
          initialImages={galleryCards}
          characters={characters}
          loras={loras}
          onSelectImage={(pickedImg) => {
            setCompareDetailImage(pickedImg);
            setCompareSelection({
              imageId: pickedImg.id,
              seriesId: pickedImg.seriesId ?? null,
            });
            setShowComparePicker(false);
          }}
          onClose={() => setShowComparePicker(false)}
        />
      )}

      {showCivitaiDraftModal && canOpenShareModal && civitaiShareStatus && (
        <CivitaiDraftModal
          image={activeImage}
          eligibility={civitaiShareStatus}
          onClose={() => setShowCivitaiDraftModal(false)}
          onDraftCreated={() => {
            void refreshCivitaiShareStatus();
            void onUpdated();
          }}
          onEditExistingPost={(postId) => {
            setShowCivitaiDraftModal(false);
            setEditingCivitaiPostId(postId);
          }}
          onPushToast={onPushToast}
        />
      )}

      {editingCivitaiPostId != null && (
        <CivitaiEditPostModal
          postId={editingCivitaiPostId}
          defaultCharacterId={civitaiShareStatus?.linkedCharacters[0]?.id ?? null}
          onClose={() => setEditingCivitaiPostId(null)}
          onSaved={() => {
            void refreshCivitaiShareStatus();
            void onUpdated();
          }}
          onPushToast={onPushToast}
        />
      )}

      {/* Floating Curation Feedback Pill (visible in Inspector and Fullscreen Lightbox) */}
      {curationFeedback && (
        <div
          onClick={(e) => e.stopPropagation()}
          className={`fixed bottom-14 left-1/2 -translate-x-1/2 z-[65] inline-flex items-center gap-2.5 px-3.5 py-1.5 rounded-full border shadow-2xl backdrop-blur-md text-xs font-medium ${
            curationFeedback.tone === 'warning'
              ? 'bg-rose-950/90 border-rose-500/60 text-rose-100'
              : curationFeedback.tone === 'success'
                ? 'bg-emerald-950/90 border-emerald-500/60 text-emerald-100'
                : 'bg-zinc-900/95 border-zinc-700/80 text-zinc-100'
          }`}
        >
          <span>{curationFeedback.text}</span>
          {curationFeedback.undoImageId !== undefined && (
            <button
              type="button"
              onClick={() =>
                void handleUndoReject(
                  curationFeedback.undoImageId!,
                  curationFeedback.undoWasStackStep
                )
              }
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/15 hover:bg-white/25 text-white font-semibold cursor-pointer transition-colors"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Undo</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
