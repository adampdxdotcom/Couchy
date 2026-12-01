import type {
  CharacterProfile,
  GenerationLoraSelection,
  LoraExplorerItem,
  LoraPreset,
  QuickGenChatMessage,
} from '../../shared/types.ts';
import {
  MAX_SYSTEM_LORAS,
  getCleanLoraLabel,
  normalizeLoraKey,
  type QuickGenPrefill,
} from './quickGenUtils.ts';

/**
 * Resolves the active ordered LoRA stack and deduplicated comma-separated trigger words
 * from up to 2 attached Characters, pilled LoRAs, explorer defaults, and removed keys.
 */
export function resolveActiveLoraStackData(params: {
  attachedCharacters: CharacterProfile[];
  attachedLoras: GenerationLoraSelection[];
  removedLoraKeys: ReadonlySet<string>;
  characterLoraStrengths: Record<number, number>;
  loras: LoraExplorerItem[];
}): { selectedLoras: GenerationLoraSelection[]; triggerWord: string } {
  const {
    attachedCharacters,
    attachedLoras,
    removedLoraKeys,
    characterLoraStrengths,
    loras,
  } = params;

  const selectedLoras: GenerationLoraSelection[] = [];
  const seenSelectedKeys = new Set<string>();
  const activeCharLoraRecords: Array<{ triggerWord?: string | null }> = [];

  for (const char of attachedCharacters) {
    const fallbackStrength = characterLoraStrengths[char.id] ?? 1.0;
    for (const l of char.loras) {
      const key = normalizeLoraKey(l.loraName);
      if (!key || removedLoraKeys.has(key) || seenSelectedKeys.has(key)) continue;
      if (selectedLoras.length >= MAX_SYSTEM_LORAS) break;
      seenSelectedKeys.add(key);
      activeCharLoraRecords.push(l);

      const matchingAttached = attachedLoras.find(
        (al) => normalizeLoraKey(al.loraName) === key
      );
      const resolvedModelStrength = matchingAttached
        ? matchingAttached.modelStrength
        : fallbackStrength;
      const resolvedClipStrength = matchingAttached
        ? matchingAttached.clipStrength
        : fallbackStrength;

      selectedLoras.push({
        loraName: l.loraName,
        modelStrength: resolvedModelStrength,
        clipStrength: resolvedClipStrength,
        triggerWord: l.triggerWord || '',
        appearanceLabel: l.appearanceLabel || '',
      });
    }
  }

  for (const al of attachedLoras) {
    if (selectedLoras.length >= MAX_SYSTEM_LORAS) break;
    const alKey = normalizeLoraKey(al.loraName);
    if (!alKey || removedLoraKeys.has(alKey) || seenSelectedKeys.has(alKey)) continue;
    seenSelectedKeys.add(alKey);
    const matchedExplorer = loras.find(
      (l) => normalizeLoraKey(l.filename) === alKey || normalizeLoraKey(l.name) === alKey
    );
    selectedLoras.push({
      ...al,
      triggerWord: al.triggerWord?.trim() || matchedExplorer?.triggerWord?.trim() || '',
    });
  }

  // Join unique trigger tokens (character triggers first, then active pilled LoRAs)
  const triggerTokens: string[] = [];
  const seenTokens = new Set<string>();
  const appendTriggerTokens = (raw?: string | null) => {
    if (!raw) return;
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      const lower = trimmed.toLowerCase();
      if (trimmed && !seenTokens.has(lower)) {
        seenTokens.add(lower);
        triggerTokens.push(trimmed);
      }
    }
  };

  for (const cl of activeCharLoraRecords) {
    appendTriggerTokens(cl.triggerWord);
  }
  for (const sl of selectedLoras) {
    appendTriggerTokens(sl.triggerWord);
  }

  return { selectedLoras, triggerWord: triggerTokens.join(', ') };
}

/**
 * Hydrates reused LoRA selections and per-character strengths from a QuickGen prefill payload.
 */
export function buildReusedLoraSelections(params: {
  prefillLoras: NonNullable<QuickGenPrefill['loras']>;
  prefillCharacters?: CharacterProfile[];
  excludedKeySet: ReadonlySet<string>;
  loras: LoraExplorerItem[];
}): {
  reusedSelections: GenerationLoraSelection[];
  characterStrengths: Record<number, number>;
} {
  const { prefillLoras, prefillCharacters = [], excludedKeySet, loras } = params;
  const reusedSelections: GenerationLoraSelection[] = [];
  const seenLoraNames = new Set<string>();
  const prefillCharLoraKeys = new Set<string>();
  for (const ch of prefillCharacters) {
    for (const cl of ch.loras) {
      prefillCharLoraKeys.add(normalizeLoraKey(cl.loraName));
    }
  }

  for (const imgLora of prefillLoras) {
    const rawKey = normalizeLoraKey(imgLora.loraName);
    if (!rawKey || seenLoraNames.has(rawKey)) continue;
    seenLoraNames.add(rawKey);

    const cleanBase = imgLora.loraName.replace(/\.(safetensors|pt|ckpt)$/i, '').toLowerCase();
    const matchedExplorerLora = loras.find(
      (l) =>
        l.filename.toLowerCase() === imgLora.loraName.toLowerCase() ||
        l.name.toLowerCase() === cleanBase
    );

    const prefillExtra = imgLora as {
      triggerWord?: string;
      nickname?: string;
      showPill?: boolean;
      isCharacterPill?: boolean;
      portraitThumbnailUrl?: string | null;
      portraitCrop?: CharacterProfile['portraitCrop'];
    };

    const belongsToAttachedChar = prefillCharLoraKeys.has(rawKey);

    reusedSelections.push({
      loraName: matchedExplorerLora?.filename || imgLora.loraName,
      modelStrength: Number(
        imgLora.modelStrength ?? matchedExplorerLora?.defaultModelStrength ?? 1.0
      ),
      clipStrength: Number(
        imgLora.clipStrength ?? matchedExplorerLora?.defaultClipStrength ?? 1.0
      ),
      triggerWord: prefillExtra.triggerWord || matchedExplorerLora?.triggerWord || '',
      nickname:
        prefillExtra.nickname ||
        getCleanLoraLabel(matchedExplorerLora || { loraName: imgLora.loraName }),
      showPill: belongsToAttachedChar
        ? false
        : prefillExtra.showPill !== undefined
        ? Boolean(prefillExtra.showPill)
        : Boolean(matchedExplorerLora?.mentionEnabled),
      isCharacterPill: prefillExtra.isCharacterPill,
      portraitThumbnailUrl: prefillExtra.portraitThumbnailUrl,
      portraitCrop: prefillExtra.portraitCrop,
    });
  }

  const characterStrengths: Record<number, number> = {};
  for (const ch of prefillCharacters) {
    const charLoraKeys = new Set(
      ch.loras
        .map((cl) => normalizeLoraKey(cl.loraName))
        .filter((k) => !excludedKeySet.has(k))
    );
    const matchedCharReused = reusedSelections.find((rs) =>
      charLoraKeys.has(normalizeLoraKey(rs.loraName))
    );
    characterStrengths[ch.id] = matchedCharReused ? matchedCharReused.modelStrength : 1.0;
  }

  return { reusedSelections, characterStrengths };
}

/**
 * Merges a preset's LoRAs onto existing Quick Gen LoRA pills, replacing previous preset pills
 * while preserving attached characters' LoRAs, manual pills, and the 5-LoRA system cap.
 */
export function mergePresetLoras(params: {
  prevLoras: GenerationLoraSelection[];
  preset: LoraPreset;
  prevPreset: LoraPreset | null;
  attachedCharacters: CharacterProfile[];
  removedLoraKeys: ReadonlySet<string>;
  respectRemovedKeys: boolean;
  loras: LoraExplorerItem[];
}): {
  nextLoras: GenerationLoraSelection[];
  matchedCharacterStrengths: Record<number, number>;
  truncatedCount: number;
} {
  const {
    prevLoras,
    preset,
    prevPreset,
    attachedCharacters,
    removedLoraKeys,
    respectRemovedKeys,
    loras,
  } = params;

  const charLoraKeyToCharIds = new Map<string, number[]>();
  const activeCharLoraKeySet = new Set<string>();
  for (const ch of attachedCharacters) {
    for (const cl of ch.loras) {
      const key = normalizeLoraKey(cl.loraName);
      if (!key) continue;
      const list = charLoraKeyToCharIds.get(key) || [];
      if (!list.includes(ch.id)) list.push(ch.id);
      charLoraKeyToCharIds.set(key, list);
      if (!removedLoraKeys.has(key)) {
        activeCharLoraKeySet.add(key);
      }
    }
  }
  const activeCharLoraCount = activeCharLoraKeySet.size;
  const prevPresetKeys = new Set(
    (prevPreset?.items || []).map((it) => normalizeLoraKey(it.loraName))
  );

  // Keep character LoRAs + manual pills not introduced solely by the previous preset
  const nextList = prevLoras.filter((al) => {
    const k = normalizeLoraKey(al.loraName);
    if (charLoraKeyToCharIds.has(k)) return true;
    return !prevPresetKeys.has(k);
  });

  const countActiveNonChar = () =>
    nextList.filter((al) => !charLoraKeyToCharIds.has(normalizeLoraKey(al.loraName))).length;

  let truncatedCount = 0;
  const matchedCharacterStrengths: Record<number, number> = {};

  for (const item of preset.items) {
    const itemKey = normalizeLoraKey(item.loraName);
    if (respectRemovedKeys && removedLoraKeys.has(itemKey)) continue;

    const matchedExplorer = loras.find(
      (l) => normalizeLoraKey(l.filename) === itemKey || normalizeLoraKey(l.name) === itemKey
    );
    const matchedCharIds = charLoraKeyToCharIds.get(itemKey) || [];
    const belongsToChar = matchedCharIds.length > 0;
    const resolvedLabel = getCleanLoraLabel(
      matchedExplorer || { name: item.displayName, loraName: item.loraName }
    );
    const resolvedTrigger = matchedExplorer?.triggerWord || item.triggerWord || '';

    const existingIdx = nextList.findIndex((al) => normalizeLoraKey(al.loraName) === itemKey);
    if (existingIdx >= 0) {
      nextList[existingIdx] = {
        ...nextList[existingIdx],
        loraName: matchedExplorer?.filename || item.loraName,
        modelStrength: item.modelStrength,
        clipStrength: item.clipStrength,
        triggerWord: resolvedTrigger || nextList[existingIdx].triggerWord || '',
        nickname: resolvedLabel,
        showPill: belongsToChar ? false : true,
      };
      for (const cid of matchedCharIds) {
        matchedCharacterStrengths[cid] = item.modelStrength;
      }
      continue;
    }

    if (!belongsToChar && activeCharLoraCount + countActiveNonChar() >= MAX_SYSTEM_LORAS) {
      truncatedCount += 1;
      continue;
    }

    nextList.push({
      loraName: matchedExplorer?.filename || item.loraName,
      modelStrength: item.modelStrength,
      clipStrength: item.clipStrength,
      triggerWord: resolvedTrigger,
      nickname: resolvedLabel,
      showPill: !belongsToChar,
    });
    for (const cid of matchedCharIds) {
      matchedCharacterStrengths[cid] = item.modelStrength;
    }
  }

  return { nextLoras: nextList, matchedCharacterStrengths, truncatedCount };
}

/** Clamps a Quick Gen LoRA strength multiplier to [-10.0, 10.0] rounded to 2 decimals. */
export function clampLoraStrength(value: number): number {
  return Math.max(-10.0, Math.min(10.0, Math.round(value * 100) / 100));
}

/**
 * Stamps the latest assistant chat message with the active excluded LoRA list so
 * stack re-opening preserves which character/preset LoRAs the user manually removed.
 */
export function patchLastAssistantExclusions(
  chatMessages: QuickGenChatMessage[],
  excludedLoras: string[]
): QuickGenChatMessage[] {
  if (chatMessages.length === 0) return chatMessages;
  const lastAssistantIdx = [...chatMessages].reverse().findIndex((m) => m.role === 'assistant');
  if (lastAssistantIdx < 0) return chatMessages;
  const actualIdx = chatMessages.length - 1 - lastAssistantIdx;
  const nextExcluded = excludedLoras.length > 0 ? excludedLoras : undefined;
  return chatMessages.map((m, idx) =>
    idx === actualIdx ? { ...m, excludedLoras: nextExcluded } : m
  );
}
