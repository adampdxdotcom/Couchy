import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client.ts';
import { useScopedGalleryImages } from '../hooks/useScopedGalleryImages.ts';
import type {
  CharacterProfile,
  ImageRecord,
  LoraExplorerItem,
  ModelInventoryItem,
  PillTypeSettings,
  QueuedGhostCardItem,
  WorkflowLibraryItem,
} from '../shared/types.ts';
import { resolveDefaultWorkflow } from '../shared/utils.ts';
import { CharacterRosterView } from './character/CharacterRosterView.tsx';
import { CharacterProfileHeader } from './character/CharacterProfileHeader.tsx';
import { CharacterLorasAndWorkflows } from './character/CharacterLorasAndWorkflows.tsx';
import type { CharacterNewImagePayload } from './character/CharacterFavoriteAddonsCard.tsx';
import { CharacterSuggestionsReview } from './character/CharacterSuggestionsReview.tsx';
import { CharacterGallerySection } from './character/CharacterGallerySection.tsx';
import { CreateCharacterModal } from './character/CreateCharacterModal.tsx';
import { MergeCharactersModal } from './character/MergeCharactersModal.tsx';

interface CharacterExplorerViewProps {
  characters: CharacterProfile[];
  refreshVersion?: number;
  ghostItems?: QueuedGhostCardItem[];
  loras: LoraExplorerItem[];
  models?: ModelInventoryItem[];
  workflows: WorkflowLibraryItem[];
  collections: { id: number; name: string }[];
  pillTypeSettings?: PillTypeSettings;
  civitaiApiActive?: boolean;
  selectedCharacterId?: number | null;
  onSelectCharacterId?: (id: number | null) => void;
  onRefresh: () => Promise<void>;
  onOpenImage: (img: ImageRecord) => void;
  onFilterGalleryByCharacter: (
    charId: number,
    addonFilter?: { checkpoint?: string; loraName?: string }
  ) => void;
  onLaunchNewImage?: (payload: CharacterNewImagePayload) => void;
  onQuickRate: (id: number, rating: number) => void;
  onQuickFavorite?: (id: number, nextFav: boolean, seriesId?: number | null) => void;
  onReusePrompt?: (img: ImageRecord) => void;
  onOpenConversation?: (img: ImageRecord) => void;
  onQuickReject?: (id: number, nextRejected: boolean) => void;
  onPushToast?: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  onCancelGhost?: (ghost: QueuedGhostCardItem) => Promise<void> | void;
}

/**
 * Dedicated First-Class Character Explorer & Profile Manager.
 */
export const CharacterExplorerView: React.FC<CharacterExplorerViewProps> = ({
  characters,
  refreshVersion = 0,
  ghostItems = [],
  loras,
  models = [],
  workflows,
  collections,
  pillTypeSettings,
  civitaiApiActive = false,
  selectedCharacterId: controlledCharId,
  onSelectCharacterId,
  onRefresh,
  onOpenImage,
  onFilterGalleryByCharacter,
  onLaunchNewImage,
  onQuickRate,
  onQuickFavorite,
  onReusePrompt,
  onOpenConversation,
  onQuickReject,
  onPushToast,
  onCancelGhost,
}) => {
  const [internalCharId, setInternalCharId] = useState<number | null>(null);
  const selectedCharId = controlledCharId !== undefined ? controlledCharId : internalCharId;
  const rosterScrollYRef = useRef<number | null>(null);
  const prevCharIdRef = useRef<number | null>(selectedCharId);

  const setSelectedCharId = (nextId: number | null) => {
    // Capture roster scroll position right before entering a character profile
    if (selectedCharId === null && nextId !== null) {
      rosterScrollYRef.current = window.scrollY;
    }
    setInternalCharId(nextId);
    onSelectCharacterId?.(nextId);
  };
  const [optimisticPortrait, setOptimisticPortrait] = useState<{
    id: number;
    thumbnailUrl: string;
  } | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [selectedSuggestedIds, setSelectedSuggestedIds] = useState<Set<number>>(new Set());

  // Snap to top when opening/switching character profiles; restore roster position when returning
  useLayoutEffect(() => {
    const prevId = prevCharIdRef.current;
    prevCharIdRef.current = selectedCharId;

    if (selectedCharId !== null) {
      window.scrollTo(0, 0);
      return;
    }

    if (prevId !== null) {
      const savedY = rosterScrollYRef.current;
      rosterScrollYRef.current = null;
      const targetY = savedY ?? 0;
      window.scrollTo(0, targetY);
      if (targetY > 0) {
        const rafId = window.requestAnimationFrame(() => window.scrollTo(0, targetY));
        return () => window.cancelAnimationFrame(rafId);
      }
    }
  }, [selectedCharId]);

  useEffect(() => {
    setOptimisticPortrait(null);
    setSelectedSuggestedIds(new Set());
  }, [selectedCharId]);

  useEffect(() => {
    setOptimisticPortrait(null);
  }, [characters]);

  const selectedCharacter = characters.find((c) => c.id === selectedCharId) || null;

  // Fetch only this character's non-rejected confirmed & suggested images on demand
  const scopedFilter = useMemo(
    () =>
      selectedCharacter
        ? {
            characterIds: [selectedCharacter.id],
            includeSuggestedCharacters: true,
            rejectedMode: 'exclude' as const,
            archivedMode: 'include' as const,
            sortBy: 'newest' as const,
          }
        : null,
    [selectedCharacter?.id]
  );
  const { items: characterImages } = useScopedGalleryImages(scopedFilter, refreshVersion);

  const handleCreateCharacter = async (data: {
    name: string;
    aliases: string[];
    description: string;
    physicalDescription: string;
    notes: string;
    loraName?: string;
    triggerWord?: string;
    generateHeadshot?: boolean;
  }) => {
    const { loraName, triggerWord, generateHeadshot, ...profileData } = data;
    const res = await api.createCharacter(profileData);
    if (loraName) {
      try {
        const linkRes = await api.linkLoraToCharacter(res.character.id, {
          loraName,
          appearanceLabel: 'Default',
          triggerWord: triggerWord?.trim() || '',
          loraCategory: 'character',
          generateHeadshot: Boolean(generateHeadshot),
        });
        if (generateHeadshot && linkRes.headshotTask && onPushToast) {
          const { status, error } = linkRes.headshotTask;
          if (status === 'submitted' || status === 'completed') {
            onPushToast(`Generating headshot portrait for ${res.character.name} in ComfyUI`, 'info');
          } else if (status === 'awaiting_comfy') {
            onPushToast(
              `Queued headshot portrait for ${res.character.name} (waiting for LoRA in ComfyUI)`,
              'info'
            );
          } else if (status === 'failed') {
            onPushToast(error || `Could not start headshot for ${res.character.name}`, 'warning');
          }
        }
      } catch (err) {
        await onRefresh();
        throw err;
      }
    }
    await onRefresh();
  };

  const handleMergeCharacters = async (targetId: number, sourceId: number) => {
    await api.mergeCharacters(targetId, sourceId);
    await onRefresh();
    setStatusMessage('Characters merged non-destructively.');
    setTimeout(() => setStatusMessage(null), 3000);
  };

  const handleRunSuggestions = async () => {
    const res = await api.runCharacterSuggestions();
    await onRefresh();
    setStatusMessage(`Assisted identification complete: ${res.newSuggestions} new suggestion(s) found.`);
    setTimeout(() => setStatusMessage(null), 3500);
  };

  const handleSetPortrait = async (img: ImageRecord) => {
    if (!selectedCharacter) return;
    setOptimisticPortrait({ id: img.id, thumbnailUrl: img.thumbnailUrl });
    try {
      await api.updateCharacter(selectedCharacter.id, {
        portraitImageId: img.id,
      });
      await onRefresh();
      setStatusMessage(`Set "${img.filename}" as character portrait.`);
      if (onPushToast) {
        onPushToast(`Set ${selectedCharacter.name}'s portrait`, 'success');
      }
      setTimeout(() => setStatusMessage(null), 3000);
    } catch (err: unknown) {
      console.error('Failed to set character portrait:', err);
      setOptimisticPortrait(null);
      setStatusMessage('Failed to set character portrait.');
      if (onPushToast) {
        onPushToast('Failed to set character portrait', 'error');
      }
      setTimeout(() => setStatusMessage(null), 3000);
    }
  };

  // Detailed Character Profile Page
  if (selectedCharacter) {
    const confirmedImages = characterImages.filter(
      (img) =>
        !img.isRejected &&
        img.characters.some(
          (c) => c.characterId === selectedCharacter.id && c.status === 'confirmed'
        )
    );
    const suggestedImages = characterImages.filter(
      (img) =>
        !img.isRejected &&
        img.characters.some(
          (c) => c.characterId === selectedCharacter.id && c.status === 'suggested'
        )
    );
    const fiveStarImages = confirmedImages.filter((img) => img.rating === 5);
    const fourStarOrHigher = [...confirmedImages]
      .filter((i) => i.rating >= 4)
      .sort((a, b) => b.rating - a.rating);

    // Target pool for Highest Rated: 5-star photos if any exist, otherwise 4+ star photos
    const usesFiveStarOnly = fiveStarImages.length > 0;
    const targetHighestRatedPool = usesFiveStarOnly ? fiveStarImages : fourStarOrHigher;

    const activePortraitId = optimisticPortrait?.id ?? selectedCharacter.portraitImageId;
    const isOptimisticSwitch =
      optimisticPortrait !== null && optimisticPortrait.id !== selectedCharacter.portraitImageId;
    const currentPortraitThumb =
      optimisticPortrait?.thumbnailUrl || selectedCharacter.portraitThumbnailUrl;
    const currentPortraitCrop = isOptimisticSwitch
      ? null
      : selectedCharacter.portraitCrop ?? null;

    return (
      <div className="px-3.5 sm:px-6 py-4 sm:py-6 w-full max-w-7xl mx-auto space-y-6 overflow-x-hidden">
        <CharacterProfileHeader
          character={selectedCharacter}
          confirmedImages={confirmedImages}
          loras={loras}
          currentPortraitThumb={currentPortraitThumb}
          currentPortraitCrop={currentPortraitCrop}
          onBack={() => setSelectedCharId(null)}
          onFilterGallery={() => onFilterGalleryByCharacter(selectedCharacter.id)}
          onRetireProfile={async (deleteLoraFiles) => {
            const res = await api.retireCharacter(selectedCharacter.id, { deleteLoraFiles });
            setSelectedCharId(null);
            await onRefresh();
            const freedMb =
              res.freedBytes > 0 ? ` (${(res.freedBytes / (1024 * 1024)).toFixed(1)} MB freed)` : '';
            const msg =
              res.deletedLoraFiles.length > 0
                ? `Retired ${selectedCharacter.name} and removed ${res.deletedLoraFiles.length} LoRA file(s)${freedMb}.`
                : `Retired ${selectedCharacter.name}.`;
            setStatusMessage(msg);
            onPushToast?.(msg, 'success');
            setTimeout(() => setStatusMessage(null), 4000);
          }}
          onReactivateProfile={async () => {
            const res = await api.reactivateCharacter(selectedCharacter.id, {
              redownloadMissingLoras: true,
            });
            await onRefresh();
            const parts: string[] = [`Reactivated ${selectedCharacter.name}.`];
            if (res.queuedRedownloadFilenames.length > 0) {
              parts.push(
                `Queued redownload for ${res.queuedRedownloadFilenames.length} LoRA(s).`
              );
            }
            if (res.unavailableRedownloadFilenames.length > 0) {
              parts.push(
                `${res.unavailableRedownloadFilenames.length} LoRA(s) have no saved download source.`
              );
            }
            const msg = parts.join(' ');
            setStatusMessage(msg);
            onPushToast?.(
              msg,
              res.unavailableRedownloadFilenames.length > 0 ? 'warning' : 'success'
            );
            setTimeout(() => setStatusMessage(null), 4500);
          }}
          onDeleteProfile={async () => {
            await api.deleteCharacter(selectedCharacter.id);
            setSelectedCharId(null);
            await onRefresh();
          }}
          onRefresh={onRefresh}
          onPushToast={onPushToast}
        />

        <CharacterLorasAndWorkflows
          character={selectedCharacter}
          allCharacters={characters}
          confirmedImages={confirmedImages}
          highestRatedImages={targetHighestRatedPool}
          usesFiveStarOnly={usesFiveStarOnly}
          activePortraitId={activePortraitId}
          loras={loras}
          models={models}
          defaultCheckpoint={resolveDefaultWorkflow(workflows)?.defaultCheckpoint ?? null}
          collections={collections}
          pillTypeSettings={pillTypeSettings}
          onRefresh={onRefresh}
          onSelectCharacter={(friendId) => {
            setSelectedCharId(friendId);
          }}
          onFilterGalleryByAddon={(charId, filter) => onFilterGalleryByCharacter(charId, filter)}
          onLaunchNewImage={onLaunchNewImage}
          onOpenImage={onOpenImage}
          onQuickRate={onQuickRate}
          onQuickFavorite={onQuickFavorite}
          onSetPortrait={handleSetPortrait}
          onReusePrompt={onReusePrompt}
          onOpenConversation={onOpenConversation}
          onQuickReject={onQuickReject}
        />

        <CharacterSuggestionsReview
          character={selectedCharacter}
          suggestedImages={suggestedImages}
          selectedSuggestedIds={selectedSuggestedIds}
          onSelectSuggestedId={(id) => {
            setSelectedSuggestedIds((prev) => {
              const next = new Set(prev);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            });
          }}
          onSetSelectedSuggestedIds={setSelectedSuggestedIds}
          onOpenImage={onOpenImage}
          onRefresh={onRefresh}
        />

        <CharacterGallerySection
          title={`All Confirmed Images (${confirmedImages.length})`}
          images={confirmedImages}
          ghostItems={ghostItems.filter((g) =>
            g.characterIds && g.characterIds.length > 0
              ? g.characterIds.includes(selectedCharacter.id)
              : g.characterId === selectedCharacter.id
          )}
          character={selectedCharacter}
          activePortraitId={activePortraitId}
          onOpenImage={onOpenImage}
          onQuickRate={onQuickRate}
          onQuickFavorite={onQuickFavorite}
          onSetPortrait={handleSetPortrait}
          onReusePrompt={onReusePrompt}
          onOpenConversation={onOpenConversation}
          onQuickReject={onQuickReject}
          onCancelGhost={onCancelGhost}
          emptyText="No confirmed images yet. Assign images from the gallery or confirm suggestions above."
        />
      </div>
    );
  }

  // Main Character Explorer Roster View
  return (
    <>
      <CharacterRosterView
        characters={characters}
        civitaiApiActive={civitaiApiActive}
        onSelectCharacter={setSelectedCharId}
        onOpenCreateModal={() => setShowCreateModal(true)}
        onOpenMergeModal={() => setShowMergeModal(true)}
        onRunSuggestions={handleRunSuggestions}
        statusMessage={statusMessage}
      />

      <CreateCharacterModal
        isOpen={showCreateModal}
        loras={loras}
        onClose={() => setShowCreateModal(false)}
        onSubmit={handleCreateCharacter}
      />

      <MergeCharactersModal
        isOpen={showMergeModal}
        characters={characters.filter((c) => !c.isRetired)}
        onClose={() => setShowMergeModal(false)}
        onMerge={handleMergeCharacters}
      />
    </>
  );
};
