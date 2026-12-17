import { db } from '../../db.ts';
import type { CharacterProfile } from '../../../shared/types.ts';
import { getCharacterProfileById } from './characterProfileService.ts';
import { runAssistedCharacterIdentificationForAll } from './characterIdentificationService.ts';

interface CharacterMergeRow {
  id: number;
  name: string;
  description: string | null;
  physical_description: string | null;
  notes: string | null;
  portrait_image_id: number | null;
  portrait_content_hash: string | null;
  portrait_crop_json: string | null;
}

interface CharacterLoraRow {
  model_id: number | null;
  lora_name: string;
  lora_hash: string | null;
  lora_category: string;
  appearance_label: string;
  trigger_word: string | null;
  notes: string;
}

interface ImageCharacterRow {
  id: number;
  image_id: number | null;
  image_content_hash: string;
  status: string;
  source: string;
  confidence: number;
  match_reason: string | null;
  appearance_label: string | null;
}

/**
 * Transactional merge of sourceCharacterId into targetCharacterId,
 * preserving all aliases, image associations, LoRAs, workflows, tags, collections, and notes.
 */
export function mergeCharacters(
  targetCharacterId: number,
  sourceCharacterId: number
): CharacterProfile {
  if (targetCharacterId === sourceCharacterId) {
    throw new Error('Cannot merge a character into itself.');
  }

  const target = db
    .prepare('SELECT * FROM characters WHERE id = ?')
    .get(targetCharacterId) as CharacterMergeRow | undefined;
  const source = db
    .prepare('SELECT * FROM characters WHERE id = ?')
    .get(sourceCharacterId) as CharacterMergeRow | undefined;
  if (!target || !source) {
    throw new Error('One or both character records do not exist.');
  }

  const tx = db.transaction(() => {
    // 1. Add source primary name and aliases to target aliases
    db.prepare('INSERT OR IGNORE INTO character_aliases (character_id, alias) VALUES (?, ?)').run(
      targetCharacterId,
      source.name
    );
    const sourceAliases = db
      .prepare('SELECT alias FROM character_aliases WHERE character_id = ?')
      .all(sourceCharacterId) as { alias: string }[];
    for (const a of sourceAliases) {
      if (a.alias.toLowerCase() !== target.name.toLowerCase()) {
        db.prepare('INSERT OR IGNORE INTO character_aliases (character_id, alias) VALUES (?, ?)').run(
          targetCharacterId,
          a.alias
        );
      }
    }

    // 2. Move LoRA links
    const sourceLoras = db
      .prepare('SELECT * FROM character_loras WHERE character_id = ?')
      .all(sourceCharacterId) as CharacterLoraRow[];
    for (const l of sourceLoras) {
      db.prepare(
        `INSERT OR IGNORE INTO character_loras
          (character_id, model_id, lora_name, lora_hash, lora_category, appearance_label, trigger_word, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        targetCharacterId,
        l.model_id,
        l.lora_name,
        l.lora_hash,
        l.lora_category,
        l.appearance_label,
        l.trigger_word || '',
        l.notes
      );
    }

    // 3. Move Image associations (upgrading suggested -> confirmed if source was confirmed)
    const sourceImgs = db
      .prepare('SELECT * FROM image_characters WHERE character_id = ?')
      .all(sourceCharacterId) as ImageCharacterRow[];
    for (const ic of sourceImgs) {
      const existing = db
        .prepare('SELECT * FROM image_characters WHERE image_content_hash = ? AND character_id = ?')
        .get(ic.image_content_hash, targetCharacterId) as ImageCharacterRow | undefined;
      if (!existing) {
        db.prepare(
          `INSERT INTO image_characters
            (image_id, image_content_hash, character_id, status, source, confidence, match_reason, appearance_label)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          ic.image_id,
          ic.image_content_hash,
          targetCharacterId,
          ic.status,
          ic.source,
          ic.confidence,
          ic.match_reason,
          ic.appearance_label
        );
      } else if (ic.status === 'confirmed' && existing.status !== 'confirmed') {
        db.prepare(
          `UPDATE image_characters
           SET status = 'confirmed', source = ?, confidence = 1.0, updated_at = datetime('now')
           WHERE id = ?`
        ).run(ic.source, existing.id);
      }
    }

    // 4. Move Workflows, Tags, Collections
    db.prepare(
      'INSERT OR IGNORE INTO character_workflows (character_id, workflow_id, role_label) SELECT ?, workflow_id, role_label FROM character_workflows WHERE character_id = ?'
    ).run(targetCharacterId, sourceCharacterId);
    db.prepare(
      'INSERT OR IGNORE INTO character_tags (character_id, tag_id) SELECT ?, tag_id FROM character_tags WHERE character_id = ?'
    ).run(targetCharacterId, sourceCharacterId);
    db.prepare(
      'INSERT OR IGNORE INTO character_collections (character_id, collection_id) SELECT ?, collection_id FROM character_collections WHERE character_id = ?'
    ).run(targetCharacterId, sourceCharacterId);

    // 5. Merge description, physical_description & notes
    const mergedDesc = [target.description, source.description].filter(Boolean).join('\n\n');
    const mergedPhysicalDesc = [target.physical_description, source.physical_description]
      .filter(Boolean)
      .join('\n\n');
    const mergedNotes = [
      target.notes,
      source.notes ? `[Merged from ${source.name}]: ${source.notes}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const adoptSourcePortrait = !target.portrait_image_id && !target.portrait_content_hash;
    db.prepare(
      `UPDATE characters
       SET description = ?, physical_description = ?, notes = ?,
           portrait_image_id = COALESCE(portrait_image_id, ?),
           portrait_content_hash = COALESCE(portrait_content_hash, ?),
           portrait_crop_json = COALESCE(portrait_crop_json, ?),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      mergedDesc,
      mergedPhysicalDesc,
      mergedNotes,
      source.portrait_image_id,
      source.portrait_content_hash,
      adoptSourcePortrait ? source.portrait_crop_json || null : null,
      targetCharacterId
    );

    // 6. Delete merged source record
    db.prepare('DELETE FROM characters WHERE id = ?').run(sourceCharacterId);
  });

  tx();
  runAssistedCharacterIdentificationForAll();
  return getCharacterProfileById(targetCharacterId)!;
}
