import { api } from '../../api/client.ts';
import { MAX_SYSTEM_LORAS, normalizeLoraKey } from '../quickgen/quickGenUtils.ts';
import type {
  ImageRecord,
  LoraExplorerItem,
  LoraPreset,
  ModelInventoryItem,
} from '../../shared/types.ts';

/** Finds the lowest unused `userX` preset name (starting at user0, reusing gaps). */
export function resolveNextUserPresetName(existingPresets: LoraPreset[]): string {
  const usedNumbers = new Set<number>();
  for (const preset of existingPresets) {
    for (const candidate of [preset.name, preset.nickname]) {
      const match = candidate?.trim().match(/^user(\d+)$/i);
      if (match) {
        usedNumbers.add(Number(match[1]));
      }
    }
  }
  let idx = 0;
  while (usedNumbers.has(idx)) {
    idx += 1;
  }
  return `user${idx}`;
}

interface CreatePresetFromImageParams {
  activeImage: ImageRecord;
  models: ModelInventoryItem[];
  loras: LoraExplorerItem[];
  presets: LoraPreset[];
  onUpdated: () => void | Promise<void>;
  onPushToast?: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

/**
 * Creates a reusable LoRA/Base-Model preset from the active image's checkpoint and LoRAs,
 * matching canonical installed filenames when available and respecting MAX_SYSTEM_LORAS.
 */
export async function createPresetFromImage({
  activeImage,
  models,
  loras,
  presets,
  onUpdated,
  onPushToast,
}: CreatePresetFromImageParams): Promise<void> {
  // Resolve canonical installed checkpoint filename if present in inventory, else preserve raw metadata name
  const rawCkpt = activeImage.checkpointName?.trim() || '';
  let resolvedCheckpoint: string | null = rawCkpt || null;
  if (rawCkpt && models.length > 0) {
    const ckptKey = normalizeLoraKey(rawCkpt);
    const matchedModel = models.find(
      (m) =>
        m.modelType !== 'lora' &&
        (normalizeLoraKey(m.filename) === ckptKey || normalizeLoraKey(m.name) === ckptKey)
    );
    if (matchedModel) {
      resolvedCheckpoint = matchedModel.filename;
    }
  }

  // Collect all LoRAs (including character LoRAs), deduplicated and capped at MAX_SYSTEM_LORAS
  const seenLoraKeys = new Set<string>();
  const collectedItems: Array<{
    loraName: string;
    modelStrength: number;
    clipStrength: number;
  }> = [];
  let skippedOverLimit = 0;

  for (const imgLora of activeImage.loras || []) {
    const key = normalizeLoraKey(imgLora.loraName);
    if (!key || seenLoraKeys.has(key)) continue;
    seenLoraKeys.add(key);

    if (collectedItems.length >= MAX_SYSTEM_LORAS) {
      skippedOverLimit += 1;
      continue;
    }

    const matchedLora = loras.find(
      (l) => normalizeLoraKey(l.filename) === key || normalizeLoraKey(l.name) === key
    );
    collectedItems.push({
      loraName: matchedLora?.filename || imgLora.loraName,
      modelStrength: Number(imgLora.modelStrength ?? 1.0),
      clipStrength: Number(imgLora.clipStrength ?? imgLora.modelStrength ?? 1.0),
    });
  }

  const presetName = resolveNextUserPresetName(presets);
  await api.createPreset({
    name: presetName,
    nickname: presetName,
    pillColor: 'fuchsia',
    checkpointName: resolvedCheckpoint,
    items: collectedItems,
  });
  await onUpdated();

  const parts = [
    resolvedCheckpoint ? 'Base Model' : null,
    collectedItems.length > 0 ? `${collectedItems.length} LoRA(s)` : null,
  ].filter(Boolean);
  const limitNote =
    skippedOverLimit > 0 ? ` · skipped ${skippedOverLimit} over ${MAX_SYSTEM_LORAS}-LoRA cap` : '';
  onPushToast?.(
    `Created preset "${presetName}" (${parts.join(' + ')}${limitNote})`,
    skippedOverLimit > 0 ? 'warning' : 'success'
  );
}
