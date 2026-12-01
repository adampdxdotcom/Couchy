import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_PILL_TYPE_SETTINGS } from '../../shared/pillSettings.ts';
import type {
  CharacterProfile,
  GenerationLoraSelection,
  LoraExplorerItem,
  LoraPreset,
  ModelInventoryItem,
  PillTypeSettings,
} from '../../shared/types.ts';
import {
  MAX_ATTACHED_CHARACTERS,
  buildMentionEntries,
  getCleanLoraLabel,
  getCleanModelMentionLabel,
  normalizeLoraKey,
  type MentionEntry,
  type MentionTab,
} from './quickGenUtils.ts';

interface UseQuickGenMentionsParams {
  characters: CharacterProfile[];
  loras: LoraExplorerItem[];
  models?: ModelInventoryItem[];
  presets?: LoraPreset[];
  prompt: string;
  setPrompt: React.Dispatch<React.SetStateAction<string>>;
  attachedCharacters: CharacterProfile[];
  setAttachedCharacters: React.Dispatch<React.SetStateAction<CharacterProfile[]>>;
  setCharacterLoraStrengths: React.Dispatch<React.SetStateAction<Record<number, number>>>;
  setAttachedCheckpoint: React.Dispatch<React.SetStateAction<string | null>>;
  setAttachedLoras: React.Dispatch<React.SetStateAction<GenerationLoraSelection[]>>;
  setRemovedLoraKeys: React.Dispatch<React.SetStateAction<Set<string>>>;
  onApplyPreset: (preset: LoraPreset) => void;
  onPushToast?: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  setShowSettingsMenu: React.Dispatch<React.SetStateAction<boolean>>;
  pillTypeSettings?: PillTypeSettings;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}

/**
 * Manages @character / @lora mention autocomplete state, keyboard navigation, and selection insertion.
 */
export function useQuickGenMentions({
  characters,
  loras,
  models = [],
  presets = [],
  prompt,
  setPrompt,
  attachedCharacters,
  setAttachedCharacters,
  setCharacterLoraStrengths,
  setAttachedCheckpoint,
  setAttachedLoras,
  setRemovedLoraKeys,
  onApplyPreset,
  onPushToast,
  setShowSettingsMenu,
  pillTypeSettings = DEFAULT_PILL_TYPE_SETTINGS,
  inputRef,
}: UseQuickGenMentionsParams) {
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionTab, setMentionTab] = useState<MentionTab>('all');
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionTriggerRange, setMentionTriggerRange] = useState<{
    start: number;
    end: number;
  } | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const focusTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
    };
  }, []);

  const { mentionEntries, mentionCounts } = useMemo(
    () =>
      buildMentionEntries({
        characters,
        loras,
        models,
        presets,
        query: mentionQuery,
        tab: mentionTab,
      }),
    [characters, loras, models, presets, mentionQuery, mentionTab]
  );

  useEffect(() => {
    if (activeIndex >= mentionEntries.length) {
      setActiveIndex(0);
    }
  }, [mentionEntries.length, activeIndex]);

  const highlightedEntry = mentionEntries[activeIndex] || mentionEntries[0] || null;

  const resetMentions = () => {
    setMentionOpen(false);
    setMentionTriggerRange(null);
    setMentionQuery('');
  };

  const handlePromptChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setPrompt(val);

    const cursor = e.target.selectionStart ?? val.length;
    const beforeCursor = val.slice(0, cursor);
    const match = beforeCursor.match(/(?:^|\s)@([^\s@]*)$/);

    if (match) {
      const queryText = match[1] || '';
      const atStart = cursor - queryText.length - 1;
      setMentionQuery(queryText);
      setMentionTriggerRange({ start: atStart, end: cursor });
      setMentionOpen(true);
      setShowSettingsMenu(false);
      setActiveIndex(0);
    } else if (mentionTriggerRange) {
      setMentionOpen(false);
      setMentionTriggerRange(null);
    }
  };

  const applyMentionPromptUpdate = (mentionName: string, insertName: boolean): string => {
    if (mentionTriggerRange) {
      const before = prompt.slice(0, mentionTriggerRange.start);
      const after = prompt.slice(mentionTriggerRange.end);
      if (insertName && mentionName) {
        const needsTrailingSpace = after.length === 0 || !after.startsWith(' ');
        return `${before}${mentionName}${needsTrailingSpace ? ' ' : ''}${after}`;
      }
      const cleanBefore = before.endsWith(' ') ? before : before ? `${before} ` : '';
      const cleanAfter = after.startsWith(' ') ? after.slice(1) : after;
      return `${cleanBefore}${cleanAfter}`.trim();
    }

    if (insertName && mentionName) {
      const trimmed = prompt.trim();
      if (!trimmed.toLowerCase().includes(mentionName.toLowerCase())) {
        return trimmed ? `${mentionName} ${trimmed}` : `${mentionName} `;
      }
    }
    return prompt;
  };

  const handleSelectMention = (entry: MentionEntry) => {
    let nextPrompt = prompt;

    if (entry.type === 'preset' && entry.presetItem) {
      onApplyPreset(entry.presetItem);
      nextPrompt = applyMentionPromptUpdate('', false);
    } else if (entry.type === 'lora' && entry.loraItem) {
      const lora = entry.loraItem;
      const cleanLabel = getCleanLoraLabel(lora);
      const loraKey = normalizeLoraKey(lora.filename);
      const belongsToAttachedChar = attachedCharacters.some((ch) =>
        ch.loras.some((cl) => normalizeLoraKey(cl.loraName) === loraKey)
      );
      setRemovedLoraKeys((prev) => {
        if (!prev.has(loraKey)) return prev;
        const next = new Set(prev);
        next.delete(loraKey);
        return next;
      });
      setAttachedLoras((prev) => {
        const existingIdx = prev.findIndex((al) => normalizeLoraKey(al.loraName) === loraKey);
        if (existingIdx >= 0) {
          const updated = [...prev];
          updated[existingIdx] = {
            ...updated[existingIdx],
            nickname: cleanLabel,
            triggerWord: lora.triggerWord || updated[existingIdx].triggerWord || '',
            showPill: belongsToAttachedChar ? false : true,
          };
          return updated;
        }
        return [
          ...prev,
          {
            loraName: lora.filename,
            modelStrength: lora.defaultModelStrength ?? 1.0,
            clipStrength: lora.defaultClipStrength ?? 1.0,
            triggerWord: lora.triggerWord || '',
            nickname: cleanLabel,
            showPill: !belongsToAttachedChar,
          },
        ];
      });

      nextPrompt = applyMentionPromptUpdate(
        cleanLabel,
        pillTypeSettings.lora.insertMentionName
      );
    } else if (entry.type === 'model' && entry.modelItem) {
      setAttachedCheckpoint(entry.modelItem.filename);
      const modelLabel = getCleanModelMentionLabel(entry.modelItem);
      nextPrompt = applyMentionPromptUpdate(
        modelLabel,
        pillTypeSettings.baseModel.insertMentionName
      );
    } else if (entry.character) {
      const char = entry.character;
      const alreadyAttached = attachedCharacters.some((c) => c.id === char.id);
      if (!alreadyAttached && attachedCharacters.length >= MAX_ATTACHED_CHARACTERS) {
        onPushToast?.(
          `Up to ${MAX_ATTACHED_CHARACTERS} characters can be attached at once. Remove one to add another.`,
          'warning'
        );
        nextPrompt = applyMentionPromptUpdate('', false);
      } else {
        const charKeys = new Set(char.loras.map((cl) => normalizeLoraKey(cl.loraName)));
        if (!alreadyAttached) {
          setAttachedCharacters((prev) =>
            prev.some((c) => c.id === char.id) || prev.length >= MAX_ATTACHED_CHARACTERS
              ? prev
              : [...prev, char]
          );
        }
        setAttachedLoras((prev) => {
          const preExisting = prev.find((al) => charKeys.has(normalizeLoraKey(al.loraName)));
          setCharacterLoraStrengths((prevStrengths) => ({
            ...prevStrengths,
            [char.id]: preExisting
              ? preExisting.modelStrength
              : prevStrengths[char.id] ?? 1.0,
          }));
          return prev.map((al) =>
            charKeys.has(normalizeLoraKey(al.loraName)) ? { ...al, showPill: false } : al
          );
        });
        setRemovedLoraKeys((prev) => {
          const next = new Set(prev);
          for (const cl of char.loras) {
            next.delete(normalizeLoraKey(cl.loraName));
          }
          return next;
        });

        nextPrompt = applyMentionPromptUpdate(
          char.name,
          pillTypeSettings.character.insertMentionName
        );
      }
    }

    setPrompt(nextPrompt);
    resetMentions();

    if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
    focusTimerRef.current = window.setTimeout(() => {
      inputRef.current?.focus({ preventScroll: true });
    }, 10);
  };

  /** Handles keyboard navigation inside the mention popover. Returns true if the key was handled. */
  const handleMentionKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!mentionOpen || mentionEntries.length === 0) return false;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % mentionEntries.length);
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + mentionEntries.length) % mentionEntries.length);
      return true;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      if (highlightedEntry) handleSelectMention(highlightedEntry);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setMentionOpen(false);
      return true;
    }
    return false;
  };

  return {
    mentionOpen,
    setMentionOpen,
    mentionTab,
    setMentionTab,
    mentionQuery,
    setMentionQuery,
    setMentionTriggerRange,
    activeIndex,
    setActiveIndex,
    mentionEntries,
    mentionCounts,
    highlightedEntry,
    handlePromptChange,
    handleSelectMention,
    handleMentionKeyDown,
    resetMentions,
  };
}
