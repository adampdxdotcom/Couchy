import fs from 'fs';
import path from 'path';
import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { resolveImageDiskPath } from '../scannerService.ts';
import {
  ensureTaggerModelDownloaded,
  getOrCreateSession,
  getTaggerSettings,
  isTaggerModelDownloaded,
  loadTagDefinitions,
  preprocessImageToTensor,
  runWd14RawInference,
} from './wd14ModelRuntime.ts';
import type { VisualTagItem } from '../../../shared/types.ts';

const OUTFIT_COLOR_TAG_REGEX =
  /\b(?:red|blue|black|white|pink|green|yellow|purple|orange|brown|grey|gray|silver|gold|golden|aqua|cyan|teal|navy|maroon|burgundy|crimson|violet|lavender|beige|tan|cream|ivory|multicolored|two-tone|striped|plaid|polka dot|floral|checkered|camouflage|sheer|see-through|lace|leather|latex|denim|silk|satin)\s+(?:dress|shirt|T-shirt|blouse|top|crop top|tank top|sweater|hoodie|jacket|coat|blazer|cardigan|suit|vest|skirt|miniskirt|pants|jeans|shorts|trousers|leggings|bikini|swimsuit|one-piece swimsuit|swimwear|bra|panties|underwear|lingerie|bodysuit|leotard|corset|bustier|negligee|nightgown|pajamas|robe|kimono|yukata|cheongsam|apron|maid headdress|uniform|school uniform|serafuku|sailor collar|necktie|bowtie|ribbon|bow|scarf|choker|collar|gloves|sleeves|stockings|thighhighs|pantyhose|socks|kneehighs|footwear|shoes|heels|high heels|boots|sandals|sneakers|hat|cap|beret|headband|hairband|glasses|sunglasses|earrings|necklace|bracelet|belt|bag|handbag|umbrella|cape|cloak)\b/i;

// Unambiguous exposure/undress cues (separate from clothed traits like "breasts" alone)
const STRONG_EXPOSURE_TRIGGER_REGEX =
  /^(?:nude|completely nude|naked|topless|bottomless|nipples|areolae|areola|pussy|vaginal|penis|testicles|anus|pubic hair|crotch|uncensored|no bra|no panties|no underwear|panties aside|clothes lift|shirt lift|skirt lift|dress lift|bra lift|clothing aside|undressing|underboob|sideboob|spread legs|see-through|bare breasts|erection)$/i;

const REPORTABLE_ANATOMY_EXPOSURE_REGEX =
  /^(?:nude|completely nude|naked|topless|bottomless|nipples|areolae|areola|breasts|small breasts|medium breasts|large breasts|huge breasts|pussy|vaginal|penis|testicles|anus|ass|buttocks|pubic hair|crotch|uncensored|no bra|no panties|no underwear|panties aside|clothes lift|shirt lift|skirt lift|dress lift|bra lift|clothing aside|undressing|underboob|sideboob|spread legs|see-through|bare breasts|erection|cum|lactation)$/i;

export interface Wd14ExposureCues {
  hasNudityOrExplicit: boolean;
  explicitScore: number;
  questionableScore: number;
  exposureTags: string[];
  highConfidenceTags: string[];
}

/**
 * Runs WD14 v3 ONNX strictly as an uncensored NSFW rating & anatomical exposure sensor
 * without leaking general Danbooru scene/prop tags into Vision LLM prompts.
 */
export async function detectExposureCuesWithWd14(
  imageBuffer: Buffer
): Promise<Wd14ExposureCues> {
  const { probs, tagsList } = await runWd14RawInference(imageBuffer);
  const limit = Math.min(probs.length, tagsList.length);

  let explicitScore = 0;
  let questionableScore = 0;
  let hasStrongTrigger = false;
  const matchedAll: Array<{ tag: string; score: number }> = [];

  for (let i = 0; i < limit; i++) {
    const def = tagsList[i];
    const score = probs[i];
    if (def.category === 9) {
      if (def.name === 'explicit') explicitScore = score;
      else if (def.name === 'questionable') questionableScore = score;
      continue;
    }

    if (score < 0.25) continue;
    const cleanTag = def.name.replace(/_/g, ' ');
    if (STRONG_EXPOSURE_TRIGGER_REGEX.test(cleanTag) && score >= 0.28) {
      hasStrongTrigger = true;
    }
    if (REPORTABLE_ANATOMY_EXPOSURE_REGEX.test(cleanTag)) {
      matchedAll.push({ tag: cleanTag, score });
    }
  }

  matchedAll.sort((a, b) => b.score - a.score);
  const hasNudityOrExplicit =
    explicitScore >= 0.35 || questionableScore >= 0.45 || hasStrongTrigger;

  const exposureTags = hasNudityOrExplicit
    ? matchedAll.slice(0, 14).map((m) => m.tag)
    : [];

  const highConfidenceTags = hasNudityOrExplicit
    ? matchedAll
        .filter((m) => m.score >= 0.48 && STRONG_EXPOSURE_TRIGGER_REGEX.test(m.tag))
        .slice(0, 8)
        .map((m) => m.tag)
    : [];

  return {
    hasNudityOrExplicit,
    explicitScore: Math.round(explicitScore * 1000) / 1000,
    questionableScore: Math.round(questionableScore * 1000) / 1000,
    exposureTags,
    highConfidenceTags,
  };
}

/**
 * Runs WD14 v3 ONNX inference directly on an in-memory image Buffer (for on-demand image interrogation)
 * without requiring the image to be indexed in the gallery database.
 */
export async function interrogateImageBufferWithWd14(
  imageBuffer: Buffer,
  customThreshold?: number
): Promise<VisualTagItem[]> {
  const settings = getTaggerSettings();
  const threshold = customThreshold ?? Math.min(settings.threshold, 0.25);
  // Allow compound clothing/outfit color tags at a slightly lower threshold (0.18) so garment colors aren't dropped
  const outfitColorThreshold = Math.min(threshold, 0.18);

  const { probs, tagsList } = await runWd14RawInference(imageBuffer);

  const matched: VisualTagItem[] = [];
  const limit = Math.min(probs.length, tagsList.length);

  for (let i = 0; i < limit; i++) {
    const def = tagsList[i];
    if (def.category === 9) continue; // skip general/sensitive/explicit meta-rating category
    const score = probs[i];
    const cleanTagName = def.name.replace(/_/g, ' ');
    const effectiveThreshold = OUTFIT_COLOR_TAG_REGEX.test(cleanTagName)
      ? outfitColorThreshold
      : threshold;

    if (score >= effectiveThreshold) {
      matched.push({
        tag: cleanTagName,
        confidence: Math.round(score * 1000) / 1000,
      });
    }
  }

  matched.sort((a, b) => b.confidence - a.confidence);
  return matched.slice(0, 55);
}

/**
 * Resolves the fastest readable image path for tagging (prefers WebP thumbnail, falls back to original file).
 */
function resolveReadableImagePath(imgRow: {
  relative_path: string;
  thumbnail_path: string | null;
  is_uploaded_reference?: number;
}): string | null {
  if (imgRow.thumbnail_path) {
    const thumbAbs = path.isAbsolute(imgRow.thumbnail_path)
      ? imgRow.thumbnail_path
      : path.join(appConfig.thumbnailPath, path.basename(imgRow.thumbnail_path));
    if (fs.existsSync(thumbAbs)) return thumbAbs;
  }

  const origAbs = resolveImageDiskPath(imgRow);
  if (fs.existsSync(origAbs)) return origAbs;

  return null;
}

/**
 * Runs WD14 ONNX inference on a single image row and persists extracted visual tags to SQLite.
 */
export async function tagSingleImageById(
  imageId: number,
  forceEvenIfDisabled = false
): Promise<VisualTagItem[]> {
  const settings = getTaggerSettings();
  if (!settings.enabled && !forceEvenIfDisabled) return [];

  if (!isTaggerModelDownloaded()) {
    const ok = await ensureTaggerModelDownloaded();
    if (!ok) return [];
  }

  const imgRow = db
    .prepare(
      'SELECT id, content_hash, relative_path, thumbnail_path, COALESCE(is_uploaded_reference, 0) AS is_uploaded_reference FROM images WHERE id = ? AND is_missing = 0'
    )
    .get(imageId) as
    | {
        id: number;
        content_hash: string;
        relative_path: string;
        thumbnail_path: string | null;
        is_uploaded_reference: number;
      }
    | undefined;

  if (!imgRow) return [];

  const readablePath = resolveReadableImagePath(imgRow);
  if (!readablePath) {
    db.prepare("UPDATE images SET visual_tags_scanned_at = datetime('now') WHERE id = ?").run(
      imgRow.id
    );
    return [];
  }

  const session = await getOrCreateSession(settings.device);
  const tagsList = loadTagDefinitions();
  const inputTensor = await preprocessImageToTensor(readablePath);

  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  const results = await session.run({ [inputName]: inputTensor });
  const probs = results[outputName].data as Float32Array;

  const matched: VisualTagItem[] = [];
  const limit = Math.min(probs.length, tagsList.length);

  for (let i = 0; i < limit; i++) {
    const def = tagsList[i];
    // Skip category 9 (rating tags like general/sensitive/questionable/explicit)
    if (def.category === 9) continue;
    const score = probs[i];
    if (score >= settings.threshold) {
      matched.push({
        tag: def.name,
        confidence: Math.round(score * 1000) / 1000,
      });
    }
  }

  // Sort by highest confidence first and cap at top 45 visual tags per image
  matched.sort((a, b) => b.confidence - a.confidence);
  const topTags = matched.slice(0, 45);

  const saveTx = db.transaction(() => {
    db.prepare('DELETE FROM image_visual_tags WHERE image_content_hash = ?').run(
      imgRow.content_hash
    );
    const ins = db.prepare(`
      INSERT INTO image_visual_tags (image_content_hash, image_id, tag, confidence)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(image_content_hash, tag) DO UPDATE SET
        confidence = excluded.confidence,
        image_id = excluded.image_id
    `);
    for (const item of topTags) {
      ins.run(imgRow.content_hash, imgRow.id, item.tag, item.confidence);
    }
    db.prepare("UPDATE images SET visual_tags_scanned_at = datetime('now') WHERE id = ?").run(
      imgRow.id
    );
  });
  saveTx();

  return topTags;
}

/**
 * Removes a single visual keyword from an image by content hash or image ID.
 */
export function removeVisualTagFromImage(imageId: number, tag: string): VisualTagItem[] {
  const row = db
    .prepare('SELECT content_hash FROM images WHERE id = ?')
    .get(imageId) as { content_hash: string } | undefined;
  if (!row) return [];

  db.prepare(
    'DELETE FROM image_visual_tags WHERE image_content_hash = ? AND LOWER(tag) = LOWER(?)'
  ).run(row.content_hash, tag.trim());

  return getVisualTagsForContentHash(row.content_hash);
}

/**
 * Queries stored visual keywords for a given image content hash.
 */
export function getVisualTagsForContentHash(contentHash: string): VisualTagItem[] {
  return db
    .prepare(
      'SELECT tag, confidence FROM image_visual_tags WHERE image_content_hash = ? ORDER BY confidence DESC'
    )
    .all(contentHash) as VisualTagItem[];
}
