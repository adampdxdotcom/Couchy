import { db } from '../db.ts';
import { resolveClosestAspectRatio } from '../../shared/utils.ts';
import { normalizeLoraMatchKey } from './llm/llmPromptUtils.ts';
import type { BaseModelCandidate } from './randomRollPromptService.ts';
import {
  computeSublinearPopularityWeight,
  filterCompatibleBaseGroup,
  getCheckpointCooldownTier,
  getRecentCharacterIds,
  getRecentLoraKeys,
  isIdentityOrDemographicTag,
  pickWeightedItem,
} from './randomRollWeighting.ts';

export function selectRolledCharacter(preferredCharacterId?: number | null) {
  let picked:
    | {
        id: number;
        name: string;
        description: string;
        physical_description: string;
        usage_count?: number;
        fav_count?: number;
      }
    | undefined;

  if (
    preferredCharacterId !== undefined &&
    preferredCharacterId !== null &&
    Number.isFinite(Number(preferredCharacterId)) &&
    Number(preferredCharacterId) > 0
  ) {
    picked = db
      .prepare(
        `SELECT id, name, description, physical_description
         FROM characters
         WHERE id = ?`
      )
      .get(Number(preferredCharacterId)) as
      | {
          id: number;
          name: string;
          description: string;
          physical_description: string;
        }
      | undefined;

    if (!picked) {
      throw new Error(`Selected character #${preferredCharacterId} was not found.`);
    }
  } else {
    const rows = db
      .prepare(
        `SELECT
           c.id,
           c.name,
           c.description,
           c.physical_description,
           COUNT(DISTINCT CASE WHEN i.id IS NOT NULL THEN ic.image_content_hash END) AS usage_count,
           COUNT(DISTINCT CASE WHEN i.id IS NOT NULL AND COALESCE(r.is_favorite, 0) = 1 THEN ic.image_content_hash END) AS fav_count
         FROM characters c
         LEFT JOIN image_characters ic ON ic.character_id = c.id AND ic.status = 'confirmed'
         LEFT JOIN images i ON i.content_hash = ic.image_content_hash
           AND i.is_missing = 0
           AND COALESCE(i.is_uploaded_reference, 0) = 0
         LEFT JOIN ratings r ON r.content_hash = i.content_hash
         WHERE (COALESCE(r.is_rejected, 0) = 0 OR i.id IS NULL)
           AND COALESCE(c.is_retired, 0) = 0
           AND EXISTS (
             SELECT 1
             FROM character_loras cl
             JOIN models m ON m.id = cl.model_id OR LOWER(m.filename) = LOWER(cl.lora_name)
             WHERE cl.character_id = c.id
               AND COALESCE(m.is_installed, 0) = 1
               AND COALESCE(m.is_hidden, 0) = 0
           )
         GROUP BY c.id`
      )
      .all() as Array<{
      id: number;
      name: string;
      description: string;
      physical_description: string;
      usage_count: number;
      fav_count: number;
    }>;

    if (rows.length === 0) {
      throw new Error('No characters with an installed LoRA are available for Random Roll.');
    }

    const recentChars = getRecentCharacterIds();
    picked = pickWeightedItem(
      rows.map((row) => ({
        item: row,
        weight: computeSublinearPopularityWeight(
          Number(row.usage_count || 0),
          Number(row.fav_count || 0),
          rows.length > 1 && recentChars.includes(row.id)
        ),
      }))
    )!;
  }

  // Pick among installed character LoRAs attached to this character
  const charLoras = db
    .prepare(
      `SELECT
         cl.lora_name,
         COALESCE(NULLIF(TRIM(cl.trigger_word), ''), m.trigger_word, '') AS trigger_word,
         m.base_model,
         COALESCE(m.default_model_strength, 1.0) AS default_model_strength,
         COALESCE(m.default_clip_strength, 1.0) AS default_clip_strength
       FROM character_loras cl
       JOIN models m ON m.id = cl.model_id OR LOWER(m.filename) = LOWER(cl.lora_name)
       WHERE cl.character_id = ?
         AND COALESCE(m.is_installed, 0) = 1
       GROUP BY cl.id`
    )
    .all(picked.id) as Array<{
    lora_name: string;
    trigger_word: string;
    base_model: string | null;
    default_model_strength: number;
    default_clip_strength: number;
  }>;

  const installedCharLora =
    charLoras.length > 0 ? charLoras[Math.floor(Math.random() * charLoras.length)] : null;
  return { character: picked, charLora: installedCharLora };
}

/**
 * Returns mention-enabled, installed, non-hidden base models that have a populated
 * Model Details & Strengths description, filtered to match the active architecture group.
 */
export function getEligibleDescribedCheckpoints(preferredBaseGroup: string): BaseModelCandidate[] {
  const rows = db
    .prepare(
      `SELECT
         m.filename,
         m.name,
         m.nickname,
         m.base_model,
         TRIM(COALESCE(m.llm_description, '')) AS llm_description,
         COUNT(DISTINCT i.id) AS usage_count,
         COUNT(DISTINCT CASE WHEN COALESCE(r.is_favorite, 0) = 1 THEN i.id END) AS fav_count
       FROM models m
       LEFT JOIN image_metadata im ON LOWER(im.checkpoint_name) = LOWER(m.filename)
       LEFT JOIN images i ON i.id = im.image_id AND i.is_missing = 0 AND COALESCE(i.is_uploaded_reference, 0) = 0
       LEFT JOIN ratings r ON r.content_hash = i.content_hash
       WHERE m.model_type IN ('checkpoint', 'diffusion')
         AND COALESCE(m.is_installed, 0) = 1
         AND COALESCE(m.is_hidden, 0) = 0
         AND COALESCE(m.mention_enabled, 0) = 1
         AND TRIM(COALESCE(m.llm_description, '')) != ''
         AND (COALESCE(r.is_rejected, 0) = 0 OR i.id IS NULL)
       GROUP BY m.id`
    )
    .all() as BaseModelCandidate[];

  if (rows.length === 0) return [];
  return filterCompatibleBaseGroup(rows, preferredBaseGroup);
}

/**
 * Picks a fallback checkpoint using popularity + favorites with a soft cooldown
 * (down-weights recent picks instead of banning them so 2-3 model pools stay valid).
 */
export function pickWeightedCheckpointFallback(
  candidates: BaseModelCandidate[],
  fallbackCheckpoint: string | null
): string | null {
  if (candidates.length === 0) return fallbackCheckpoint;

  const picked = pickWeightedItem(
    candidates.map((r) => {
      const baseWeight = computeSublinearPopularityWeight(
        Number(r.usage_count || 0),
        Number(r.fav_count || 0)
      );
      const tier = candidates.length > 1 ? getCheckpointCooldownTier(r.filename) : 0;
      const softCooldown = tier === 1 ? 0.25 : tier === 2 ? 0.6 : 1;
      return {
        item: r,
        weight: Math.max(0.05, baseWeight * softCooldown),
      };
    })
  );

  return picked?.filename || fallbackCheckpoint;
}

export function selectRolledStyleLoras(baseGroup: string): Array<{
  filename: string;
  baseModel: string | null;
  triggerWord: string;
  modelStrength: number;
  clipStrength: number;
}> {
  // 10% 0 style LoRAs (char LoRA only), 45% 1 style LoRA (2 total), 45% 2 style LoRAs (3 total)
  const roll = Math.random();
  const targetCount = roll < 0.1 ? 0 : roll < 0.55 ? 1 : 2;
  if (targetCount === 0) return [];

  const rows = db
    .prepare(
      `SELECT
         m.filename,
         m.base_model,
         COALESCE(m.trigger_word, '') AS trigger_word,
         COALESCE(m.default_model_strength, 1.0) AS default_model_strength,
         COALESCE(m.default_clip_strength, 1.0) AS default_clip_strength,
         COUNT(DISTINCT i.id) AS usage_count,
         COUNT(DISTINCT CASE WHEN COALESCE(r.is_favorite, 0) = 1 THEN i.id END) AS fav_count
       FROM models m
       LEFT JOIN image_loras il ON LOWER(il.lora_name) = LOWER(m.filename)
       LEFT JOIN images i ON i.id = il.image_id AND i.is_missing = 0 AND COALESCE(i.is_uploaded_reference, 0) = 0
       LEFT JOIN ratings r ON r.content_hash = i.content_hash
       WHERE m.model_type = 'lora'
         AND COALESCE(m.is_installed, 0) = 1
         AND COALESCE(m.is_hidden, 0) = 0
         AND COALESCE(m.mention_enabled, 0) = 1
         AND LOWER(COALESCE(m.lora_category, 'unclassified')) != 'character'
         AND NOT EXISTS (
           SELECT 1 FROM character_loras cl
           WHERE cl.model_id = m.id OR LOWER(cl.lora_name) = LOWER(m.filename)
         )
         AND (COALESCE(r.is_rejected, 0) = 0 OR i.id IS NULL)
       GROUP BY m.id`
    )
    .all() as Array<{
    filename: string;
    base_model: string | null;
    trigger_word: string;
    default_model_strength: number;
    default_clip_strength: number;
    usage_count: number;
    fav_count: number;
  }>;

  const pool = [...filterCompatibleBaseGroup(rows, baseGroup)];
  const recentLoras = getRecentLoraKeys();
  const selected: Array<{
    filename: string;
    baseModel: string | null;
    triggerWord: string;
    modelStrength: number;
    clipStrength: number;
  }> = [];

  while (selected.length < targetCount && pool.length > 0) {
    const picked = pickWeightedItem(
      pool.map((r) => ({
        item: r,
        weight: computeSublinearPopularityWeight(
          Number(r.usage_count || 0),
          Number(r.fav_count || 0),
          pool.length > 2 && recentLoras.includes(normalizeLoraMatchKey(r.filename))
        ),
      }))
    );
    if (!picked) break;
    selected.push({
      filename: picked.filename,
      baseModel: picked.base_model,
      triggerWord: picked.trigger_word || '',
      modelStrength: Number(picked.default_model_strength ?? 1.0),
      clipStrength: Number(picked.default_clip_strength ?? 1.0),
    });
    const idx = pool.findIndex((p) => p.filename === picked.filename);
    if (idx >= 0) pool.splice(idx, 1);
  }

  return selected;
}

export function selectRolledTags(desiredCount = 5): string[] {
  const userTagRows = db
    .prepare(
      `SELECT t.name AS tag, COUNT(*) AS usage_count
       FROM image_tags it
       JOIN tags t ON t.id = it.tag_id
       JOIN images i ON i.content_hash = it.image_content_hash AND i.is_missing = 0
       LEFT JOIN ratings r ON r.content_hash = i.content_hash
       WHERE COALESCE(r.is_rejected, 0) = 0
       GROUP BY t.id
       ORDER BY usage_count DESC
       LIMIT 60`
    )
    .all() as Array<{ tag: string; usage_count: number }>;

  const visualTagRows = db
    .prepare(
      `SELECT ivt.tag AS tag, COUNT(*) AS usage_count
       FROM image_visual_tags ivt
       JOIN images i ON i.content_hash = ivt.image_content_hash AND i.is_missing = 0
       LEFT JOIN ratings r ON r.content_hash = i.content_hash
       WHERE COALESCE(r.is_rejected, 0) = 0
         AND LENGTH(TRIM(ivt.tag)) >= 3
       GROUP BY LOWER(ivt.tag)
       ORDER BY usage_count DESC
       LIMIT 80`
    )
    .all() as Array<{ tag: string; usage_count: number }>;

  const tagMap = new Map<string, { label: string; count: number }>();

  for (const row of [...userTagRows, ...visualTagRows]) {
    const clean = row.tag.trim();
    const key = clean.toLowerCase();
    // Skip gender, race/ethnicity, hair/eye, and body tags so rolled motifs never override the subject
    if (!clean || isIdentityOrDemographicTag(clean)) continue;
    const prev = tagMap.get(key);
    tagMap.set(key, {
      label: prev?.label || clean,
      count: (prev?.count || 0) + Number(row.usage_count || 0),
    });
  }

  const pool = Array.from(tagMap.values());
  const chosen: string[] = [];
  while (chosen.length < desiredCount && pool.length > 0) {
    const picked = pickWeightedItem(
      pool.map((t) => ({
        item: t,
        weight: computeSublinearPopularityWeight(t.count),
      }))
    );
    if (!picked) break;
    chosen.push(picked.label);
    const idx = pool.findIndex((p) => p.label.toLowerCase() === picked.label.toLowerCase());
    if (idx >= 0) pool.splice(idx, 1);
  }

  return chosen;
}

export function selectRolledAspectRatio(fallbackRatio: string | null): string {
  const rows = db
    .prepare(
      `SELECT i.width, i.height, COALESCE(r.is_favorite, 0) AS is_fav
       FROM images i
       LEFT JOIN ratings r ON r.content_hash = i.content_hash
       WHERE i.is_missing = 0
         AND COALESCE(i.is_uploaded_reference, 0) = 0
         AND COALESCE(r.is_rejected, 0) = 0
         AND i.width > 0
         AND i.height > 0`
    )
    .all() as Array<{ width: number; height: number; is_fav: number }>;

  if (rows.length === 0) {
    return fallbackRatio || '2:3 (Portrait Photo)';
  }

  const ratioCounts = new Map<string, { usage: number; fav: number }>();
  for (const row of rows) {
    const preset = resolveClosestAspectRatio(row.width, row.height);
    const cur = ratioCounts.get(preset) || { usage: 0, fav: 0 };
    cur.usage += 1;
    if (row.is_fav) cur.fav += 1;
    ratioCounts.set(preset, cur);
  }

  return (
    pickWeightedItem(
      Array.from(ratioCounts.entries()).map(([ratio, stats]) => ({
        item: ratio,
        weight: computeSublinearPopularityWeight(stats.usage, stats.fav),
      }))
    ) ||
    fallbackRatio ||
    '2:3 (Portrait Photo)'
  );
}
