import React, { useEffect, useRef, useState } from 'react';
import { Bookmark, Cpu, Hash, Image as ImageIcon, Layers, X } from 'lucide-react';
import {
  DEFAULT_PILL_TYPE_SETTINGS,
  PILL_COLOR_STYLES,
  resolveLoraCategoryStyle,
  resolvePresetPillStyle,
  type PillColorStyleSet,
} from '../../shared/pillSettings.ts';
import type {
  CharacterProfile,
  GenerationLoraSelection,
  LoraCategory,
  LoraExplorerItem,
  LoraPreset,
  ModelInventoryItem,
  PillTypeSettings,
} from '../../shared/types.ts';
import { CharacterPortraitImage } from '../character/CharacterPortraitImage.tsx';
import {
  getCleanLoraLabel,
  getCleanPresetLabel,
  normalizeLoraKey,
  resolveBaseModelDisplayLabel,
  type QuickGenInspirationImage,
} from './quickGenUtils.ts';
import type { QuickGenLibraryTag } from '../../shared/quickGenTagUtils.ts';

interface QuickGenAttachmentsBarProps {
  attachedCharacters: CharacterProfile[];
  characterStrengths?: Record<number, number>;
  attachedPreset?: LoraPreset | null;
  attachedCheckpoint?: string | null;
  attachedLoras: GenerationLoraSelection[];
  attachedTags?: string[];
  availableTags?: QuickGenLibraryTag[];
  removedLoraKeys?: Set<string>;
  loras?: LoraExplorerItem[];
  models?: ModelInventoryItem[];
  pillTypeSettings?: PillTypeSettings;
  stackSourceLabel?: string | null;
  inspirationImage?: QuickGenInspirationImage | null;
  hasFallbackInspiration?: boolean;
  onRemoveCharacter: (characterId: number) => void;
  onRemovePreset?: () => void;
  onRemoveCheckpoint?: () => void;
  onRemoveStackTarget?: () => void;
  onRemoveInspiration?: () => void;
  onRemoveLora: (loraName: string) => void;
  onRemoveTag?: (tagName: string) => void;
  onUpdateLoraStrength?: (loraName: string, nextStrength: number) => void;
  onUpdateCharacterStrength?: (characterId: number, nextStrength: number) => void;
}

const MIN_STRENGTH = -10.0;
const MAX_STRENGTH = 10.0;
const STEP_STRENGTH = 0.05;
const CHARACTER_EDIT_PREFIX = '__character__:';

function clampStrength(value: number): number {
  return Math.max(MIN_STRENGTH, Math.min(MAX_STRENGTH, Math.round(value * 100) / 100));
}

function formatStrengthDigits(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Math.round(rounded * 100) % 10 !== 0 ? rounded.toFixed(2) : rounded.toFixed(1);
}

/**
 * Displays active attached character, base model, friend character, and LoRA pills
 * with inline strength editing and individual removal buttons.
 */
export const QuickGenAttachmentsBar: React.FC<QuickGenAttachmentsBarProps> = ({
  attachedCharacters,
  characterStrengths = {},
  attachedPreset = null,
  attachedCheckpoint,
  attachedLoras,
  attachedTags = [],
  availableTags = [],
  removedLoraKeys,
  loras = [],
  models = [],
  pillTypeSettings = DEFAULT_PILL_TYPE_SETTINGS,
  stackSourceLabel = null,
  inspirationImage = null,
  hasFallbackInspiration = false,
  onRemoveCharacter,
  onRemovePreset,
  onRemoveCheckpoint,
  onRemoveStackTarget,
  onRemoveInspiration,
  onRemoveLora,
  onRemoveTag,
  onUpdateLoraStrength,
  onUpdateCharacterStrength,
}) => {
  const charStyle = PILL_COLOR_STYLES[pillTypeSettings.character.color];
  const baseModelStyle = PILL_COLOR_STYLES[pillTypeSettings.baseModel.color];
  const presetStyle = attachedPreset ? resolvePresetPillStyle(attachedPreset.pillColor) : null;
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftValue, setDraftValue] = useState('');
  const editInputRef = useRef<HTMLInputElement | null>(null);

  const attachedCharLoraKeys = new Set(
    attachedCharacters.flatMap((ch) => ch.loras.map((l) => normalizeLoraKey(l.loraName)))
  );
  const visibleLoras = attachedLoras.filter(
    (l) => l.showPill !== false && !attachedCharLoraKeys.has(normalizeLoraKey(l.loraName))
  );

  const resolveLoraCategory = (lora: GenerationLoraSelection): LoraCategory => {
    if (lora.isCharacterPill) return 'character';
    const key = normalizeLoraKey(lora.loraName);
    const match = loras.find(
      (l) => normalizeLoraKey(l.filename) === key || normalizeLoraKey(l.name) === key
    );
    if (match?.loraCategory) return match.loraCategory;
    if (match && match.characters.length > 0) return 'character';
    return 'unclassified';
  };

  const characterLoraItems: Array<{ lora: GenerationLoraSelection; category: LoraCategory }> = [];
  const otherLoraItems: Array<{ lora: GenerationLoraSelection; category: LoraCategory }> = [];
  for (const lora of visibleLoras) {
    const category = resolveLoraCategory(lora);
    if (lora.isCharacterPill || category === 'character') {
      characterLoraItems.push({ lora, category: 'character' });
    } else {
      otherLoraItems.push({ lora, category });
    }
  }

  const resolvedAttachedCharacters = attachedCharacters.map((char) => {
    const activeCharLoras = char.loras.filter(
      (l) => !removedLoraKeys?.has(normalizeLoraKey(l.loraName))
    );
    const hasActiveCharLora = activeCharLoras.length > 0;
    const primaryCharLoraKey = activeCharLoras[0]
      ? normalizeLoraKey(activeCharLoras[0].loraName)
      : null;
    const matchedCharAttached = primaryCharLoraKey
      ? attachedLoras.find((al) => normalizeLoraKey(al.loraName) === primaryCharLoraKey)
      : undefined;
    const resolvedStrength = matchedCharAttached
      ? matchedCharAttached.modelStrength
      : characterStrengths[char.id] ?? 1.0;
    return {
      char,
      editKey: `${CHARACTER_EDIT_PREFIX}${char.id}`,
      hasActiveCharLora,
      resolvedStrength,
    };
  });

  // Auto-focus and select digits when entering inline edit mode
  useEffect(() => {
    if (!editingKey) return;
    editInputRef.current?.focus();
    editInputRef.current?.select();
  }, [editingKey]);

  // Clear edit state if the active character or LoRA pill is removed externally
  useEffect(() => {
    if (!editingKey) return;
    if (editingKey.startsWith(CHARACTER_EDIT_PREFIX)) {
      const stillValid = resolvedAttachedCharacters.some(
        (entry) => entry.editKey === editingKey && entry.hasActiveCharLora
      );
      if (!stillValid) {
        setEditingKey(null);
      }
      return;
    }
    if (!visibleLoras.some((l) => l.loraName === editingKey)) {
      setEditingKey(null);
    }
  }, [editingKey, attachedCharacters, removedLoraKeys, visibleLoras]);

  if (
    attachedCharacters.length === 0 &&
    !attachedPreset &&
    !attachedCheckpoint &&
    visibleLoras.length === 0 &&
    attachedTags.length === 0 &&
    !stackSourceLabel &&
    !inspirationImage
  ) {
    return null;
  }

  const existingTagKeys = new Set(availableTags.map((t) => t.name.toLowerCase()));

  const startEditing = (
    editKey: string,
    currentStrength: number,
    onCommit?: (nextStrength: number) => void
  ) => {
    if (!onCommit) return;
    setEditingKey(editKey);
    setDraftValue(formatStrengthDigits(currentStrength));
  };

  const commitEdit = (onCommit?: (nextStrength: number) => void) => {
    const cleaned = draftValue.trim().replace(/x$/i, '');
    const parsed = Number(cleaned);
    if (cleaned !== '' && Number.isFinite(parsed) && onCommit) {
      onCommit(clampStrength(parsed));
    }
    setEditingKey(null);
  };

  const handleEditKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    currentStrength: number,
    onCommit?: (nextStrength: number) => void
  ) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitEdit(onCommit);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setEditingKey(null);
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const cleaned = draftValue.trim().replace(/x$/i, '');
      const base =
        cleaned !== '' && Number.isFinite(Number(cleaned)) ? Number(cleaned) : currentStrength;
      const delta = e.key === 'ArrowUp' ? STEP_STRENGTH : -STEP_STRENGTH;
      setDraftValue(formatStrengthDigits(clampStrength(base + delta)));
    }
  };

  const renderStrengthControl = (
    editKey: string,
    currentStrength: number,
    label: string,
    styleSet: PillColorStyleSet,
    onCommit?: (nextStrength: number) => void
  ) => {
    const isEditing = editingKey === editKey;

    if (isEditing) {
      return (
        <span
          className={`inline-flex items-center text-[11px] font-mono tabular-nums ${styleSet.textAccent}`}
        >
          <input
            ref={editInputRef}
            type="text"
            inputMode="decimal"
            aria-label={`Strength for ${label}`}
            value={draftValue}
            onChange={(e) => setDraftValue(e.target.value)}
            onBlur={() => commitEdit(onCommit)}
            onKeyDown={(e) => handleEditKeyDown(e, currentStrength, onCommit)}
            className={`w-14 md:w-12 rounded px-1 text-base md:text-[11px] font-mono tabular-nums text-center focus:outline-none ring-1 ${styleSet.strengthInput}`}
          />
          <span>x</span>
        </span>
      );
    }

    return (
      <button
        type="button"
        onClick={() => startEditing(editKey, currentStrength, onCommit)}
        title={`Click to adjust ${label} strength for this generation (-10.0 to +10.0)`}
        className={`text-[11px] font-mono tabular-nums ${styleSet.strengthText} ${
          onCommit ? 'cursor-text transition-colors' : ''
        }`}
      >
        {formatStrengthDigits(currentStrength)}x
      </button>
    );
  };

  return (
    <div className="mb-2 flex flex-wrap items-center gap-2">
      {stackSourceLabel && (
        <div
          className="inline-flex items-center gap-1.5 pl-2 pr-2.5 py-1 rounded-full border border-indigo-500/50 bg-indigo-950/60 text-indigo-200 text-xs shadow-sm max-w-full"
          title={
            hasFallbackInspiration
              ? "Generated photo will be added to this image's stack (click × to start a new stack using this photo as Inspo)"
              : "Generated photo will be added to this image's stack (click × to generate a standalone photo instead)"
          }
        >
          <Layers className="w-3.5 h-3.5 shrink-0 text-indigo-400" />
          <span className="font-medium truncate max-w-[200px] sm:max-w-[260px]">
            {stackSourceLabel}
          </span>
          {onRemoveStackTarget && (
            <button
              type="button"
              onClick={onRemoveStackTarget}
              className="text-indigo-300/80 hover:text-white cursor-pointer ml-0.5 shrink-0"
              title={
                hasFallbackInspiration
                  ? 'Unlink stack (keep photo as Inspo for a new stack)'
                  : 'Unlink stack (generate as a separate standalone photo)'
              }
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {!stackSourceLabel && inspirationImage && (
        <div
          className="inline-flex items-center gap-1.5 pl-1.5 pr-2.5 py-1 rounded-full border border-amber-500/45 bg-amber-950/45 text-amber-200 text-xs shadow-sm max-w-full"
          title={`Attached as Inspo (#0 of new stack)${inspirationImage.label ? `: ${inspirationImage.label}` : ''}`}
        >
          {inspirationImage.thumbnailUrl ? (
            <img
              src={inspirationImage.thumbnailUrl}
              alt="Inspo"
              className="w-4 h-4 rounded-full object-cover border border-amber-400/50 shrink-0"
            />
          ) : (
            <ImageIcon className="w-3.5 h-3.5 shrink-0 text-amber-400 ml-0.5" />
          )}
          <span className="font-medium truncate max-w-[160px] sm:max-w-[220px]">
            Inspo
            {inspirationImage.label ? ` · ${inspirationImage.label}` : ''}
          </span>
          {onRemoveInspiration && (
            <button
              type="button"
              onClick={onRemoveInspiration}
              className="text-amber-300/80 hover:text-white cursor-pointer ml-0.5 shrink-0"
              title="Remove Inspo photo (generate standalone)"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {attachedPreset && presetStyle && (
        <div
          className={`inline-flex items-center gap-1.5 pl-2 pr-2.5 py-1 rounded-full border text-xs shadow-sm max-w-full ${presetStyle.pill}`}
          title={
            attachedPreset.userDescription ||
            `Preset: ${attachedPreset.name} (${attachedPreset.items.length} LoRA(s))`
          }
        >
          <Bookmark className={`w-3.5 h-3.5 shrink-0 ${presetStyle.icon}`} />
          <span className={`font-medium truncate max-w-[180px] ${presetStyle.textLight}`}>
            {getCleanPresetLabel(attachedPreset)}
          </span>
          {onRemovePreset && (
            <button
              type="button"
              onClick={onRemovePreset}
              className={`${presetStyle.removeButton} cursor-pointer ml-0.5 shrink-0`}
              title={`Remove preset ${attachedPreset.name}`}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {resolvedAttachedCharacters.map(({ char, editKey, hasActiveCharLora, resolvedStrength }) => (
        <div
          key={char.id}
          className={`inline-flex items-center gap-2 pl-1.5 pr-2.5 py-1 rounded-full border text-xs shadow-sm ${charStyle.pill}`}
        >
          <div className="w-5 h-5 rounded-full bg-zinc-800 overflow-hidden flex items-center justify-center shrink-0">
            <CharacterPortraitImage
              src={char.portraitThumbnailUrl}
              alt={char.name}
              crop={char.portraitCrop}
              iconClassName={`w-3 h-3 ${charStyle.icon}`}
            />
          </div>
          <span className="font-medium">{char.name}</span>
          {char.loras[0]?.triggerWord && (
            <span className={`text-[11px] font-mono ${charStyle.textAccent}`}>
              ({char.loras[0].triggerWord})
            </span>
          )}
          {hasActiveCharLora &&
            renderStrengthControl(
              editKey,
              resolvedStrength,
              char.name,
              charStyle,
              onUpdateCharacterStrength
                ? (nextStrength) => onUpdateCharacterStrength(char.id, nextStrength)
                : undefined
            )}
          <button
            type="button"
            onClick={() => onRemoveCharacter(char.id)}
            className={`${charStyle.removeButton} cursor-pointer ml-0.5`}
            title={`Remove ${char.name}`}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}

      {/* Additional Character LoRAs (Friends + character-categorized LoRAs grouped next to main character) */}
      {characterLoraItems.map(({ lora, category }) => {
        const label = getCleanLoraLabel(lora);
        const pillStyle = resolveLoraCategoryStyle(category, pillTypeSettings);

        if (lora.isCharacterPill) {
          return (
            <div
              key={lora.loraName}
              className={`inline-flex items-center gap-1.5 pl-1.5 pr-2.5 py-1 rounded-full border text-xs shadow-sm ${pillStyle.pill}`}
            >
              <div className="w-5 h-5 rounded-full bg-zinc-800 overflow-hidden flex items-center justify-center shrink-0">
                <CharacterPortraitImage
                  src={lora.portraitThumbnailUrl || null}
                  alt={label}
                  crop={lora.portraitCrop}
                  iconClassName={`w-3 h-3 ${pillStyle.icon}`}
                />
              </div>
              <span className="font-medium">{label}</span>
              {lora.triggerWord && (
                <span className={`text-[11px] font-mono ${pillStyle.textAccent}`}>
                  ({lora.triggerWord})
                </span>
              )}
              {renderStrengthControl(
                lora.loraName,
                lora.modelStrength,
                label,
                pillStyle,
                onUpdateLoraStrength
                  ? (nextStrength) => onUpdateLoraStrength(lora.loraName, nextStrength)
                  : undefined
              )}
              <button
                type="button"
                onClick={() => onRemoveLora(lora.loraName)}
                className={`${pillStyle.removeButton} cursor-pointer ml-0.5`}
                title={`Remove ${label}`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        }

        return (
          <div
            key={lora.loraName}
            className={`inline-flex items-center gap-1.5 pl-2 pr-2.5 py-1 rounded-full border text-xs shadow-sm ${pillStyle.pill}`}
          >
            <Layers className={`w-3.5 h-3.5 shrink-0 ${pillStyle.icon}`} />
            <span className={`font-medium ${pillStyle.textLight}`}>{label}</span>
            {renderStrengthControl(
              lora.loraName,
              lora.modelStrength,
              label,
              pillStyle,
              onUpdateLoraStrength
                ? (nextStrength) => onUpdateLoraStrength(lora.loraName, nextStrength)
                : undefined
            )}
            <button
              type="button"
              onClick={() => onRemoveLora(lora.loraName)}
              className={`${pillStyle.removeButton} cursor-pointer ml-0.5`}
              title={`Remove ${label}`}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}

      {/* Base Model Pill */}
      {attachedCheckpoint && (
        <div
          className={`inline-flex items-center gap-1.5 pl-2 pr-2.5 py-1 rounded-full border text-xs shadow-sm max-w-full ${baseModelStyle.pill}`}
          title={`Base Model: ${attachedCheckpoint}`}
        >
          <Cpu className={`w-3.5 h-3.5 shrink-0 ${baseModelStyle.icon}`} />
          <span className={`font-medium truncate max-w-[180px] sm:max-w-[240px] ${baseModelStyle.textLight}`}>
            {resolveBaseModelDisplayLabel(attachedCheckpoint, models)}
          </span>
          {onRemoveCheckpoint && (
            <button
              type="button"
              onClick={onRemoveCheckpoint}
              className={`${baseModelStyle.removeButton} cursor-pointer ml-0.5 shrink-0`}
              title="Revert to default base model"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Non-Character LoRA Pills (styled per category) */}
      {otherLoraItems.map(({ lora, category }) => {
        const label = getCleanLoraLabel(lora);
        const pillStyle = resolveLoraCategoryStyle(category, pillTypeSettings);

        return (
          <div
            key={lora.loraName}
            className={`inline-flex items-center gap-1.5 pl-2 pr-2.5 py-1 rounded-full border text-xs shadow-sm ${pillStyle.pill}`}
          >
            <Layers className={`w-3.5 h-3.5 shrink-0 ${pillStyle.icon}`} />
            <span className={`font-medium ${pillStyle.textLight}`}>{label}</span>
            {renderStrengthControl(
              lora.loraName,
              lora.modelStrength,
              label,
              pillStyle,
              onUpdateLoraStrength
                ? (nextStrength) => onUpdateLoraStrength(lora.loraName, nextStrength)
                : undefined
            )}
            <button
              type="button"
              onClick={() => onRemoveLora(lora.loraName)}
              className={`${pillStyle.removeButton} cursor-pointer ml-0.5`}
              title={`Remove ${label}`}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}

      {/* Output Tag Pills (auto-applied to generated images on arrival) */}
      {attachedTags.map((tagName) => {
        const isNewTag = !existingTagKeys.has(tagName.toLowerCase());
        return (
          <div
            key={tagName.toLowerCase()}
            className="inline-flex items-center gap-1 pl-2 pr-2 py-1 rounded-full border border-teal-500/45 bg-teal-950/55 text-teal-200 text-xs shadow-sm max-w-full"
            title={
              isNewTag
                ? `Will create new tag #${tagName} and apply it to generated images`
                : `Will auto-tag generated images with #${tagName}`
            }
          >
            <Hash className="w-3 h-3 shrink-0 text-teal-400" />
            <span className="font-mono font-medium truncate max-w-[160px]">{tagName}</span>
            {isNewTag && (
              <span className="text-[10px] uppercase tracking-wider text-teal-300/80 ml-0.5">
                new
              </span>
            )}
            {onRemoveTag && (
              <button
                type="button"
                onClick={() => onRemoveTag(tagName)}
                className="text-teal-300/80 hover:text-white cursor-pointer ml-0.5 shrink-0"
                title={`Remove #${tagName}`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
};
