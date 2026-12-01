import { db } from '../db.ts';
import type { CharacterProfile, LoraCategory, PortraitCrop } from '../../shared/types.ts';
import { normalizePortraitCrop } from '../../shared/utils.ts';
import { invalidateInstalledModelsCache } from './civitai/civitaiModelEnrichmentService.ts';
import { getOrBuildStampedCatalog } from './stampedCatalogCache.ts';
import { normalizeLoraBasenameKey } from './characterBatchUtils.ts';

/**
 * First-Class Character Organization & Assisted Character Identification Service.
 * Uses batched bulk queries for listing all characters to avoid 6-7 N+1 queries per character.
 */
export function listCharacterProfiles(): CharacterProfile[] {
  return getOrBuildStampedCatalog('characters:list', () => {
    const rows = db
    .prepare(
      `
      SELECT
        c.*,
        img.id AS resolved_portrait_id
      FROM characters c
      LEFT JOIN images img ON (c.portrait_content_hash IS NOT NULL AND img.content_hash = c.portrait_content_hash)
        OR (c.portrait_image_id IS NOT NULL AND img.id = c.portrait_image_id)
      ORDER BY c.name COLLATE NOCASE ASC
    `
    )
    .all() as any[];

  if (rows.length === 0) return [];

  const aliasesByChar = new Map<number, { id: number; alias: string }[]>();
  for (const a of db
    .prepare('SELECT character_id AS characterId, id, alias FROM character_aliases ORDER BY alias ASC')
    .all() as { characterId: number; id: number; alias: string }[]) {
    const arr = aliasesByChar.get(a.characterId);
    const item = { id: a.id, alias: a.alias };
    if (arr) arr.push(item);
    else aliasesByChar.set(a.characterId, [item]);
  }

  const lorasByChar = new Map<number, any[]>();
  for (const l of db
    .prepare(
      `
      SELECT
        cl.character_id AS characterId,
        cl.id,
        cl.model_id AS modelId,
        cl.lora_name AS loraName,
        cl.lora_hash AS loraHash,
        cl.lora_category AS loraCategory,
        cl.appearance_label AS appearanceLabel,
        COALESCE(cl.trigger_word, '') AS triggerWord,
        cl.notes,
        COALESCE(m.is_installed, 0) AS isInstalled,
        m.download_file_path AS downloadFilePath
      FROM character_loras cl
      LEFT JOIN models m ON m.id = cl.model_id OR LOWER(m.filename) = LOWER(cl.lora_name)
      GROUP BY cl.id
      ORDER BY cl.lora_name ASC
    `
    )
    .all() as any[]) {
    const { characterId, ...rest } = l;
    const isInstalled = Boolean(rest.isInstalled);
    const enriched = {
      ...rest,
      isInstalled,
      isDownloadedPendingImport: Boolean(!isInstalled && rest.downloadFilePath),
    };
    const arr = lorasByChar.get(characterId);
    if (arr) arr.push(enriched);
    else lorasByChar.set(characterId, [enriched]);
  }

  const workflowsByChar = new Map<number, any[]>();
  for (const wf of db
    .prepare(
      `
      SELECT
        cw.character_id AS characterId,
        cw.workflow_id AS workflowId,
        w.name AS workflowName,
        cw.role_label AS roleLabel
      FROM character_workflows cw
      JOIN workflows w ON w.id = cw.workflow_id
    `
    )
    .all() as any[]) {
    const { characterId, ...rest } = wf;
    const arr = workflowsByChar.get(characterId);
    if (arr) arr.push(rest);
    else workflowsByChar.set(characterId, [rest]);
  }

  const tagsByChar = new Map<number, any[]>();
  for (const t of db
    .prepare(
      `
      SELECT ct.character_id AS characterId, t.id, t.name, t.color
      FROM character_tags ct
      JOIN tags t ON t.id = ct.tag_id
    `
    )
    .all() as any[]) {
    const { characterId, ...rest } = t;
    const arr = tagsByChar.get(characterId);
    if (arr) arr.push(rest);
    else tagsByChar.set(characterId, [rest]);
  }

  const colsByChar = new Map<number, any[]>();
  for (const col of db
    .prepare(
      `
      SELECT cc.character_id AS characterId, col.id, col.name
      FROM character_collections cc
      JOIN collections col ON col.id = cc.collection_id
    `
    )
    .all() as any[]) {
    const { characterId, ...rest } = col;
    const arr = colsByChar.get(characterId);
    if (arr) arr.push(rest);
    else colsByChar.set(characterId, [rest]);
  }

  const statsByChar = new Map<number, any>();
  for (const st of db
    .prepare(
      `
      SELECT
        ic.character_id AS characterId,
        SUM(CASE WHEN ic.status = 'confirmed' THEN 1 ELSE 0 END) AS confirmedCount,
        SUM(CASE WHEN ic.status = 'suggested' THEN 1 ELSE 0 END) AS suggestedCount,
        AVG(CASE WHEN ic.status = 'confirmed' AND r.rating > 0 THEN r.rating ELSE NULL END) AS avgRating,
        MIN(CASE WHEN ic.status = 'confirmed' THEN i.file_mtime ELSE NULL END) AS firstGen,
        MAX(CASE WHEN ic.status = 'confirmed' THEN i.file_mtime ELSE NULL END) AS latestGen
      FROM image_characters ic
      LEFT JOIN images i ON i.content_hash = ic.image_content_hash AND i.is_missing = 0
      LEFT JOIN ratings r ON r.content_hash = ic.image_content_hash
      GROUP BY ic.character_id
    `
    )
    .all() as any[]) {
    statsByChar.set(st.characterId, st);
  }

  // Single batched query for up to 4 recent confirmed images per character (used by Quick Gen @mentions)
  const samplesByChar = new Map<
    number,
    NonNullable<CharacterProfile['recentSamples']>
  >();
  for (const s of db
    .prepare(
      `
      WITH ranked AS (
        SELECT
          ic.character_id AS characterId,
          i.id,
          i.filename,
          i.content_hash AS contentHash,
          m.positive_prompt AS positivePrompt,
          ROW_NUMBER() OVER (
            PARTITION BY ic.character_id
            ORDER BY i.file_mtime DESC, i.id DESC
          ) AS rn
        FROM image_characters ic
        JOIN images i ON i.content_hash = ic.image_content_hash AND i.is_missing = 0
        LEFT JOIN ratings r ON r.content_hash = i.content_hash
        LEFT JOIN image_metadata m ON m.image_id = i.id
        WHERE ic.status = 'confirmed'
          AND COALESCE(i.is_uploaded_reference, 0) = 0
          AND COALESCE(r.is_rejected, 0) = 0
      )
      SELECT characterId, id, filename, contentHash, positivePrompt
      FROM ranked
      WHERE rn <= 4
      ORDER BY characterId ASC, rn ASC
    `
    )
    .all() as Array<{
    characterId: number;
    id: number;
    filename: string;
    contentHash: string | null;
    positivePrompt: string | null;
  }>) {
    const hashParam = s.contentHash ? `?h=${String(s.contentHash).slice(0, 12)}` : '';
    const entry = {
      id: Number(s.id),
      filename: s.filename,
      thumbnailUrl: `/api/images/${s.id}/thumbnail${hashParam}`,
      positivePrompt: s.positivePrompt ?? null,
    };
    const arr = samplesByChar.get(s.characterId);
    if (arr) arr.push(entry);
    else samplesByChar.set(s.characterId, [entry]);
  }

  return rows.map((row) => {
    const stats = statsByChar.get(row.id);
    const portraitId = resolveCharacterPortraitId(row);

    return {
      id: row.id,
      name: row.name,
      description: row.description || '',
      physicalDescription: row.physical_description || '',
      notes: row.notes || '',
      portraitImageId: portraitId,
      portraitContentHash: row.portrait_content_hash || null,
      portraitThumbnailUrl: portraitId ? `/api/images/${portraitId}/thumbnail` : null,
      portraitCrop: normalizePortraitCrop(row.portrait_crop_json),
      allowCivitaiShare: Boolean(row.allow_civitai_share),
      aliases: aliasesByChar.get(row.id) || [],
      loras: lorasByChar.get(row.id) || [],
      workflows: workflowsByChar.get(row.id) || [],
      tags: tagsByChar.get(row.id) || [],
      collections: colsByChar.get(row.id) || [],
      confirmedImageCount: Number(stats?.confirmedCount || 0),
      suggestedImageCount: Number(stats?.suggestedCount || 0),
      averageRating: Number(stats?.avgRating ? Number(stats.avgRating).toFixed(2) : 0),
      firstGenerationDate: stats?.firstGen || null,
      latestGenerationDate: stats?.latestGen || null,
      recentSamples: samplesByChar.get(row.id) || [],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
  });
}

export function getCharacterProfileById(characterId: number): CharacterProfile | null {
  const row = db
    .prepare(
      `
      SELECT
        c.*,
        img.id AS resolved_portrait_id
      FROM characters c
      LEFT JOIN images img ON (c.portrait_content_hash IS NOT NULL AND img.content_hash = c.portrait_content_hash)
        OR (c.portrait_image_id IS NOT NULL AND img.id = c.portrait_image_id)
      WHERE c.id = ?
    `
    )
    .get(characterId) as any;

  if (!row) return null;
  return buildCharacterProfile(row);
}

export function resolveCharacterPortraitId(row: {
  id: number;
  portrait_image_id?: number | null;
  portrait_content_hash?: string | null;
  resolved_portrait_id?: number | null;
}): number | null {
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

  // Fallback to highest-rated or earliest confirmed appearance only when no portrait was explicitly chosen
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
    .all() as any[];

  const map = new Map<number, { url: string | null; crop: PortraitCrop | null }>();
  for (const row of rows) {
    const portraitId = resolveCharacterPortraitId(row);
    map.set(row.id, {
      url: portraitId ? `/api/images/${portraitId}/thumbnail` : null,
      crop: normalizePortraitCrop(row.portrait_crop_json),
    });
  }
  return map;
}

export function getCharacterPortraitThumbnailMap(): Map<number, string | null> {
  const meta = getCharacterPortraitMetadataMap();
  const map = new Map<number, string | null>();
  for (const [id, info] of meta.entries()) {
    map.set(id, info.url);
  }
  return map;
}

function buildCharacterProfile(row: any): CharacterProfile {
  const aliases = db
    .prepare('SELECT id, alias FROM character_aliases WHERE character_id = ? ORDER BY alias ASC')
    .all(row.id) as { id: number; alias: string }[];

  const loras = db
    .prepare(
      `
      SELECT
        cl.id,
        cl.model_id AS modelId,
        cl.lora_name AS loraName,
        cl.lora_hash AS loraHash,
        cl.lora_category AS loraCategory,
        cl.appearance_label AS appearanceLabel,
        COALESCE(cl.trigger_word, '') AS triggerWord,
        cl.notes,
        COALESCE(m.is_installed, 0) AS isInstalled,
        m.download_file_path AS downloadFilePath
      FROM character_loras cl
      LEFT JOIN models m ON m.id = cl.model_id OR LOWER(m.filename) = LOWER(cl.lora_name)
      WHERE cl.character_id = ?
      GROUP BY cl.id
      ORDER BY cl.lora_name ASC
    `
    )
    .all(row.id) as any[];

  const workflows = db
    .prepare(
      `
      SELECT
        cw.workflow_id AS workflowId,
        w.name AS workflowName,
        cw.role_label AS roleLabel
      FROM character_workflows cw
      JOIN workflows w ON w.id = cw.workflow_id
      WHERE cw.character_id = ?
    `
    )
    .all(row.id) as any[];

  const tags = db
    .prepare(
      `
      SELECT t.id, t.name, t.color
      FROM character_tags ct
      JOIN tags t ON t.id = ct.tag_id
      WHERE ct.character_id = ?
    `
    )
    .all(row.id) as any[];

  const collections = db
    .prepare(
      `
      SELECT col.id, col.name
      FROM character_collections cc
      JOIN collections col ON col.id = cc.collection_id
      WHERE cc.character_id = ?
    `
    )
    .all(row.id) as any[];

  const stats = db
    .prepare(
      `
      SELECT
        SUM(CASE WHEN ic.status = 'confirmed' THEN 1 ELSE 0 END) AS confirmedCount,
        SUM(CASE WHEN ic.status = 'suggested' THEN 1 ELSE 0 END) AS suggestedCount,
        AVG(CASE WHEN ic.status = 'confirmed' AND r.rating > 0 THEN r.rating ELSE NULL END) AS avgRating,
        MIN(CASE WHEN ic.status = 'confirmed' THEN i.file_mtime ELSE NULL END) AS firstGen,
        MAX(CASE WHEN ic.status = 'confirmed' THEN i.file_mtime ELSE NULL END) AS latestGen
      FROM image_characters ic
      LEFT JOIN images i ON i.content_hash = ic.image_content_hash AND i.is_missing = 0
      LEFT JOIN ratings r ON r.content_hash = ic.image_content_hash
      WHERE ic.character_id = ?
    `
    )
    .get(row.id) as any;

  const portraitId = resolveCharacterPortraitId(row);
  const recentSamples = (
    db
      .prepare(
        `
        SELECT
          i.id,
          i.filename,
          i.content_hash AS contentHash,
          m.positive_prompt AS positivePrompt
        FROM image_characters ic
        JOIN images i ON i.content_hash = ic.image_content_hash AND i.is_missing = 0
        LEFT JOIN ratings r ON r.content_hash = i.content_hash
        LEFT JOIN image_metadata m ON m.image_id = i.id
        WHERE ic.character_id = ?
          AND ic.status = 'confirmed'
          AND COALESCE(i.is_uploaded_reference, 0) = 0
          AND COALESCE(r.is_rejected, 0) = 0
        ORDER BY i.file_mtime DESC, i.id DESC
        LIMIT 4
      `
      )
      .all(row.id) as Array<{
      id: number;
      filename: string;
      contentHash: string | null;
      positivePrompt: string | null;
    }>
  ).map((s) => ({
    id: Number(s.id),
    filename: s.filename,
    thumbnailUrl: `/api/images/${s.id}/thumbnail${
      s.contentHash ? `?h=${String(s.contentHash).slice(0, 12)}` : ''
    }`,
    positivePrompt: s.positivePrompt ?? null,
  }));

  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    physicalDescription: row.physical_description || '',
    notes: row.notes || '',
    portraitImageId: portraitId,
    portraitContentHash: row.portrait_content_hash || null,
    portraitThumbnailUrl: portraitId ? `/api/images/${portraitId}/thumbnail` : null,
    portraitCrop: normalizePortraitCrop(row.portrait_crop_json),
    allowCivitaiShare: Boolean(row.allow_civitai_share),
    aliases,
    loras: loras.map((l) => {
      const isInstalled = Boolean(l.isInstalled);
      return {
        ...l,
        isInstalled,
        isDownloadedPendingImport: Boolean(!isInstalled && l.downloadFilePath),
      };
    }),
    workflows,
    tags,
    collections,
    confirmedImageCount: Number(stats?.confirmedCount || 0),
    suggestedImageCount: Number(stats?.suggestedCount || 0),
    averageRating: Number(stats?.avgRating ? Number(stats.avgRating).toFixed(2) : 0),
    firstGenerationDate: stats?.firstGen || null,
    latestGenerationDate: stats?.latestGen || null,
    recentSamples,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Transactional merge of sourceCharacterId into targetCharacterId,
 * preserving all aliases, image associations, LoRAs, workflows, tags, collections, and notes.
 */
export function mergeCharacters(targetCharacterId: number, sourceCharacterId: number): CharacterProfile {
  if (targetCharacterId === sourceCharacterId) {
    throw new Error('Cannot merge a character into itself.');
  }

  const target = db.prepare('SELECT * FROM characters WHERE id = ?').get(targetCharacterId) as any;
  const source = db.prepare('SELECT * FROM characters WHERE id = ?').get(sourceCharacterId) as any;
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
      .all(sourceCharacterId) as any[];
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
      .all(sourceCharacterId) as any[];
    for (const ic of sourceImgs) {
      const existing = db
        .prepare('SELECT * FROM image_characters WHERE image_content_hash = ? AND character_id = ?')
        .get(ic.image_content_hash, targetCharacterId) as any;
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

/**
 * Deterministic Assisted Character Identification Engine.
 * Evaluates a single image or all indexed images against known Character LoRAs, Prompt Names/Aliases, and Workflows.
 * Never overwrites confirmed or rejected associations.
 */
export function runAssistedCharacterIdentificationForImage(imageId: number): number {
  const img = db
    .prepare(
      `SELECT i.id, i.content_hash, m.positive_prompt
       FROM images i
       LEFT JOIN image_metadata m ON m.image_id = i.id
       WHERE i.id = ?`
    )
    .get(imageId) as { id: number; content_hash: string; positive_prompt: string | null } | undefined;

  if (!img) return 0;

  const characters = db.prepare('SELECT id, name FROM characters').all() as { id: number; name: string }[];
  if (characters.length === 0) return 0;

  const imageLoras = (
    db
      .prepare('SELECT LOWER(lora_name) AS lname, lora_hash FROM image_loras WHERE image_id = ?')
      .all(img.id) as { lname: string; lora_hash: string | null }[]
  ).map((il) => ({
    lname: il.lname,
    baseKey: normalizeLoraBasenameKey(il.lname),
    hashLower: il.lora_hash ? il.lora_hash.trim().toLowerCase() : null,
  }));

  const imageWorkflows = db
    .prepare('SELECT workflow_id FROM image_workflows WHERE image_id = ?')
    .all(img.id) as { workflow_id: number }[];

  const insertSuggestion = db.prepare(`
    INSERT OR IGNORE INTO image_characters
      (image_id, image_content_hash, character_id, status, source, confidence, match_reason, appearance_label)
    VALUES (?, ?, ?, 'suggested', ?, ?, ?, ?)
  `);

  const insertConfirmedLora = db.prepare(`
    INSERT OR IGNORE INTO image_characters
      (image_id, image_content_hash, character_id, status, source, confidence, match_reason, appearance_label)
    VALUES (?, ?, ?, 'confirmed', 'lora_match', 1.0, ?, ?)
  `);

  const upgradeSuggestedToConfirmedLora = db.prepare(`
    UPDATE image_characters
    SET image_id = ?,
        status = 'confirmed',
        source = 'lora_match',
        confidence = 1.0,
        match_reason = ?,
        appearance_label = COALESCE(NULLIF(appearance_label, ''), ?),
        updated_at = datetime('now')
    WHERE image_content_hash = ? AND character_id = ? AND status = 'suggested'
  `);

  let createdCount = 0;

  for (const char of characters) {
    const existing = db
      .prepare('SELECT status FROM image_characters WHERE image_content_hash = ? AND character_id = ?')
      .get(img.content_hash, char.id) as { status: string } | undefined;

    // Never overwrite user-confirmed or explicitly rejected associations
    if (existing && existing.status !== 'suggested') continue;

    // 1. Check Linked Character LoRAs (Confidence 1.0 -> auto-confirm, including upgrading legacy 90% suggestions)
    const charLoras = db
      .prepare(
        'SELECT LOWER(lora_name) AS lname, lora_hash, appearance_label FROM character_loras WHERE character_id = ?'
      )
      .all(char.id) as { lname: string; lora_hash: string | null; appearance_label: string }[];

    let matched = false;
    for (const cl of charLoras) {
      const clBaseKey = normalizeLoraBasenameKey(cl.lname);
      const clHashLower = cl.lora_hash ? cl.lora_hash.trim().toLowerCase() : null;
      const hit = imageLoras.find(
        (il) =>
          il.lname === cl.lname ||
          (clBaseKey && il.baseKey === clBaseKey) ||
          (clHashLower && il.hashLower && clHashLower === il.hashLower)
      );
      if (hit) {
        const reason = `Auto-confirmed from linked character LoRA: ${hit.lname}`;
        const appearance = cl.appearance_label || 'Default';
        const info = existing
          ? upgradeSuggestedToConfirmedLora.run(
              img.id,
              reason,
              appearance,
              img.content_hash,
              char.id
            )
          : insertConfirmedLora.run(img.id, img.content_hash, char.id, reason, appearance);
        if (info.changes > 0) createdCount++;
        ensureCharacterPortraitIfUnset(char.id, img.id, img.content_hash);
        matched = true;
        break;
      }
    }
    if (matched || existing) continue;

    // 2. Check Positive Prompt for Character Name or Aliases (Confidence 0.75)
    if (img.positive_prompt && img.positive_prompt.trim().length > 0) {
      const aliases = db
        .prepare('SELECT alias FROM character_aliases WHERE character_id = ?')
        .all(char.id) as { alias: string }[];
      const terms = [char.name, ...aliases.map((a) => a.alias)].filter((t) => t.trim().length >= 3);

      for (const term of terms) {
        const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`(^|[^a-zA-Z0-9_])${escaped}([^a-zA-Z0-9_]|$)`, 'i');
        if (regex.test(img.positive_prompt)) {
          const info = insertSuggestion.run(
            img.id,
            img.content_hash,
            char.id,
            'prompt_alias',
            0.75,
            `Prompt text matched character name/alias: "${term}"`,
            null
          );
          if (info.changes > 0) createdCount++;
          matched = true;
          break;
        }
      }
    }
    if (matched) continue;

    // 3. Check Linked Character Workflows (Confidence 0.65)
    if (imageWorkflows.length > 0) {
      const charWfIds = new Set(
        (
          db
            .prepare('SELECT workflow_id FROM character_workflows WHERE character_id = ?')
            .all(char.id) as { workflow_id: number }[]
        ).map((w) => w.workflow_id)
      );
      for (const iw of imageWorkflows) {
        if (charWfIds.has(iw.workflow_id)) {
          const info = insertSuggestion.run(
            img.id,
            img.content_hash,
            char.id,
            'workflow_match',
            0.65,
            'Generated using a workflow linked to this character',
            null
          );
          if (info.changes > 0) createdCount++;
          break;
        }
      }
    }
  }

  return createdCount;
}

export function runAssistedCharacterIdentificationForAll(): number {
  const characters = db.prepare('SELECT id, name FROM characters').all() as {
    id: number;
    name: string;
  }[];
  if (characters.length === 0) return 0;

  const allImages = db
    .prepare(
      `SELECT i.id, i.content_hash, m.positive_prompt
       FROM images i
       LEFT JOIN image_metadata m ON m.image_id = i.id
       WHERE i.is_missing = 0`
    )
    .all() as { id: number; content_hash: string; positive_prompt: string | null }[];
  if (allImages.length === 0) return 0;

  // Bulk load character rules
  const charLorasByChar = new Map<
    number,
    { lname: string; baseName: string; hashLower: string | null; appearance_label: string }[]
  >();
  for (const cl of db
    .prepare(
      'SELECT character_id, LOWER(lora_name) AS lname, lora_hash, appearance_label FROM character_loras'
    )
    .all() as any[]) {
    const arr = charLorasByChar.get(cl.character_id) || [];
    arr.push({
      lname: cl.lname,
      baseName: normalizeLoraBasenameKey(cl.lname),
      hashLower: cl.lora_hash ? String(cl.lora_hash).trim().toLowerCase() : null,
      appearance_label: cl.appearance_label || 'Default',
    });
    charLorasByChar.set(cl.character_id, arr);
  }

  const charRegexesByChar = new Map<number, { term: string; regex: RegExp }[]>();
  const aliasesByChar = new Map<number, string[]>();
  for (const al of db.prepare('SELECT character_id, alias FROM character_aliases').all() as {
    character_id: number;
    alias: string;
  }[]) {
    const arr = aliasesByChar.get(al.character_id) || [];
    arr.push(al.alias);
    aliasesByChar.set(al.character_id, arr);
  }
  for (const char of characters) {
    const terms = [char.name, ...(aliasesByChar.get(char.id) || [])].filter(
      (t) => t.trim().length >= 3
    );
    charRegexesByChar.set(
      char.id,
      terms.map((term) => {
        const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return {
          term,
          regex: new RegExp(`(^|[^a-zA-Z0-9_])${escaped}([^a-zA-Z0-9_]|$)`, 'i'),
        };
      })
    );
  }

  const charWfsByChar = new Map<number, Set<number>>();
  for (const cw of db
    .prepare('SELECT character_id, workflow_id FROM character_workflows')
    .all() as { character_id: number; workflow_id: number }[]) {
    let set = charWfsByChar.get(cw.character_id);
    if (!set) {
      set = new Set<number>();
      charWfsByChar.set(cw.character_id, set);
    }
    set.add(cw.workflow_id);
  }

  // Bulk load existing association statuses so rejected/confirmed rows stay untouched while suggested LoRA rows can upgrade
  const existingAssocStatus = new Map<string, string>();
  for (const r of db
    .prepare('SELECT image_content_hash, character_id, status FROM image_characters')
    .all() as { image_content_hash: string; character_id: number; status: string }[]) {
    existingAssocStatus.set(`${r.image_content_hash}:${r.character_id}`, r.status);
  }

  const lorasByImageId = new Map<
    number,
    { lname: string; baseName: string; hashLower: string | null }[]
  >();
  for (const il of db
    .prepare('SELECT image_id, LOWER(lora_name) AS lname, lora_hash FROM image_loras')
    .all() as any[]) {
    const arr = lorasByImageId.get(il.image_id) || [];
    arr.push({
      lname: il.lname,
      baseName: normalizeLoraBasenameKey(il.lname),
      hashLower: il.lora_hash ? String(il.lora_hash).trim().toLowerCase() : null,
    });
    lorasByImageId.set(il.image_id, arr);
  }

  const wfsByImageId = new Map<number, number[]>();
  for (const iw of db
    .prepare('SELECT image_id, workflow_id FROM image_workflows')
    .all() as { image_id: number; workflow_id: number }[]) {
    const arr = wfsByImageId.get(iw.image_id) || [];
    arr.push(iw.workflow_id);
    wfsByImageId.set(iw.image_id, arr);
  }

  const insertSuggestion = db.prepare(`
    INSERT OR IGNORE INTO image_characters
      (image_id, image_content_hash, character_id, status, source, confidence, match_reason, appearance_label)
    VALUES (?, ?, ?, 'suggested', ?, ?, ?, ?)
  `);

  const insertConfirmedLora = db.prepare(`
    INSERT OR IGNORE INTO image_characters
      (image_id, image_content_hash, character_id, status, source, confidence, match_reason, appearance_label)
    VALUES (?, ?, ?, 'confirmed', 'lora_match', 1.0, ?, ?)
  `);

  const upgradeSuggestedToConfirmedLora = db.prepare(`
    UPDATE image_characters
    SET image_id = ?,
        status = 'confirmed',
        source = 'lora_match',
        confidence = 1.0,
        match_reason = ?,
        appearance_label = COALESCE(NULLIF(appearance_label, ''), ?),
        updated_at = datetime('now')
    WHERE image_content_hash = ? AND character_id = ? AND status = 'suggested'
  `);

  let totalSuggested = 0;
  const tx = db.transaction(() => {
    for (const img of allImages) {
      const imageLoras = lorasByImageId.get(img.id) || [];
      const imageWorkflows = wfsByImageId.get(img.id) || [];

      for (const char of characters) {
        const assocKey = `${img.content_hash}:${char.id}`;
        const existingStatus = existingAssocStatus.get(assocKey);
        if (existingStatus && existingStatus !== 'suggested') continue;

        // 1. Check Linked Character LoRAs (Confidence 1.0 -> auto-confirm, upgrading legacy suggestions)
        const charLoras = charLorasByChar.get(char.id) || [];
        let matched = false;
        for (const cl of charLoras) {
          const hit = imageLoras.find(
            (il) =>
              il.lname === cl.lname ||
              (cl.baseName && il.baseName === cl.baseName) ||
              (cl.hashLower && il.hashLower && cl.hashLower === il.hashLower)
          );
          if (hit) {
            const reason = `Auto-confirmed from linked character LoRA: ${hit.lname}`;
            const info = existingStatus
              ? upgradeSuggestedToConfirmedLora.run(
                  img.id,
                  reason,
                  cl.appearance_label,
                  img.content_hash,
                  char.id
                )
              : insertConfirmedLora.run(
                  img.id,
                  img.content_hash,
                  char.id,
                  reason,
                  cl.appearance_label
                );
            if (info.changes > 0) totalSuggested++;
            existingAssocStatus.set(assocKey, 'confirmed');
            ensureCharacterPortraitIfUnset(char.id, img.id, img.content_hash);
            matched = true;
            break;
          }
        }
        if (matched || existingStatus) continue;

        // 2. Check Positive Prompt for Character Name or Aliases (Confidence 0.75)
        if (img.positive_prompt && img.positive_prompt.trim().length > 0) {
          const regexes = charRegexesByChar.get(char.id) || [];
          for (const { term, regex } of regexes) {
            if (regex.test(img.positive_prompt)) {
              const info = insertSuggestion.run(
                img.id,
                img.content_hash,
                char.id,
                'prompt_alias',
                0.75,
                `Prompt text matched character name/alias: "${term}"`,
                null
              );
              if (info.changes > 0) totalSuggested++;
              matched = true;
              break;
            }
          }
        }
        if (matched) continue;

        // 3. Check Linked Character Workflows (Confidence 0.65)
        if (imageWorkflows.length > 0) {
          const charWfIds = charWfsByChar.get(char.id);
          if (charWfIds) {
            for (const wfId of imageWorkflows) {
              if (charWfIds.has(wfId)) {
                const info = insertSuggestion.run(
                  img.id,
                  img.content_hash,
                  char.id,
                  'workflow_match',
                  0.65,
                  'Generated using a workflow linked to this character',
                  null
                );
                if (info.changes > 0) totalSuggested++;
                break;
              }
            }
          }
        }
      }
    }
  });
  tx();
  return totalSuggested;
}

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
