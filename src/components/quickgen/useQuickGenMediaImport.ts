import React, { useState } from 'react';
import { api } from '../../api/client.ts';
import type {
  CharacterProfile,
  GenerationLoraSelection,
  LoraExplorerItem,
} from '../../shared/types.ts';
import { resolveClosestAspectRatio } from '../../shared/utils.ts';
import {
  MAX_SYSTEM_LORAS,
  downscaleImageFileTo1Mp,
  getCleanLoraLabel,
  normalizeLoraKey,
} from './quickGenUtils.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

interface UseQuickGenMediaImportParams {
  loras: LoraExplorerItem[];
  lmStudioOnline: boolean;
  isQuickGenEmpty: boolean;
  prompt: string;
  attachedCharacters: CharacterProfile[];
  attachedLoras: GenerationLoraSelection[];
  onPushToast: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  focusInputAtEnd: (delayMs?: number, moveToEnd?: boolean) => void;
  pulseHighlight: (durationMs?: number) => void;
  setPrompt: React.Dispatch<React.SetStateAction<string>>;
  setIsMinimized: React.Dispatch<React.SetStateAction<boolean>>;
  setUploadedInspiration: (filename: string | null, sourceUrl?: string | null) => void;
  setAspectRatio: React.Dispatch<React.SetStateAction<string>>;
  setAttachedCharacters: React.Dispatch<React.SetStateAction<CharacterProfile[]>>;
  setCharacterLoraStrengths: React.Dispatch<React.SetStateAction<Record<number, number>>>;
  setAttachedCheckpoint: React.Dispatch<React.SetStateAction<string | null>>;
  setAttachedLoras: React.Dispatch<React.SetStateAction<GenerationLoraSelection[]>>;
  setRemovedLoraKeys: React.Dispatch<React.SetStateAction<Set<string>>>;
}

/**
 * Handles Quick Gen image-to-prompt interrogation (with optional face-recognition character matching)
 * and Civitai image/post URL importing.
 */
export function useQuickGenMediaImport({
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
}: UseQuickGenMediaImportParams) {
  const [isInterrogating, setIsInterrogating] = useState(false);
  const [isImportingCivitai, setIsImportingCivitai] = useState(false);
  const [isMatchingFace, setIsMatchingFace] = useState(false);
  const [modelMatchEnabled, setModelMatchEnabled] = useState<boolean>(() => {
    try {
      return (
        typeof window !== 'undefined' &&
        localStorage.getItem('couchy_quickgen_model_match') === '1'
      );
    } catch {
      return false;
    }
  });

  const toggleModelMatch = () => {
    setModelMatchEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('couchy_quickgen_model_match', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const handleInterrogateImageFile = async (file: File) => {
    if (!lmStudioOnline) {
      onPushToast('Local LLM is offline — start your Local LLM server to interrogate images.', 'warning');
      return;
    }
    if (!file.type.startsWith('image/')) {
      onPushToast('Please select or drop a valid image file.', 'warning');
      return;
    }
    if (isInterrogating) return;

    setIsInterrogating(true);
    setIsMinimized(false);
    setUploadedInspiration(null);
    try {
      const { dataUrl, width, height } = await downscaleImageFileTo1Mp(file);
      const matchedRatio = resolveClosestAspectRatio(width, height);
      setAspectRatio(matchedRatio);

      // When Model Match mode is on and no subject is attached yet, scan faces and attach closest match first
      let effectiveCharacters: CharacterProfile[] = attachedCharacters;
      let matchedFaceInfo: { name: string; similarity: number } | null = null;

      if (modelMatchEnabled && attachedCharacters.length === 0) {
        setIsMatchingFace(true);
        try {
          const matchRes = await api.matchCharacterFace({ imageBase64DataUrl: dataUrl });
          if (matchRes.matched && matchRes.character) {
            effectiveCharacters = [matchRes.character];
            const matchedCharKeys = new Set(
              matchRes.character.loras.map((cl) => normalizeLoraKey(cl.loraName))
            );
            const preExistingCharLora = attachedLoras.find((al) =>
              matchedCharKeys.has(normalizeLoraKey(al.loraName))
            );
            setAttachedCharacters([matchRes.character]);
            setCharacterLoraStrengths({
              [matchRes.character.id]: preExistingCharLora ? preExistingCharLora.modelStrength : 1.0,
            });
            setAttachedLoras((prev) =>
              prev.map((al) =>
                matchedCharKeys.has(normalizeLoraKey(al.loraName))
                  ? { ...al, showPill: false }
                  : al
              )
            );
            setRemovedLoraKeys((prev) => {
              const next = new Set(prev);
              for (const cl of matchRes.character!.loras) {
                next.delete(normalizeLoraKey(cl.loraName));
              }
              return next;
            });
            matchedFaceInfo = {
              name: matchRes.character.name,
              similarity: matchRes.similarity ?? 0,
            };
          } else if (matchRes.indexedCharactersCount === 0) {
            onPushToast('Model Match: No character portraits indexed yet.', 'info');
          } else if (matchRes.facesDetected === 0) {
            onPushToast('Model Match: No face detected in uploaded image.', 'info');
          } else if (matchRes.bestCandidate) {
            onPushToast(
              `Model Match: No close match (closest: ${matchRes.bestCandidate.characterName} at ${Math.round(
                matchRes.bestCandidate.similarity * 100
              )}%).`,
              'info'
            );
          }
        } catch (matchErr: unknown) {
          onPushToast(
            `Model Match skipped (${getErrorMessage(matchErr, 'face scan unavailable')}).`,
            'warning'
          );
        } finally {
          setIsMatchingFace(false);
        }
      }

      const existingHint = prompt.trim();
      const res = await api.interrogateImage({
        imageBase64DataUrl: dataUrl,
        characterName: effectiveCharacters[0]?.name,
        characterNames:
          effectiveCharacters.length > 0 ? effectiveCharacters.map((c) => c.name) : undefined,
        userHint: existingHint || undefined,
      });

      if (res.savedFilename) {
        setUploadedInspiration(res.savedFilename);
      }

      if (res.prompt) {
        setPrompt(res.prompt);
        pulseHighlight(1200);
        const modeLabel = res.pipelineUsed === 'vision' ? 'Vision Model' : 'WD14 + LLM';
        const prefix = matchedFaceInfo
          ? `Matched ${matchedFaceInfo.name} (${Math.round(matchedFaceInfo.similarity * 100)}%) · `
          : '';
        onPushToast(`${prefix}Interrogated image via ${modeLabel} (${matchedRatio})`, 'success');
        focusInputAtEnd(50, false);
      }
    } catch (err: unknown) {
      onPushToast(getErrorMessage(err, 'Failed to interrogate uploaded image.'), 'error');
    } finally {
      setIsMatchingFace(false);
      setIsInterrogating(false);
    }
  };

  /**
   * Imports prompt, aspect ratio, 1MP inspiration image, and locally available Base Model / LoRAs
   * from a Civitai image URL. Only runs when Quick Gen is empty.
   */
  const handleImportCivitaiUrl = async (rawUrl: string) => {
    if (isImportingCivitai || isInterrogating) return;
    if (!isQuickGenEmpty) {
      onPushToast('Clear Quick Gen first to import a Civitai image URL.', 'info');
      return;
    }

    setIsImportingCivitai(true);
    setIsMinimized(false);
    setUploadedInspiration(null);
    try {
      const res = await api.importCivitaiImageUrl(rawUrl);
      const hasAnyPayload =
        Boolean(res.prompt) ||
        Boolean(res.checkpointName) ||
        res.loras.length > 0 ||
        Boolean(res.inspirationFilename);

      if (!hasAnyPayload) {
        onPushToast(
          'No usable prompt metadata or installed models were found for that Civitai URL.',
          'warning'
        );
        return;
      }

      if (res.inspirationFilename) {
        setUploadedInspiration(res.inspirationFilename, res.sourceUrl ?? null);
      }
      if (res.prompt) setPrompt(res.prompt);
      if (res.aspectRatio) setAspectRatio(res.aspectRatio);
      if (res.checkpointName) setAttachedCheckpoint(res.checkpointName);

      if (res.loras.length > 0) {
        const mappedLoras: GenerationLoraSelection[] = res.loras
          .slice(0, MAX_SYSTEM_LORAS)
          .map((item) => {
            const key = normalizeLoraKey(item.loraName);
            const matchedExplorer = loras.find(
              (l) => normalizeLoraKey(l.filename) === key || normalizeLoraKey(l.name) === key
            );
            return {
              loraName: matchedExplorer?.filename || item.loraName,
              modelStrength: item.modelStrength,
              clipStrength: item.clipStrength,
              triggerWord: item.triggerWord || matchedExplorer?.triggerWord || '',
              nickname:
                item.nickname ||
                getCleanLoraLabel(matchedExplorer || { loraName: item.loraName }),
              showPill: true,
            };
          });
        setAttachedLoras(mappedLoras);
        setRemovedLoraKeys(new Set());
      }

      pulseHighlight(1400);
      focusInputAtEnd(60, true);

      const importedParts: string[] = [];
      if (res.inspirationFilename) importedParts.push('1MP photo');
      if (res.prompt) importedParts.push('prompt');
      if (res.checkpointName) importedParts.push('base model');
      if (res.loras.length > 0) {
        importedParts.push(`${res.loras.length} LoRA${res.loras.length === 1 ? '' : 's'}`);
      }
      if (res.aspectRatio) importedParts.push(res.aspectRatio.split(' ')[0]);

      const skippedCount = res.skippedLoras.length + (res.skippedCheckpoint ? 1 : 0);
      const omittedParts: string[] = [];
      if (!res.prompt) omittedParts.push('prompt unavailable');
      if (skippedCount > 0) {
        omittedParts.push(`${skippedCount} unavailable model${skippedCount === 1 ? '' : 's'} omitted`);
      }

      const suffix = omittedParts.length > 0 ? ` (${omittedParts.join('; ')})` : '';
      onPushToast(`Imported Civitai ${importedParts.join(' · ')}${suffix}`, 'success');
    } catch (err: unknown) {
      onPushToast(getErrorMessage(err, 'Failed to read Civitai image URL.'), 'warning');
    } finally {
      setIsImportingCivitai(false);
    }
  };

  return {
    isInterrogating,
    isImportingCivitai,
    isMatchingFace,
    modelMatchEnabled,
    toggleModelMatch,
    handleInterrogateImageFile,
    handleImportCivitaiUrl,
  };
}
