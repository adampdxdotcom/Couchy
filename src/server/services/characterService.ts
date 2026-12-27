import { db } from '../db.ts';
import type { LoraCategory } from '../../shared/types.ts';
import { invalidateInstalledModelsCache } from './civitai/models/civitaiModelEnrichmentService.ts';

/**
 * Facade re-exporting modular character portrait, profile, merge, and identification services
 * so existing routes, scanners, and tests keep a single stable import path.
 */
export {
  ensureCharacterPortraitIfUnset,
  getCharacterPortraitMetadataMap,
  getCharacterPortraitThumbnailMap,
  resolveCharacterPortraitId,
  resolveCharacterPortraitIdsBatch,
} from './characters/characterPortraitService.ts';

export {
  getCharacterProfileById,
  listCharacterProfiles,
} from './characters/characterProfileService.ts';

export { mergeCharacters } from './characters/characterMergeService.ts';

export {
  runAssistedCharacterIdentificationForAll,
  runAssistedCharacterIdentificationForImage,
} from './characters/characterIdentificationService.ts';

export {
  getCharacterRetirePreview,
  reactivateCharacter,
  retireCharacter,
} from './characters/characterRetireService.ts';

/** Updates a LoRA's category and optional notes in the local models catalog. */
export function updateLoraCategory(loraName: string, category: LoraCategory, notes?: string): void {
  db.prepare(
    `INSERT INTO models (name, filename, model_type, lora_category, user_notes)
     VALUES (?, ?, 'lora', ?, ?)
     ON CONFLICT(filename) DO UPDATE SET
       lora_category = excluded.lora_category,
       user_notes = COALESCE(excluded.user_notes, models.user_notes)`
  ).run(loraName.replace(/\.(safetensors|pt|ckpt)$/i, ''), loraName, category, notes ?? null);
  invalidateInstalledModelsCache();
}
