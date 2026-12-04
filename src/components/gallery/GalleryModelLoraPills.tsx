import React from 'react';
import {
  DEFAULT_PILL_TYPE_SETTINGS,
  PILL_COLOR_STYLES,
  resolveLoraCategoryStyle,
} from '../../shared/pillSettings.ts';
import type {
  ImageLoraRecord,
  LoraCategory,
  LoraExplorerItem,
  ModelInventoryItem,
  PillTypeSettings,
} from '../../shared/types.ts';
import { normalizeLoraKey, resolveBaseModelDisplayLabel } from '../quickgen/quickGenUtils.ts';

const NEUTRAL_PILL_CLASS = 'bg-zinc-800/90 border-zinc-700/80 text-zinc-200';

/** Pre-indexes explorer LoRAs by normalized filename and display name for O(1) card lookups. */
export function buildGalleryLoraLookupMap(
  explorerLoras: LoraExplorerItem[]
): Map<string, LoraExplorerItem> {
  const map = new Map<string, LoraExplorerItem>();
  for (const item of explorerLoras) {
    const fileKey = normalizeLoraKey(item.filename);
    if (fileKey && !map.has(fileKey)) map.set(fileKey, item);
    const nameKey = normalizeLoraKey(item.name);
    if (nameKey && !map.has(nameKey)) map.set(nameKey, item);
  }
  return map;
}

/** Resolves display label and category for a LoRA pill using the pre-indexed LoRA map. */
export function resolveGalleryLoraMeta(
  lora: Pick<ImageLoraRecord, 'loraName' | 'loraCategory'>,
  loraLookup: Map<string, LoraExplorerItem>
): { label: string; category: LoraCategory } {
  const key = normalizeLoraKey(lora.loraName || '');
  const match = key ? loraLookup.get(key) : undefined;

  const nick = (match?.nickname || '').trim().replace(/^@+/, '');
  const cleanStem = (lora.loraName || '')
    .trim()
    .replace(/^.*[\\/]/, '')
    .replace(/\.(safetensors|pt|ckpt|bin)$/i, '');
  const label = nick || match?.name?.trim() || cleanStem || 'LoRA';
  const category: LoraCategory = match?.loraCategory || lora.loraCategory || 'unclassified';

  return { label, category };
}

export interface GalleryModelLoraPillsProps {
  checkpointName?: string | null;
  imageLoras?: ImageLoraRecord[];
  loraNames?: string[];
  loraCount?: number;
  loraLookup: Map<string, LoraExplorerItem>;
  models: ModelInventoryItem[];
  galleryPillColorsEnabled: boolean;
  pillTypeSettings?: PillTypeSettings;
}

/**
 * Shared Base Model & LoRA badge strip rendered inside both real image cards and queued ghost cards.
 */
export const GalleryModelLoraPills: React.FC<GalleryModelLoraPillsProps> = React.memo(
  ({
    checkpointName,
    imageLoras,
    loraNames,
    loraCount = 0,
    loraLookup,
    models,
    galleryPillColorsEnabled,
    pillTypeSettings = DEFAULT_PILL_TYPE_SETTINGS,
  }) => {
    const hasImageLoras = Boolean(imageLoras && imageLoras.length > 0);
    const hasLoraNames = Boolean(loraNames && loraNames.length > 0);
    if (!checkpointName && !hasImageLoras && !hasLoraNames && loraCount <= 0) {
      return null;
    }

    const baseModelPillClass = PILL_COLOR_STYLES[pillTypeSettings.baseModel.color].pill;
    const loraPillClass = PILL_COLOR_STYLES[pillTypeSettings.lora.color].pill;

    return (
      <div className="flex flex-wrap items-center gap-1">
        {checkpointName && (
          <span
            title={`Base Model: ${checkpointName}`}
            className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-medium truncate max-w-[150px] ${
              galleryPillColorsEnabled ? baseModelPillClass : NEUTRAL_PILL_CLASS
            }`}
          >
            {resolveBaseModelDisplayLabel(checkpointName, models)}
          </span>
        )}

        {hasImageLoras
          ? imageLoras!.map((lora, idx) => {
              const { label, category } = resolveGalleryLoraMeta(lora, loraLookup);
              const pillColorClass = galleryPillColorsEnabled
                ? resolveLoraCategoryStyle(category, pillTypeSettings).pill
                : NEUTRAL_PILL_CLASS;
              return (
                <span
                  key={`${lora.loraName}-${idx}`}
                  title={`${lora.loraName} (${lora.modelStrength.toFixed(1)}x)`}
                  className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-medium truncate max-w-[150px] ${pillColorClass}`}
                >
                  {label}
                </span>
              );
            })
          : hasLoraNames
            ? loraNames!.map((loraName, idx) => {
                const { label, category } = resolveGalleryLoraMeta({ loraName }, loraLookup);
                const pillColorClass = galleryPillColorsEnabled
                  ? resolveLoraCategoryStyle(category, pillTypeSettings).pill
                  : NEUTRAL_PILL_CLASS;
                return (
                  <span
                    key={`${loraName}-${idx}`}
                    title={loraName}
                    className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-medium truncate max-w-[150px] ${pillColorClass}`}
                  >
                    {label}
                  </span>
                );
              })
            : loraCount > 0 && (
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-medium ${
                    galleryPillColorsEnabled ? loraPillClass : NEUTRAL_PILL_CLASS
                  }`}
                >
                  {loraCount} {loraCount === 1 ? 'LoRA' : 'LoRAs'}
                </span>
              )}
      </div>
    );
  }
);
