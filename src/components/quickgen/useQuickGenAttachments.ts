import React, { useEffect, useRef } from 'react';
import type {
  CharacterProfile,
  GenerationLoraSelection,
  LoraExplorerItem,
  LoraPreset,
  QuickGenChatMessage,
} from '../../shared/types.ts';
import {
  MAX_SYSTEM_LORAS,
  isCharacterLora,
  normalizeLoraKey,
  resolvePrefillCharacters,
  snapToHalfMp,
  type QuickGenInspirationImage,
  type QuickGenPrefill,
} from './quickGenUtils.ts';
import {
  buildReusedLoraSelections,
  clampLoraStrength,
  mergePresetLoras,
  patchLastAssistantExclusions,
  resolveActiveLoraStackData,
} from './quickGenStackHelpers.ts';

interface UseQuickGenAttachmentsParams {
  loras: LoraExplorerItem[];
  prefillPayload?: QuickGenPrefill | null;
  workflowDefaultMp: number;
  onClearPrefill?: () => void;
  onPushToast: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  focusInputAtEnd: (delayMs?: number, moveToEnd?: boolean) => void;
  pulseHighlight: (durationMs?: number) => void;
  setPrompt: React.Dispatch<React.SetStateAction<string>>;
  agentEnabled: boolean;
  setAgentEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  setChatMessages: React.Dispatch<React.SetStateAction<QuickGenChatMessage[]>>;
  setActiveSeriesId: React.Dispatch<React.SetStateAction<number | null>>;
  setBranchFromImageId: React.Dispatch<React.SetStateAction<number | null>>;
  setStackSourceLabel: React.Dispatch<React.SetStateAction<string | null>>;
  setInspirationImage: React.Dispatch<React.SetStateAction<QuickGenInspirationImage | null>>;
  fallbackInspirationImage: QuickGenInspirationImage | null;
  setFallbackInspirationImage: React.Dispatch<
    React.SetStateAction<QuickGenInspirationImage | null>
  >;
  setAspectRatio: React.Dispatch<React.SetStateAction<string>>;
  setMegapixels: React.Dispatch<React.SetStateAction<number>>;
  setBatchCount: React.Dispatch<React.SetStateAction<number>>;
  setIsMinimized: React.Dispatch<React.SetStateAction<boolean>>;
  attachedCharacters: CharacterProfile[];
  setAttachedCharacters: React.Dispatch<React.SetStateAction<CharacterProfile[]>>;
  characterLoraStrengths: Record<number, number>;
  setCharacterLoraStrengths: React.Dispatch<React.SetStateAction<Record<number, number>>>;
  attachedPreset: LoraPreset | null;
  setAttachedPreset: React.Dispatch<React.SetStateAction<LoraPreset | null>>;
  attachedCheckpoint: string | null;
  setAttachedCheckpoint: React.Dispatch<React.SetStateAction<string | null>>;
  attachedLoras: GenerationLoraSelection[];
  setAttachedLoras: React.Dispatch<React.SetStateAction<GenerationLoraSelection[]>>;
  removedLoraKeys: Set<string>;
  setRemovedLoraKeys: React.Dispatch<React.SetStateAction<Set<string>>>;
}

/**
 * Manages Quick Gen reuse prefill hydration, active LoRA stack assembly,
 * preset application, pill removal, and session-only LoRA strength adjustments.
 */
export function useQuickGenAttachments({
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
}: UseQuickGenAttachmentsParams) {
  const lastAppliedTimestampRef = useRef<number | null>(null);

  const resolveActiveLoraStack = () =>
    resolveActiveLoraStackData({
      attachedCharacters,
      attachedLoras,
      removedLoraKeys,
      characterLoraStrengths,
      loras,
    });

  // Handle incoming reuse / prefill requests once per unique timestamp
  useEffect(() => {
    if (!prefillPayload || lastAppliedTimestampRef.current === prefillPayload.timestamp) return;
    lastAppliedTimestampRef.current = prefillPayload.timestamp;

    setIsMinimized(false);
    setInspirationImage(prefillPayload.inspirationImage ?? null);
    setFallbackInspirationImage(prefillPayload.fallbackInspirationImage ?? null);
    setAttachedPreset(null);

    const excludedKeySet = new Set(
      (prefillPayload.excludedLoras || []).map((k) => normalizeLoraKey(k)).filter(Boolean)
    );
    setRemovedLoraKeys(excludedKeySet);

    if (prefillPayload.prompt !== undefined) setPrompt(prefillPayload.prompt);
    const resolvedPrefillChars = resolvePrefillCharacters(prefillPayload);
    if (resolvedPrefillChars !== undefined) {
      setAttachedCharacters(resolvedPrefillChars);
    }
    setAttachedCheckpoint(
      prefillPayload.checkpointName ? String(prefillPayload.checkpointName).trim() || null : null
    );

    if (prefillPayload.loras !== undefined) {
      const { reusedSelections, characterStrengths } = buildReusedLoraSelections({
        prefillLoras: prefillPayload.loras,
        prefillCharacters: resolvedPrefillChars ?? [],
        excludedKeySet,
        loras,
      });
      setAttachedLoras(reusedSelections);
      if (resolvedPrefillChars !== undefined) {
        setCharacterLoraStrengths(characterStrengths);
      }
    } else {
      setAttachedLoras([]);
      if (resolvedPrefillChars !== undefined) {
        const defaultStrengths: Record<number, number> = {};
        for (const ch of resolvedPrefillChars) {
          defaultStrengths[ch.id] = 1.0;
        }
        setCharacterLoraStrengths(defaultStrengths);
      }
    }

    if (prefillPayload.aspectRatio) setAspectRatio(prefillPayload.aspectRatio);
    if (prefillPayload.megapixels !== undefined) {
      setMegapixels(snapToHalfMp(prefillPayload.megapixels, workflowDefaultMp));
    }
    if (prefillPayload.batchCount !== undefined) setBatchCount(prefillPayload.batchCount);

    if (prefillPayload.conversationMode) {
      setAgentEnabled(true);
      setBatchCount(1);
      setChatMessages(prefillPayload.chatMessages || []);
    } else {
      setAgentEnabled(false);
      setChatMessages([]);
    }
    setActiveSeriesId(prefillPayload.seriesId ?? null);
    setBranchFromImageId(prefillPayload.branchFromImageId ?? null);
    setStackSourceLabel(prefillPayload.stackSourceLabel ?? null);

    onClearPrefill?.();
    focusInputAtEnd(60, true);
    pulseHighlight(1400);
  }, [prefillPayload, loras, workflowDefaultMp, onClearPrefill]);

  const applyPreset = (
    preset: LoraPreset,
    options?: { respectRemovedKeys?: boolean; silent?: boolean }
  ) => {
    const respectRemoved = Boolean(options?.respectRemovedKeys);
    if (!respectRemoved) {
      setRemovedLoraKeys((prev) => {
        const next = new Set(prev);
        for (const item of preset.items) {
          next.delete(normalizeLoraKey(item.loraName));
        }
        return next;
      });
    }

    setAttachedCheckpoint(preset.checkpointName || null);

    let truncatedCount = 0;
    let matchedCharStrengths: Record<number, number> = {};
    setAttachedLoras((prev) => {
      const merged = mergePresetLoras({
        prevLoras: prev,
        preset,
        prevPreset: attachedPreset,
        attachedCharacters,
        removedLoraKeys,
        respectRemovedKeys: respectRemoved,
        loras,
      });
      truncatedCount = merged.truncatedCount;
      matchedCharStrengths = merged.matchedCharacterStrengths;
      return merged.nextLoras;
    });

    if (Object.keys(matchedCharStrengths).length > 0) {
      setCharacterLoraStrengths((prev) => ({ ...prev, ...matchedCharStrengths }));
    }
    setAttachedPreset(preset);
    if (truncatedCount > 0 && !options?.silent) {
      onPushToast(
        `Applied "${preset.name}" (${truncatedCount} LoRA skipped due to ${MAX_SYSTEM_LORAS}-LoRA limit)`,
        'warning'
      );
    }
  };

  const handleRemovePreset = () => {
    const presetToRemove = attachedPreset;
    setAttachedPreset(null);
    if (!presetToRemove) return;

    if (
      presetToRemove.checkpointName &&
      attachedCheckpoint &&
      normalizeLoraKey(presetToRemove.checkpointName) === normalizeLoraKey(attachedCheckpoint)
    ) {
      setAttachedCheckpoint(null);
    }

    const presetKeys = new Set(presetToRemove.items.map((it) => normalizeLoraKey(it.loraName)));
    const charKeys = new Set(
      attachedCharacters.flatMap((ch) => ch.loras.map((cl) => normalizeLoraKey(cl.loraName)))
    );

    setAttachedLoras((prev) =>
      prev.filter((al) => {
        const k = normalizeLoraKey(al.loraName);
        if (charKeys.has(k)) return true;
        return !presetKeys.has(k);
      })
    );
  };

  const handleRemoveCheckpoint = () => {
    setAttachedCheckpoint(null);
  };

  const handleRemoveStackTarget = () => {
    setActiveSeriesId(null);
    setBranchFromImageId(null);
    setStackSourceLabel(null);
    // Demote cancelled stack target to a single-image Inspo pill when available
    if (fallbackInspirationImage) {
      setInspirationImage(fallbackInspirationImage);
      setFallbackInspirationImage(null);
    }
  };

  const handleRemoveInspiration = () => {
    setInspirationImage(null);
    setFallbackInspirationImage(null);
  };

  const handleRemoveCharacter = (characterId: number) => {
    const charToRemove = attachedCharacters.find((c) => c.id === characterId);
    if (!charToRemove) return;

    const remainingCharacters = attachedCharacters.filter((c) => c.id !== characterId);
    setAttachedCharacters(remainingCharacters);
    setCharacterLoraStrengths((prev) => {
      const next = { ...prev };
      delete next[characterId];
      return next;
    });

    const remainingCharKeys = new Set(
      remainingCharacters.flatMap((c) => c.loras.map((cl) => normalizeLoraKey(cl.loraName)))
    );
    const removedKeys = new Set(
      charToRemove.loras
        .map((cl) => normalizeLoraKey(cl.loraName))
        .filter((k) => !remainingCharKeys.has(k))
    );

    if (removedKeys.size > 0) {
      setRemovedLoraKeys((prev) => {
        const next = new Set(prev);
        removedKeys.forEach((k) => next.add(k));
        return next;
      });
    }

    setAttachedLoras((prev) =>
      prev.filter((al) => {
        const key = normalizeLoraKey(al.loraName);
        if (remainingCharKeys.has(key)) return true;
        if (removedKeys.has(key) || isCharacterLora(al.loraName, charToRemove, loras)) {
          return false;
        }
        return remainingCharacters.length > 0 || al.showPill !== false;
      })
    );
  };

  const handleRemoveLora = (loraName: string) => {
    const keyToRemove = normalizeLoraKey(loraName);
    const nextRemoved = new Set(removedLoraKeys);
    nextRemoved.add(keyToRemove);
    setRemovedLoraKeys(nextRemoved);

    setAttachedLoras((prev) => {
      const remaining = prev.filter((l) => normalizeLoraKey(l.loraName) !== keyToRemove);
      if (attachedCharacters.length === 0 && !remaining.some((l) => l.showPill !== false)) {
        return [];
      }
      return remaining;
    });

    if (agentEnabled) {
      setChatMessages((prev) => patchLastAssistantExclusions(prev, Array.from(nextRemoved)));
    }
  };

  const handleUpdateLoraStrength = (loraName: string, nextStrength: number) => {
    if (!Number.isFinite(nextStrength)) return;
    const clamped = clampLoraStrength(nextStrength);
    const targetKey = normalizeLoraKey(loraName);

    const matchingCharIds = attachedCharacters
      .filter((ch) => ch.loras.some((cl) => normalizeLoraKey(cl.loraName) === targetKey))
      .map((ch) => ch.id);
    if (matchingCharIds.length > 0) {
      setCharacterLoraStrengths((prev) => {
        const next = { ...prev };
        for (const cid of matchingCharIds) next[cid] = clamped;
        return next;
      });
    }

    setAttachedLoras((prev) =>
      prev.map((al) =>
        normalizeLoraKey(al.loraName) === targetKey
          ? { ...al, modelStrength: clamped, clipStrength: clamped }
          : al
      )
    );
  };

  const handleUpdateCharacterStrength = (characterId: number, nextStrength: number) => {
    const targetChar = attachedCharacters.find((c) => c.id === characterId);
    if (!Number.isFinite(nextStrength) || !targetChar) return;
    const clamped = clampLoraStrength(nextStrength);
    setCharacterLoraStrengths((prev) => ({ ...prev, [characterId]: clamped }));

    const charKeys = new Set(targetChar.loras.map((cl) => normalizeLoraKey(cl.loraName)));
    setAttachedLoras((prev) => {
      if (!prev.some((al) => charKeys.has(normalizeLoraKey(al.loraName)))) return prev;
      return prev.map((al) =>
        charKeys.has(normalizeLoraKey(al.loraName))
          ? { ...al, modelStrength: clamped, clipStrength: clamped }
          : al
      );
    });
  };

  return {
    resolveActiveLoraStack,
    applyPreset,
    handleRemoveCharacter,
    handleRemovePreset,
    handleRemoveCheckpoint,
    handleRemoveStackTarget,
    handleRemoveInspiration,
    handleRemoveLora,
    handleUpdateLoraStrength,
    handleUpdateCharacterStrength,
  };
}
