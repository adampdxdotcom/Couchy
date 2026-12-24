import { Router, type Request, type Response } from 'express';
import { db } from '../db.ts';
import {
  getCharacterProfileById,
  listCharacterProfiles,
  resolveCharacterPortraitId,
  runAssistedCharacterIdentificationForAll,
} from '../services/characterService.ts';
import { normalizePortraitCrop } from '../../shared/utils.ts';
import type { PortraitCrop } from '../../shared/types.ts';
import { getErrorCode, getErrorMessage } from '../utils/httpError.ts';

export const charactersCrudRouter = Router();

interface CharacterDbRow {
  id: number;
  name: string;
  description: string | null;
  physical_description: string | null;
  notes: string | null;
  portrait_image_id: number | null;
  portrait_content_hash: string | null;
  portrait_crop_json: string | null;
  allow_civitai_share?: number;
  civitai_share_manual_off?: number;
}

interface CharacterWriteBody {
  name?: string;
  description?: string;
  physicalDescription?: string;
  notes?: string;
  aliases?: unknown[];
  portraitImageId?: number | string | null;
  portraitCrop?: PortraitCrop | null;
  allowCivitaiShare?: boolean;
  tagIds?: Array<number | string>;
  collectionIds?: Array<number | string>;
}

/**
 * GET /api/characters
 * Lists all first-class character profiles with statistics and relationships.
 */
charactersCrudRouter.get('/', (_req, res) => {
  try {
    res.json({ items: listCharacterProfiles() });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to list characters') });
  }
});

/**
 * GET /api/characters/:id
 * Returns a single character profile with full associations.
 */
charactersCrudRouter.get('/:id', (req, res) => {
  try {
    const profile = getCharacterProfileById(Number(req.params.id));
    if (!profile) {
      res.status(404).json({ error: 'Character not found' });
      return;
    }
    res.json({ character: profile });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to load character profile') });
  }
});

/**
 * POST /api/characters
 * Creates a new character profile with optional aliases, linked LoRAs, and description.
 */
charactersCrudRouter.post('/', (req, res) => {
  try {
    const { name, description, physicalDescription, notes, aliases, portraitImageId, allowCivitaiShare } =
      (req.body || {}) as CharacterWriteBody;
    if (!name || !String(name).trim()) {
      res.status(400).json({ error: 'Character name is required' });
      return;
    }

    let portraitHash: string | null = null;
    if (portraitImageId) {
      const img = db
        .prepare('SELECT content_hash FROM images WHERE id = ?')
        .get(Number(portraitImageId)) as { content_hash: string } | undefined;
      portraitHash = img?.content_hash || null;
    }

    const info = db
      .prepare(
        `INSERT INTO characters (name, description, physical_description, notes, portrait_image_id, portrait_content_hash, allow_civitai_share)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        String(name).trim(),
        String(description || ''),
        String(physicalDescription || ''),
        String(notes || ''),
        portraitImageId ? Number(portraitImageId) : null,
        portraitHash,
        allowCivitaiShare === true ? 1 : 0
      );
    const charId = Number(info.lastInsertRowid);

    if (Array.isArray(aliases)) {
      for (const a of aliases) {
        if (String(a).trim()) {
          db.prepare('INSERT OR IGNORE INTO character_aliases (character_id, alias) VALUES (?, ?)').run(
            charId,
            String(a).trim()
          );
        }
      }
    }

    // Run assisted identification for the newly created character
    runAssistedCharacterIdentificationForAll();

    res.json({ character: getCharacterProfileById(charId) });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to create character') });
  }
});

/**
 * PATCH/PUT /api/characters/:id
 * Updates a character profile's name, description, notes, portrait, aliases, tags, or collections.
 */
const updateCharacterHandler = (req: Request, res: Response) => {
  try {
    const charId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM characters WHERE id = ?').get(charId) as
      | CharacterDbRow
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Character not found' });
      return;
    }

    const {
      name,
      description,
      physicalDescription,
      notes,
      portraitImageId,
      portraitCrop,
      allowCivitaiShare,
      aliases,
      tagIds,
      collectionIds,
    } = (req.body || {}) as CharacterWriteBody;

    let portraitId = existing.portrait_image_id;
    let portraitHash = existing.portrait_content_hash;
    let portraitChanged = false;
    if (portraitImageId !== undefined) {
      if (portraitImageId === null) {
        portraitChanged = existing.portrait_image_id !== null || existing.portrait_content_hash !== null;
        portraitId = null;
        portraitHash = null;
      } else {
        portraitId = Number(portraitImageId);
        portraitChanged = portraitId !== existing.portrait_image_id;
        const img = db
          .prepare('SELECT content_hash FROM images WHERE id = ?')
          .get(portraitId) as { content_hash: string } | undefined;
        portraitHash = img?.content_hash || null;

        // Ensure selected portrait image is confirmed for this character
        if (portraitHash) {
          db.prepare(
            `INSERT INTO image_characters
              (image_id, image_content_hash, character_id, status, source, confidence)
             VALUES (?, ?, ?, 'confirmed', 'manual', 1.0)
             ON CONFLICT(image_content_hash, character_id) DO UPDATE SET
              status = 'confirmed',
              image_id = excluded.image_id,
              updated_at = datetime('now')`
          ).run(portraitId, portraitHash, charId);
        }
      }
    }

    let nextPortraitCropJson: string | null = existing.portrait_crop_json ?? null;
    if (portraitCrop !== undefined) {
      if (portraitCrop === null) {
        nextPortraitCropJson = null;
      } else {
        const normalized = normalizePortraitCrop(portraitCrop);
        nextPortraitCropJson = normalized ? JSON.stringify(normalized) : null;
      }
      if (!portraitId && !portraitHash) {
        const fallbackId = resolveCharacterPortraitId(existing);
        if (fallbackId) {
          const fallbackImg = db
            .prepare('SELECT content_hash FROM images WHERE id = ?')
            .get(fallbackId) as { content_hash: string } | undefined;
          portraitId = fallbackId;
          portraitHash = fallbackImg?.content_hash || null;
        }
      }
    } else if (portraitChanged) {
      // Reset framing automatically when assigning a different portrait image
      nextPortraitCropJson = null;
    }

    if (name !== undefined && !String(name).trim()) {
      res.status(400).json({ error: 'Character name cannot be empty.' });
      return;
    }

    const nextAllowCivitaiShare =
      allowCivitaiShare !== undefined
        ? allowCivitaiShare
          ? 1
          : 0
        : Number(existing.allow_civitai_share ?? 0);

    // Remember explicit manual Off toggles so automatic Civitai syncs never override user intent
    const nextManualOff =
      allowCivitaiShare !== undefined
        ? allowCivitaiShare
          ? 0
          : 1
        : Number(existing.civitai_share_manual_off ?? 0);

    db.prepare(
      `UPDATE characters
       SET name = ?, description = ?, physical_description = ?, notes = ?, portrait_image_id = ?, portrait_content_hash = ?, portrait_crop_json = ?, allow_civitai_share = ?, civitai_share_manual_off = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      name !== undefined ? String(name).trim() : existing.name,
      description !== undefined ? String(description) : existing.description,
      physicalDescription !== undefined
        ? String(physicalDescription)
        : existing.physical_description || '',
      notes !== undefined ? String(notes) : existing.notes,
      portraitId,
      portraitHash,
      nextPortraitCropJson,
      nextAllowCivitaiShare,
      nextManualOff,
      charId
    );

    if (Array.isArray(aliases)) {
      db.prepare('DELETE FROM character_aliases WHERE character_id = ?').run(charId);
      for (const a of aliases) {
        if (String(a).trim()) {
          db.prepare('INSERT OR IGNORE INTO character_aliases (character_id, alias) VALUES (?, ?)').run(
            charId,
            String(a).trim()
          );
        }
      }
    }

    if (Array.isArray(tagIds)) {
      db.prepare('DELETE FROM character_tags WHERE character_id = ?').run(charId);
      for (const tid of tagIds) {
        db.prepare('INSERT OR IGNORE INTO character_tags (character_id, tag_id) VALUES (?, ?)').run(
          charId,
          Number(tid)
        );
      }
    }

    if (Array.isArray(collectionIds)) {
      db.prepare('DELETE FROM character_collections WHERE character_id = ?').run(charId);
      for (const cid of collectionIds) {
        db.prepare(
          'INSERT OR IGNORE INTO character_collections (character_id, collection_id) VALUES (?, ?)'
        ).run(charId, Number(cid));
      }
    }

    // Skip expensive suggestion pass when only sharing permission or portrait framing changed
    if (
      name !== undefined ||
      description !== undefined ||
      physicalDescription !== undefined ||
      notes !== undefined ||
      aliases !== undefined ||
      tagIds !== undefined ||
      collectionIds !== undefined ||
      portraitImageId !== undefined
    ) {
      runAssistedCharacterIdentificationForAll();
    }
    res.json({ character: getCharacterProfileById(charId) });
  } catch (err: unknown) {
    if (getErrorCode(err) === 'SQLITE_CONSTRAINT_UNIQUE') {
      res.status(400).json({ error: 'A character with that name already exists.' });
      return;
    }
    res.status(400).json({ error: getErrorMessage(err, 'Failed to update character') });
  }
};

charactersCrudRouter.patch('/:id', updateCharacterHandler);
charactersCrudRouter.put('/:id', updateCharacterHandler);

/**
 * DELETE /api/characters/:id
 */
charactersCrudRouter.delete('/:id', (req, res) => {
  try {
    db.prepare('DELETE FROM characters WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to delete character') });
  }
});
