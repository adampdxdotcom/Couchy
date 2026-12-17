import { db } from '../../db.ts';
import type {
  CharacterProfile,
  ImageCollectionItem,
  ImageTagItem,
  LoraCategory,
} from '../../../shared/types.ts';
import { normalizePortraitCrop } from '../../../shared/utils.ts';
import { getOrBuildStampedCatalog } from '../stampedCatalogCache.ts';
import {
  resolveCharacterPortraitId,
  resolveCharacterPortraitIdsBatch,
} from './characterPortraitService.ts';

interface CharacterTableRow {
  id: number;
  name: string;
  description: string | null;
  physical_description: string | null;
  notes: string | null;
  portrait_image_id: number | null;
  portrait_content_hash: string | null;
  portrait_crop_json: string | null;
  allow_civitai_share: number | null;
  is_retired: number | null;
  retired_at: string | null;
  created_at: string;
  updated_at: string;
  resolved_portrait_id: number | null;
}

interface RawCharacterLoraRow {
  id: number;
  modelId: number | null;
  loraName: string;
  loraHash: string | null;
  loraCategory: LoraCategory;
  appearanceLabel: string;
  triggerWord: string;
  notes: string;
  isInstalled: number;
  downloadFilePath: string | null;
}

interface CharacterStatsRow {
  characterId?: number;
  confirmedCount: number | null;
  suggestedCount: number | null;
  avgRating: number | null;
  firstGen: string | null;
  latestGen: string | null;
}

type CharacterWorkflowItem = CharacterProfile['workflows'][number];
type CharacterLoraItem = CharacterProfile['loras'][number];

function enrichCharacterLora(raw: RawCharacterLoraRow): CharacterLoraItem {
  const { downloadFilePath, isInstalled: rawInstalled, ...rest } = raw;
  const isInstalled = Boolean(rawInstalled);
  return {
    ...rest,
    isInstalled,
    isDownloadedPendingImport: Boolean(!isInstalled && downloadFilePath),
  };
}

function formatRecentSample(s: {
  id: number;
  filename: string;
  contentHash: string | null;
  positivePrompt: string | null;
}) {
  const hashParam = s.contentHash ? `?h=${String(s.contentHash).slice(0, 12)}` : '';
  return {
    id: Number(s.id),
    filename: s.filename,
    thumbnailUrl: `/api/images/${s.id}/thumbnail${hashParam}`,
    positivePrompt: s.positivePrompt ?? null,
  };
}

/** Shared assembler for both batched list hydration and single-character lookup. */
function assembleCharacterProfile(
  row: CharacterTableRow,
  deps: {
    portraitId: number | null;
    aliases: { id: number; alias: string }[];
    loras: CharacterLoraItem[];
    workflows: CharacterWorkflowItem[];
    tags: ImageTagItem[];
    collections: ImageCollectionItem[];
    stats?: CharacterStatsRow;
    recentSamples: NonNullable<CharacterProfile['recentSamples']>;
  }
): CharacterProfile {
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    physicalDescription: row.physical_description || '',
    notes: row.notes || '',
    portraitImageId: deps.portraitId,
    portraitContentHash: row.portrait_content_hash || null,
    portraitThumbnailUrl: deps.portraitId ? `/api/images/${deps.portraitId}/thumbnail` : null,
    portraitCrop: normalizePortraitCrop(row.portrait_crop_json),
    allowCivitaiShare: Boolean(row.allow_civitai_share),
    isRetired: Boolean(row.is_retired),
    retiredAt: row.retired_at || null,
    aliases: deps.aliases,
    loras: deps.loras,
    workflows: deps.workflows,
    tags: deps.tags,
    collections: deps.collections,
    confirmedImageCount: Number(deps.stats?.confirmedCount || 0),
    suggestedImageCount: Number(deps.stats?.suggestedCount || 0),
    averageRating: Number(deps.stats?.avgRating ? Number(deps.stats.avgRating).toFixed(2) : 0),
    firstGenerationDate: deps.stats?.firstGen || null,
    latestGenerationDate: deps.stats?.latestGen || null,
    recentSamples: deps.recentSamples,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Lists all characters with fully batched queries (zero N+1 lookups, including fallback portraits)
 * backed by the stamped catalog cache.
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
      .all() as CharacterTableRow[];

    if (rows.length === 0) return [];

    const portraitIdsByChar = resolveCharacterPortraitIdsBatch(rows);

    const aliasesByChar = new Map<number, { id: number; alias: string }[]>();
    for (const a of db
      .prepare('SELECT character_id AS characterId, id, alias FROM character_aliases ORDER BY alias ASC')
      .all() as { characterId: number; id: number; alias: string }[]) {
      const arr = aliasesByChar.get(a.characterId);
      const item = { id: a.id, alias: a.alias };
      if (arr) arr.push(item);
      else aliasesByChar.set(a.characterId, [item]);
    }

    const lorasByChar = new Map<number, CharacterLoraItem[]>();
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
      .all() as Array<RawCharacterLoraRow & { characterId: number }>) {
      const { characterId, ...rest } = l;
      const enriched = enrichCharacterLora(rest);
      const arr = lorasByChar.get(characterId);
      if (arr) arr.push(enriched);
      else lorasByChar.set(characterId, [enriched]);
    }

    const workflowsByChar = new Map<number, CharacterWorkflowItem[]>();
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
      .all() as Array<CharacterWorkflowItem & { characterId: number }>) {
      const { characterId, ...rest } = wf;
      const arr = workflowsByChar.get(characterId);
      if (arr) arr.push(rest);
      else workflowsByChar.set(characterId, [rest]);
    }

    const tagsByChar = new Map<number, ImageTagItem[]>();
    for (const t of db
      .prepare(
        `
        SELECT ct.character_id AS characterId, t.id, t.name, t.color
        FROM character_tags ct
        JOIN tags t ON t.id = ct.tag_id
      `
      )
      .all() as Array<ImageTagItem & { characterId: number }>) {
      const { characterId, ...rest } = t;
      const arr = tagsByChar.get(characterId);
      if (arr) arr.push(rest);
      else tagsByChar.set(characterId, [rest]);
    }

    const colsByChar = new Map<number, ImageCollectionItem[]>();
    for (const col of db
      .prepare(
        `
        SELECT cc.character_id AS characterId, col.id, col.name
        FROM character_collections cc
        JOIN collections col ON col.id = cc.collection_id
      `
      )
      .all() as Array<ImageCollectionItem & { characterId: number }>) {
      const { characterId, ...rest } = col;
      const arr = colsByChar.get(characterId);
      if (arr) arr.push(rest);
      else colsByChar.set(characterId, [rest]);
    }

    const statsByChar = new Map<number, CharacterStatsRow>();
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
      .all() as Array<CharacterStatsRow & { characterId: number }>) {
      statsByChar.set(st.characterId, st);
    }

    const samplesByChar = new Map<number, NonNullable<CharacterProfile['recentSamples']>>();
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
      const entry = formatRecentSample(s);
      const arr = samplesByChar.get(s.characterId);
      if (arr) arr.push(entry);
      else samplesByChar.set(s.characterId, [entry]);
    }

    return rows.map((row) =>
      assembleCharacterProfile(row, {
        portraitId: portraitIdsByChar.get(row.id) ?? null,
        aliases: aliasesByChar.get(row.id) || [],
        loras: lorasByChar.get(row.id) || [],
        workflows: workflowsByChar.get(row.id) || [],
        tags: tagsByChar.get(row.id) || [],
        collections: colsByChar.get(row.id) || [],
        stats: statsByChar.get(row.id),
        recentSamples: samplesByChar.get(row.id) || [],
      })
    );
  });
}

/** Fetches and hydrates a single character profile by ID. */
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
    .get(characterId) as CharacterTableRow | undefined;

  if (!row) return null;

  const aliases = db
    .prepare('SELECT id, alias FROM character_aliases WHERE character_id = ? ORDER BY alias ASC')
    .all(row.id) as { id: number; alias: string }[];

  const loras = (
    db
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
      .all(row.id) as RawCharacterLoraRow[]
  ).map(enrichCharacterLora);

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
    .all(row.id) as CharacterWorkflowItem[];

  const tags = db
    .prepare(
      `
      SELECT t.id, t.name, t.color
      FROM character_tags ct
      JOIN tags t ON t.id = ct.tag_id
      WHERE ct.character_id = ?
    `
    )
    .all(row.id) as ImageTagItem[];

  const collections = db
    .prepare(
      `
      SELECT col.id, col.name
      FROM character_collections cc
      JOIN collections col ON col.id = cc.collection_id
      WHERE cc.character_id = ?
    `
    )
    .all(row.id) as ImageCollectionItem[];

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
    .get(row.id) as CharacterStatsRow | undefined;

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
  ).map(formatRecentSample);

  return assembleCharacterProfile(row, {
    portraitId: resolveCharacterPortraitId(row),
    aliases,
    loras,
    workflows,
    tags,
    collections,
    stats,
    recentSamples,
  });
}
