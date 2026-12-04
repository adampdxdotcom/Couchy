import { db } from '../../db.ts';
import type { PortraitCrop } from '../../../shared/types.ts';
import { normalizePortraitCrop } from '../../../shared/utils.ts';

export interface CharacterPortraitRow {
  id: number;
  portrait_image_id?: number | null;
  portrait_content_hash?: string | null;
  resolved_portrait_id?: number | null;
}

/**
 * Resolves the active portrait image ID for a single character row, falling back to
 * the highest-rated or earliest confirmed appearance only when no explicit portrait is set.
 */
export function resolveCharacterPortraitId(row: CharacterPortraitRow): number | null {
  let portraitId = row.resolved_portrait_id || null;
  const hasExplicitPortrait = Boolean(row.portrait_image_id || row.portrait_content_hash);

  if (hasExplicitPortrait && !portraitId) {
    if (row.portrait_content_hash) {
      const imgByHash = db
        .prepare('SELECT id FROM images WHERE content_hash = ? AND is_missing = 0 LIMIT 1')
        .get(row.portrait_content_hash) as { id: number } | undefined;
      if (imgByHash) portraitId = imgByHash.id;
    }
    if (!portraitId && row.portrait_image_id) {
      const imgById = db
        .prepare('SELECT id FROM images WHERE id = ? LIMIT 1')
        .get(row.portrait_image_id) as { id: number } | undefined;
      if (imgById) portraitId = imgById.id;
    }
  }

  if (!portraitId && !hasExplicitPortrait) {
    const fallbackImg = db
      .prepare(
        `
        SELECT i.id
        FROM image_characters ic
        JOIN images i ON i.content_hash = ic.image_content_hash AND i.is_missing = 0
        LEFT JOIN ratings r ON r.content_hash = i.content_hash
        WHERE ic.character_id = ?
          AND ic.status = 'confirmed'
          AND COALESCE(i.is_uploaded_reference, 0) = 0
        ORDER BY COALESCE(r.rating, 0) DESC, i.file_mtime ASC, i.id ASC
        LIMIT 1
      `
      )
      .get(row.id) as { id: number } | undefined;
    if (fallbackImg) portraitId = fallbackImg.id;
  }

  return portraitId;
}

/**
 * Resolves portrait image IDs for many character rows in batched queries to avoid N+1 lookups.
 */
export function resolveCharacterPortraitIdsBatch(
  rows: CharacterPortraitRow[]
): Map<number, number | null> {
  const result = new Map<number, number | null>();
  if (rows.length === 0) return result;

  const missingExplicitHashRows: CharacterPortraitRow[] = [];
  const needsFallbackIds: number[] = [];

  for (const row of rows) {
    const resolved = row.resolved_portrait_id || null;
    const hasExplicit = Boolean(row.portrait_image_id || row.portrait_content_hash);
    if (resolved) {
      result.set(row.id, resolved);
    } else if (hasExplicit) {
      missingExplicitHashRows.push(row);
      result.set(row.id, null);
    } else {
      needsFallbackIds.push(row.id);
      result.set(row.id, null);
    }
  }

  // Rare edge case: explicit portrait missed the LEFT JOIN (e.g., stale hash fallback)
  for (const row of missingExplicitHashRows) {
    result.set(row.id, resolveCharacterPortraitId(row));
  }

  // Single batched window query for all characters without an explicitly chosen portrait
  if (needsFallbackIds.length > 0) {
    const placeholders = needsFallbackIds.map(() => '?').join(', ');
    const fallbackRows = db
      .prepare(
        `
        WITH ranked AS (
          SELECT
            ic.character_id AS characterId,
            i.id AS imageId,
            ROW_NUMBER() OVER (
              PARTITION BY ic.character_id
              ORDER BY COALESCE(r.rating, 0) DESC, i.file_mtime ASC, i.id ASC
            ) AS rn
          FROM image_characters ic
          JOIN images i ON i.content_hash = ic.image_content_hash AND i.is_missing = 0
          LEFT JOIN ratings r ON r.content_hash = i.content_hash
          WHERE ic.character_id IN (${placeholders})
            AND ic.status = 'confirmed'
            AND COALESCE(i.is_uploaded_reference, 0) = 0
        )
        SELECT characterId, imageId
        FROM ranked
        WHERE rn = 1
      `
      )
      .all(...needsFallbackIds) as Array<{ characterId: number; imageId: number }>;

    for (const fb of fallbackRows) {
      result.set(fb.characterId, fb.imageId);
    }
  }

  return result;
}

/**
 * Locks the given non-reference image as the character's portrait if the character
 * does not yet have an explicitly saved portrait (`portrait_image_id` or `portrait_content_hash`).
 */
export function ensureCharacterPortraitIfUnset(
  characterId: number,
  imageId: number,
  contentHash?: string | null
): boolean {
  if (!characterId || !imageId) return false;
  const img = db
    .prepare(
      'SELECT content_hash, COALESCE(is_uploaded_reference, 0) AS is_uploaded_reference FROM images WHERE id = ?'
    )
    .get(imageId) as { content_hash: string; is_uploaded_reference: number } | undefined;
  if (!img || img.is_uploaded_reference) return false;

  const resolvedHash = contentHash || img.content_hash;
  const info = db
    .prepare(
      `UPDATE characters
       SET portrait_image_id = ?,
           portrait_content_hash = ?,
           updated_at = datetime('now')
       WHERE id = ?
         AND portrait_image_id IS NULL
         AND portrait_content_hash IS NULL`
    )
    .run(imageId, resolvedHash, characterId);
  return info.changes > 0;
}

/** Returns a map of character ID -> resolved thumbnail URL and normalized crop metadata. */
export function getCharacterPortraitMetadataMap(): Map<
  number,
  { url: string | null; crop: PortraitCrop | null }
> {
  const rows = db
    .prepare(
      `
      SELECT
        c.id,
        c.portrait_image_id,
        c.portrait_content_hash,
        c.portrait_crop_json,
        img.id AS resolved_portrait_id
      FROM characters c
      LEFT JOIN images img ON (c.portrait_content_hash IS NOT NULL AND img.content_hash = c.portrait_content_hash)
        OR (c.portrait_image_id IS NOT NULL AND img.id = c.portrait_image_id)
    `
    )
    .all() as (CharacterPortraitRow & { portrait_crop_json?: string | null })[];

  const portraitIds = resolveCharacterPortraitIdsBatch(rows);
  const map = new Map<number, { url: string | null; crop: PortraitCrop | null }>();
  for (const row of rows) {
    const portraitId = portraitIds.get(row.id) ?? null;
    map.set(row.id, {
      url: portraitId ? `/api/images/${portraitId}/thumbnail` : null,
      crop: normalizePortraitCrop(row.portrait_crop_json),
    });
  }
  return map;
}

/** Returns a map of character ID -> resolved portrait thumbnail URL. */
export function getCharacterPortraitThumbnailMap(): Map<number, string | null> {
  const meta = getCharacterPortraitMetadataMap();
  const map = new Map<number, string | null>();
  for (const [id, info] of meta.entries()) {
    map.set(id, info.url);
  }
  return map;
}
