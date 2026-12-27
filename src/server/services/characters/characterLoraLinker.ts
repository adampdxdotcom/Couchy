import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { runAssistedCharacterIdentificationForAll } from '../characterService.ts';
import { invalidateInstalledModelsCache } from '../civitai/models/civitaiModelEnrichmentService.ts';
import { autoEnableCivitaiShareForCharacterIfModelLive } from '../civitai/sharing/civitaiAutoShareService.ts';
import { notifyImageIndexed } from '../comfyuiLiveMonitor.ts';

export interface PendingLoraTaskRow {
  id: number;
  download_job_id: number | null;
  lora_filename: string;
  character_name: string;
  trigger_word: string;
  recommended_weight: number | null;
  generate_headshot: number;
  character_id: number | null;
  status: string;
}

/**
 * Creates (or resolves by case-insensitive name) the character profile and links the downloaded LoRA.
 */
export function createOrLinkCharacterForDownloadedLora(params: {
  loraFilename: string;
  characterName: string;
  triggerWord: string;
}): number {
  const cleanFilename = params.loraFilename.trim();
  const fallbackStem = cleanFilename.replace(/\.(safetensors|ckpt|pt|pth|bin|gguf|sft)$/i, '');
  const cleanCharName = params.characterName.trim() || fallbackStem || 'New Character';
  const cleanTrigger = params.triggerWord.trim();

  let charRow = db
    .prepare('SELECT id FROM characters WHERE LOWER(name) = LOWER(?) LIMIT 1')
    .get(cleanCharName) as { id: number } | undefined;

  if (!charRow) {
    const info = db
      .prepare(
        `INSERT INTO characters (name, description, physical_description, notes)
         VALUES (?, '', '', '')`
      )
      .run(cleanCharName);
    charRow = { id: Number(info.lastInsertRowid) };
  }

  const modelRow = db
    .prepare(
      'SELECT id, sha256_hash, trigger_word FROM models WHERE LOWER(filename) = LOWER(?) LIMIT 1'
    )
    .get(cleanFilename) as
    | { id: number; sha256_hash: string | null; trigger_word: string | null }
    | undefined;

  if (modelRow) {
    db.prepare(
      `UPDATE models
       SET lora_category = 'character',
           trigger_word = CASE
             WHEN (? <> '' AND COALESCE(NULLIF(TRIM(trigger_word), ''), '') = '') THEN ?
             ELSE trigger_word
           END
       WHERE id = ?`
    ).run(cleanTrigger, cleanTrigger, modelRow.id);
    invalidateInstalledModelsCache();
  }

  db.prepare(
    `INSERT INTO character_loras
      (character_id, model_id, lora_name, lora_hash, lora_category, appearance_label, trigger_word, notes)
     VALUES (?, ?, ?, ?, 'character', 'Default', ?, '')
     ON CONFLICT(character_id, lora_name) DO UPDATE SET
       model_id = COALESCE(character_loras.model_id, excluded.model_id),
       lora_category = 'character',
       trigger_word = CASE
         WHEN excluded.trigger_word <> '' THEN excluded.trigger_word
         ELSE character_loras.trigger_word
       END`
  ).run(
    charRow.id,
    modelRow?.id ?? null,
    cleanFilename,
    modelRow?.sha256_hash ?? null,
    cleanTrigger
  );

  autoEnableCivitaiShareForCharacterIfModelLive(charRow.id, modelRow?.id ?? null, cleanFilename);
  runAssistedCharacterIdentificationForAll();
  notifyImageIndexed();
  return charRow.id;
}

/**
 * Verifies the LoRA is installed on disk AND listed by ComfyUI's live LoraLoader node.
 */
export async function resolveConfirmedComfyLoraPath(loraFilename: string): Promise<string | null> {
  const modelRow = db
    .prepare(
      'SELECT is_installed, comfyui_path FROM models WHERE LOWER(filename) = LOWER(?) LIMIT 1'
    )
    .get(loraFilename) as { is_installed: number; comfyui_path: string | null } | undefined;

  if (!modelRow || modelRow.is_installed !== 1) {
    return null;
  }

  const targetLower = loraFilename.trim().toLowerCase();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(`${appConfig.comfyuiUrl}/object_info/LoraLoader`, {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;

    const data = (await res.json()) as Record<string, any>;
    const list = data?.LoraLoader?.input?.required?.lora_name?.[0];
    if (!Array.isArray(list)) return null;

    for (const rawEntry of list) {
      if (typeof rawEntry !== 'string') continue;
      const normalized = rawEntry.replace(/\\/g, '/').trim();
      const base = (normalized.split('/').pop() || normalized).toLowerCase();
      if (base === targetLower) {
        return rawEntry;
      }
    }
    return null;
  } catch {
    return null;
  }
}
