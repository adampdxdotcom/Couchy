/** Maximum characters that can be attached to a single generation batch. */
export const MAX_GENERATION_CHARACTERS = 2;

/**
 * Normalizes a single or multi-character input into up to MAX_GENERATION_CHARACTERS
 * unique positive integer character IDs, preserving order.
 */
export function normalizeBatchCharacterIds(
  characterIds?: unknown,
  primaryCharacterId?: number | null
): number[] {
  const result: number[] = [];
  const seen = new Set<number>();

  const pushId = (raw: unknown) => {
    if (result.length >= MAX_GENERATION_CHARACTERS) return;
    const n = Number(raw);
    if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      result.push(n);
    }
  };

  if (Array.isArray(characterIds)) {
    for (const id of characterIds) pushId(id);
  } else if (typeof characterIds === 'number') {
    pushId(characterIds);
  }

  if (primaryCharacterId !== undefined && primaryCharacterId !== null) {
    pushId(primaryCharacterId);
  }

  return result;
}

/**
 * Parses `generation_batches.character_ids_json` with fallback to legacy `character_id`.
 */
export function parseBatchCharacterIds(
  characterIdsJson?: string | null,
  fallbackCharacterId?: number | null
): number[] {
  if (typeof characterIdsJson === 'string' && characterIdsJson.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(characterIdsJson);
      const ids = normalizeBatchCharacterIds(parsed, fallbackCharacterId);
      if (ids.length > 0) return ids;
    } catch {
      // Fall back to legacy single character_id
    }
  }
  return normalizeBatchCharacterIds(undefined, fallbackCharacterId);
}

/**
 * Normalizes a LoRA path or filename to a lowercase basename stem without extension,
 * so subfolder paths (e.g. `chars\\alice_v1.safetensors`) match parsed basenames (`alice_v1`).
 */
export function normalizeLoraBasenameKey(rawName?: string | null): string {
  if (!rawName) return '';
  const trimmed = String(rawName).trim();
  if (!trimmed) return '';
  const basename = trimmed.replace(/\\/g, '/').split('/').pop() || trimmed;
  return basename
    .replace(/\.(safetensors|pt|ckpt|pth|bin|gguf|sft)$/i, '')
    .toLowerCase();
}
