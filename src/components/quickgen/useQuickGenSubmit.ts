import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CharacterProfile,
  GenerationLoraSelection,
  LoraExplorerItem,
  LoraPreset,
  QuickGenChatMessage,
  WorkflowLibraryItem,
} from '../../shared/types.ts';
import { resolveDefaultWorkflow } from '../../shared/utils.ts';
import {
  clampQuickGenSteps,
  isCharacterLora,
  normalizeLoraKey,
  snapToHalfMp,
  type QuickGenInspirationImage,
  type QuickGenPrefill,
} from './quickGenUtils.ts';
import { useQuickGenAttachments } from './useQuickGenAttachments.ts';
import { useQuickGenMediaImport } from './useQuickGenMediaImport.ts';
import { useQuickGenAgentAndBatch } from './useQuickGenAgentAndBatch.ts';
import { useQuickGenSeriesSync } from './useQuickGenSeriesSync.ts';

interface UseQuickGenSubmitParams {
  loras: LoraExplorerItem[];
  presets?: LoraPreset[];
  workflows: WorkflowLibraryItem[];
  prefillPayload?: QuickGenPrefill | null;
  lmStudioOnline: boolean;
  onRefreshAll: () => Promise<void>;
  onPushToast: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  onClearPrefill?: () => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  isInspectorOpen?: boolean;
  lastIndexedAt?: number | null;
}

/**
 * Orchestrates Quick Gen dock state, workflow default syncing, attachment/prefill hooks,
 * image interrogation/Civitai import, and Agent conversation + ComfyUI batch submission.
 */
export function useQuickGenSubmit({
  loras,
  presets = [],
  workflows,
  prefillPayload,
  lmStudioOnline,
  onRefreshAll,
  onPushToast,
  onClearPrefill,
  inputRef,
  isInspectorOpen = false,
  lastIndexedAt = null,
}: UseQuickGenSubmitParams) {
  const [prompt, setPrompt] = useState('');
  const [agentEnabled, setAgentEnabled] = useState(false);
  const [chatMessages, setChatMessages] = useState<QuickGenChatMessage[]>([]);
  const [activeSeriesId, setActiveSeriesId] = useState<number | null>(null);
  const [branchFromImageId, setBranchFromImageId] = useState<number | null>(null);
  const [stackSourceLabel, setStackSourceLabel] = useState<string | null>(null);
  const [inspirationImage, setInspirationImage] = useState<QuickGenInspirationImage | null>(null);
  const [fallbackInspirationImage, setFallbackInspirationImage] =
    useState<QuickGenInspirationImage | null>(null);

  const setUploadedInspiration = (filename: string | null, sourceUrl?: string | null) => {
    setInspirationImage(
      filename ? { filename, sourceUrl: sourceUrl ?? null, label: filename } : null
    );
    setFallbackInspirationImage(null);
  };

  const [aspectRatio, setAspectRatio] = useState('2:3 (Portrait Photo)');
  const [megapixels, setMegapixels] = useState<number>(3.0);
  const [steps, setSteps] = useState<number>(10);
  const [batchCount, setBatchCount] = useState<number>(1);
  const [attachedCharacters, setAttachedCharacters] = useState<CharacterProfile[]>([]);
  const [characterLoraStrengths, setCharacterLoraStrengths] = useState<Record<number, number>>({});
  const [attachedPreset, setAttachedPreset] = useState<LoraPreset | null>(null);
  const [attachedCheckpoint, setAttachedCheckpoint] = useState<string | null>(null);
  const [attachedLoras, setAttachedLoras] = useState<GenerationLoraSelection[]>([]);
  const [attachedTags, setAttachedTags] = useState<string[]>([]);
  const [removedLoraKeys, setRemovedLoraKeys] = useState<Set<string>>(new Set());
  const [isHighlighted, setIsHighlighted] = useState(false);
  const [isMinimized, setIsMinimized] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [isPromptFocused, setIsPromptFocused] = useState(false);

  const highlightTimerRef = useRef<number | null>(null);
  const focusTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
      if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
    };
  }, []);

  const pulseHighlight = (durationMs = 1400) => {
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    setIsHighlighted(true);
    highlightTimerRef.current = window.setTimeout(() => setIsHighlighted(false), durationMs);
  };

  const focusInputAtEnd = (delayMs = 60, moveToEnd = true) => {
    if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
    focusTimerRef.current = window.setTimeout(() => {
      if (!inputRef.current) return;
      inputRef.current.focus({ preventScroll: true });
      if (moveToEnd) {
        const len = inputRef.current.value.length;
        inputRef.current.setSelectionRange(len, len);
      }
    }, delayMs);
  };

  const resolvedWorkflow = useMemo(() => resolveDefaultWorkflow(workflows), [workflows]);
  const workflowDefaultMp = useMemo(
    () => snapToHalfMp(resolvedWorkflow?.defaultMegapixels, 3.0),
    [resolvedWorkflow?.defaultMegapixels]
  );
  const workflowDefaultAr = useMemo(
    () => resolvedWorkflow?.defaultAspectRatio || '2:3 (Portrait Photo)',
    [resolvedWorkflow?.defaultAspectRatio]
  );
  const workflowDefaultSteps = useMemo(
    () => clampQuickGenSteps(resolvedWorkflow?.defaultSteps, 10),
    [resolvedWorkflow?.defaultSteps]
  );

  useEffect(() => {
    setMegapixels(workflowDefaultMp);
  }, [resolvedWorkflow?.id, workflowDefaultMp]);

  useEffect(() => {
    setAspectRatio(workflowDefaultAr);
  }, [resolvedWorkflow?.id, workflowDefaultAr]);

  useEffect(() => {
    setSteps(workflowDefaultSteps);
  }, [resolvedWorkflow?.id, workflowDefaultSteps]);

  const isQuickGenEmpty =
    prompt.trim().length === 0 &&
    attachedCharacters.length === 0 &&
    !attachedPreset &&
    !attachedCheckpoint &&
    attachedLoras.length === 0 &&
    attachedTags.length === 0 &&
    !stackSourceLabel &&
    !inspirationImage &&
    chatMessages.length === 0;

  const resetQuickGenState = (options?: {
    minimizeIfNeeded?: boolean;
    clearInputValue?: boolean;
    onAfterReset?: () => void;
  }) => {
    setPrompt('');
    setChatMessages([]);
    setActiveSeriesId(null);
    setBranchFromImageId(null);
    setStackSourceLabel(null);
    setInspirationImage(null);
    setFallbackInspirationImage(null);
    setAgentEnabled(false);
    setAttachedCharacters([]);
    setCharacterLoraStrengths({});
    setAttachedPreset(null);
    setAttachedCheckpoint(null);
    setAttachedLoras([]);
    setAttachedTags([]);
    setRemovedLoraKeys(new Set());
    setAspectRatio(workflowDefaultAr);
    setMegapixels(workflowDefaultMp);
    setSteps(workflowDefaultSteps);
    setBatchCount(1);
    setShowSettingsMenu(false);
    setIsPromptFocused(false);
    if (
      options?.minimizeIfNeeded &&
      (isInspectorOpen || (typeof window !== 'undefined' && window.innerWidth < 768))
    ) {
      setIsMinimized(true);
    }
    options?.onAfterReset?.();
    if (inputRef.current) {
      if (options?.clearInputValue) inputRef.current.value = '';
      inputRef.current.blur();
    }
  };

  const attachments = useQuickGenAttachments({
    loras,
    prefillPayload,
    workflowDefaultMp,
    onClearPrefill,
    onPushToast,
    focusInputAtEnd,
    pulseHighlight,
    setPrompt,
    agentEnabled,
    setAgentEnabled,
    setChatMessages,
    setActiveSeriesId,
    setBranchFromImageId,
    setStackSourceLabel,
    setInspirationImage,
    fallbackInspirationImage,
    setFallbackInspirationImage,
    setAspectRatio,
    setMegapixels,
    setBatchCount,
    setIsMinimized,
    attachedCharacters,
    setAttachedCharacters,
    characterLoraStrengths,
    setCharacterLoraStrengths,
    attachedPreset,
    setAttachedPreset,
    attachedCheckpoint,
    setAttachedCheckpoint,
    attachedLoras,
    setAttachedLoras,
    removedLoraKeys,
    setRemovedLoraKeys,
  });

  const mediaImport = useQuickGenMediaImport({
    loras,
    lmStudioOnline,
    isQuickGenEmpty,
    prompt,
    attachedCharacters,
    attachedLoras,
    onPushToast,
    focusInputAtEnd,
    pulseHighlight,
    setPrompt,
    setIsMinimized,
    setUploadedInspiration,
    setAspectRatio,
    setAttachedCharacters,
    setCharacterLoraStrengths,
    setAttachedCheckpoint,
    setAttachedLoras,
    setRemovedLoraKeys,
  });

  const resetAfterRandomRoll = () => {
    setBatchCount(1);
    const charsToClear = attachedCharacters;
    setAttachedCharacters([]);
    setCharacterLoraStrengths({});
    if (charsToClear.length === 0) return;

    const charKeys = new Set(
      charsToClear.flatMap((c) => c.loras.map((cl) => normalizeLoraKey(cl.loraName)))
    );
    setAttachedLoras((prev) =>
      prev.filter(
        (al) =>
          !charKeys.has(normalizeLoraKey(al.loraName)) &&
          !isCharacterLora(al.loraName, charsToClear, loras)
      )
    );
  };

  const agentAndBatch = useQuickGenAgentAndBatch({
    prompt,
    setPrompt,
    lmStudioOnline,
    agentEnabled,
    setAgentEnabled,
    chatMessages,
    setChatMessages,
    attachedCharacters,
    attachedPreset,
    attachedCheckpoint,
    attachedTags,
    setAttachedLoras,
    removedLoraKeys,
    loras,
    presets,
    resolvedWorkflow,
    aspectRatio,
    megapixels,
    steps,
    workflowDefaultSteps,
    batchCount,
    activeSeriesId,
    branchFromImageId,
    inspirationImage,
    resolveActiveLoraStack: attachments.resolveActiveLoraStack,
    applyPreset: attachments.applyPreset,
    resetQuickGenState,
    onResetAfterRandomRoll: resetAfterRandomRoll,
    focusInputAtEnd,
    onRefreshAll,
    onPushToast,
  });

  useQuickGenSeriesSync({
    isMinimized,
    agentEnabled,
    isChatting: agentAndBatch.isChatting,
    isSubmitting: agentAndBatch.isSubmitting,
    activeSeriesId,
    branchFromImageId,
    chatMessages,
    lastIndexedAt,
    setChatMessages,
    setActiveSeriesId,
    setBranchFromImageId,
  });

  /** Removes an attached output `#tag` pill by case-insensitive name. */
  const handleRemoveTag = (tagName: string) => {
    const target = tagName.toLowerCase();
    setAttachedTags((prev) => prev.filter((t) => t.toLowerCase() !== target));
  };

  /** Completely clears the Quick Gen box (prompt, character, LoRAs, tags, conversation, and settings). */
  const handleClearBox = (onAfterReset?: () => void) => {
    agentAndBatch.setExpandingMessageId(null);
    onClearPrefill?.();
    resetQuickGenState({ clearInputValue: true, onAfterReset });
  };

  return {
    prompt,
    setPrompt,
    agentEnabled,
    setAgentEnabled,
    chatMessages,
    setChatMessages,
    activeSeriesId,
    setActiveSeriesId,
    branchFromImageId,
    setBranchFromImageId,
    stackSourceLabel,
    isChatting: agentAndBatch.isChatting,
    expandingMessageId: agentAndBatch.expandingMessageId,
    aspectRatio,
    setAspectRatio,
    megapixels,
    setMegapixels,
    steps,
    setSteps,
    batchCount,
    setBatchCount,
    attachedCharacters,
    setAttachedCharacters,
    characterLoraStrengths,
    setCharacterLoraStrengths,
    attachedPreset,
    setAttachedPreset,
    attachedCheckpoint,
    setAttachedCheckpoint,
    attachedLoras,
    setAttachedLoras,
    attachedTags,
    setAttachedTags,
    removedLoraKeys,
    setRemovedLoraKeys,
    isHighlighted,
    isMinimized,
    setIsMinimized,
    showSettingsMenu,
    setShowSettingsMenu,
    isPromptFocused,
    setIsPromptFocused,
    isSubmitting: agentAndBatch.isSubmitting,
    isRollingRandom: agentAndBatch.isRollingRandom,
    isInterrogating: mediaImport.isInterrogating,
    isImportingCivitai: mediaImport.isImportingCivitai,
    isQuickGenEmpty,
    inspirationImage,
    hasFallbackInspiration: Boolean(fallbackInspirationImage),
    hasInspirationImage: Boolean(inspirationImage),
    modelMatchEnabled: mediaImport.modelMatchEnabled,
    isMatchingFace: mediaImport.isMatchingFace,
    toggleModelMatch: mediaImport.toggleModelMatch,
    workflowDefaultMp,
    workflowDefaultSteps,
    handleInterrogateImageFile: mediaImport.handleInterrogateImageFile,
    handleImportCivitaiUrl: mediaImport.handleImportCivitaiUrl,
    applyPreset: attachments.applyPreset,
    handleRemoveCharacter: attachments.handleRemoveCharacter,
    handleRemovePreset: attachments.handleRemovePreset,
    handleRemoveCheckpoint: attachments.handleRemoveCheckpoint,
    handleRemoveStackTarget: attachments.handleRemoveStackTarget,
    handleRemoveInspiration: attachments.handleRemoveInspiration,
    handleRemoveLora: attachments.handleRemoveLora,
    handleRemoveTag,
    handleUpdateLoraStrength: attachments.handleUpdateLoraStrength,
    handleUpdateCharacterStrength: attachments.handleUpdateCharacterStrength,
    handleClearBox,
    handleSubmit: agentAndBatch.handleSubmit,
    handleRandomRoll: agentAndBatch.handleRandomRoll,
    handleUpdateProposedPrompt: agentAndBatch.handleUpdateProposedPrompt,
    handleSubmitProposedPrompt: agentAndBatch.handleSubmitProposedPrompt,
    handlePreviewExpandConcept: agentAndBatch.handlePreviewExpandConcept,
    handleUpdateExpandedPrompt: agentAndBatch.handleUpdateExpandedPrompt,
    handleCloseExpandedPreview: agentAndBatch.handleCloseExpandedPreview,
    handleSubmitExpandedPrompts: agentAndBatch.handleSubmitExpandedPrompts,
  };
}
