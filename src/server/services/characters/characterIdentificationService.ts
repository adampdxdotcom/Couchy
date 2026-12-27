import { db } from '../../db.ts';
import { normalizeLoraBasenameKey } from '../characterBatchUtils.ts';
import { ensureCharacterPortraitIfUnset } from './characterPortraitService.ts';
import {
  buildCharacterPromptTerms,
  buildCharacterTriggerTerms,
  evaluatePromptSuggestion,
  hasMultiSubjectPromptCues,
  matchUnlinkedCharacterLora,
  type CharacterLoraRule,
  type CharacterPromptTerm,
  type CharacterSuggestionMatch,
  type ImageLoraEntry,
} from './characterIdentificationScoring.ts';

interface CharacterEvaluationContext {
  id: number;
  name: string;
  charLoras: CharacterLoraRule[];
  promptTerms: CharacterPromptTerm[];
  triggerTerms: CharacterPromptTerm[];
  charWfIds: Set<number> | undefined;
}

interface ExistingAssocEntry {
  status: string;
  source: string | null;
  confidence: number | null;
  matchReason: string | null;
}

/** Prepares shared write statements for single-image and library-wide identification scans. */
function prepareIdentificationStatements() {
  return {
    insertSuggestion: db.prepare(`
      INSERT OR IGNORE INTO image_characters
        (image_id, image_content_hash, character_id, status, source, confidence, match_reason, appearance_label)
      VALUES (?, ?, ?, 'suggested', ?, ?, ?, ?)
    `),
    updateSuggestion: db.prepare(`
      UPDATE image_characters
      SET image_id = ?,
          source = ?,
          confidence = ?,
          match_reason = ?,
          updated_at = datetime('now')
      WHERE image_content_hash = ? AND character_id = ? AND status = 'suggested'
    `),
    deleteStaleAutoSuggestion: db.prepare(`
      DELETE FROM image_characters
      WHERE image_content_hash = ?
        AND character_id = ?
        AND status = 'suggested'
        AND source IN ('prompt_alias', 'workflow_match', 'lora_match')
    `),
    insertConfirmedLora: db.prepare(`
      INSERT OR IGNORE INTO image_characters
        (image_id, image_content_hash, character_id, status, source, confidence, match_reason, appearance_label)
      VALUES (?, ?, ?, 'confirmed', 'lora_match', 1.0, ?, ?)
    `),
    upgradeSuggestedToConfirmedLora: db.prepare(`
      UPDATE image_characters
      SET image_id = ?,
          status = 'confirmed',
          source = 'lora_match',
          confidence = 1.0,
          match_reason = ?,
          appearance_label = COALESCE(NULLIF(appearance_label, ''), ?),
          updated_at = datetime('now')
      WHERE image_content_hash = ? AND character_id = ? AND status = 'suggested'
    `),
  };
}

/**
 * Evaluates one image against all active characters in two passes:
 * Pass 1: Linked character LoRAs -> auto-confirm (1.0) & record confirmed characters/claimed LoRAs.
 * Pass 2: Context-aware suggestions (90% unlinked LoRA, 85% trigger word, 75% distinctive name,
 *         dampened/suppressed common-word matches, and 65% workflow match), updating or pruning
 *         stale automated suggestions without ever touching confirmed or rejected rows.
 */
function evaluateImageAgainstCharacters(params: {
  img: { id: number; content_hash: string; positive_prompt: string | null };
  characters: CharacterEvaluationContext[];
  existingByCharId: Map<number, ExistingAssocEntry>;
  imageLoras: ImageLoraEntry[];
  imageWorkflows: number[];
  stmts: ReturnType<typeof prepareIdentificationStatements>;
}): number {
  const { img, characters, existingByCharId, imageLoras, imageWorkflows, stmts } = params;
  let changedCount = 0;

  const confirmedCharIds = new Set<number>();
  const claimedLoraBasenames = new Set<string>();

  for (const [charId, assoc] of existingByCharId.entries()) {
    if (assoc.status === 'confirmed') {
      confirmedCharIds.add(charId);
    }
  }

  // Pass 1: Auto-confirm all linked character LoRA matches across every character first
  for (const char of characters) {
    const existing = existingByCharId.get(char.id);
    if (existing && existing.status === 'rejected') continue;

    let matchedLora: { hit: ImageLoraEntry; rule: CharacterLoraRule } | null = null;
    for (const cl of char.charLoras) {
      const hit = imageLoras.find(
        (il) =>
          il.lname === cl.lname ||
          (cl.baseName && il.baseName === cl.baseName) ||
          (cl.hashLower && il.hashLower && cl.hashLower === il.hashLower)
      );
      if (hit) {
        matchedLora = { hit, rule: cl };
        break;
      }
    }

    if (!matchedLora) continue;

    if (matchedLora.hit.baseName) {
      claimedLoraBasenames.add(matchedLora.hit.baseName);
    }
    confirmedCharIds.add(char.id);

    if (existing && existing.status === 'confirmed') continue;

    const reason = `Auto-confirmed from linked character LoRA: ${matchedLora.hit.lname}`;
    const info =
      existing?.status === 'suggested'
        ? stmts.upgradeSuggestedToConfirmedLora.run(
            img.id,
            reason,
            matchedLora.rule.appearanceLabel,
            img.content_hash,
            char.id
          )
        : stmts.insertConfirmedLora.run(
            img.id,
            img.content_hash,
            char.id,
            reason,
            matchedLora.rule.appearanceLabel
          );
    ensureCharacterPortraitIfUnset(char.id, img.id, img.content_hash);
    if (info.changes > 0) {
      changedCount += 1;
      existingByCharId.set(char.id, {
        status: 'confirmed',
        source: 'lora_match',
        confidence: 1.0,
        matchReason: reason,
      });
    }
  }

  // Pass 2: Evaluate suggestions with full cross-character & prompt-context awareness
  const hasMultiSubjectCues = hasMultiSubjectPromptCues(img.positive_prompt);

  for (const char of characters) {
    const existing = existingByCharId.get(char.id);
    if (existing && existing.status !== 'suggested') continue;

    const otherCharacterConfirmed =
      confirmedCharIds.size > 0 && !confirmedCharIds.has(char.id);

    // Tier 2a: Unlinked LoRA filename match (90% strong suggest)
    let bestSuggestion: CharacterSuggestionMatch | null = matchUnlinkedCharacterLora({
      imageLoras,
      claimedLoraBasenames,
      promptTerms: char.promptTerms,
      triggerTerms: char.triggerTerms,
    });

    // Tier 2b: Context-aware prompt trigger-word / name / alias match (45%–85% or suppressed)
    if (!bestSuggestion) {
      bestSuggestion = evaluatePromptSuggestion({
        prompt: img.positive_prompt,
        promptTerms: char.promptTerms,
        triggerTerms: char.triggerTerms,
        characterHasLinkedLoras: char.charLoras.length > 0,
        otherCharacterConfirmed,
        hasMultiSubjectCues,
      });
    }

    // Tier 3: Linked workflow match (65%, suppressed if another character is confirmed on a solo image)
    if (
      !bestSuggestion &&
      imageWorkflows.length > 0 &&
      char.charWfIds &&
      !(otherCharacterConfirmed && !hasMultiSubjectCues)
    ) {
      for (const wfId of imageWorkflows) {
        if (char.charWfIds.has(wfId)) {
          bestSuggestion = {
            source: 'workflow_match',
            confidence: 0.65,
            reason: 'Generated using a workflow linked to this character',
          };
          break;
        }
      }
    }

    if (bestSuggestion) {
      if (!existing) {
        const info = stmts.insertSuggestion.run(
          img.id,
          img.content_hash,
          char.id,
          bestSuggestion.source,
          bestSuggestion.confidence,
          bestSuggestion.reason,
          null
        );
        if (info.changes > 0) changedCount += 1;
      } else if (
        existing.source !== bestSuggestion.source ||
        existing.confidence !== bestSuggestion.confidence ||
        existing.matchReason !== bestSuggestion.reason
      ) {
        const info = stmts.updateSuggestion.run(
          img.id,
          bestSuggestion.source,
          bestSuggestion.confidence,
          bestSuggestion.reason,
          img.content_hash,
          char.id
        );
        if (info.changes > 0) changedCount += 1;
      }
    } else if (existing?.status === 'suggested') {
      // Prune stale automated false-positive suggestions (never touches confirmed or rejected rows)
      const info = stmts.deleteStaleAutoSuggestion.run(img.content_hash, char.id);
      if (info.changes > 0) changedCount += 1;
    }
  }

  return changedCount;
}

/** Loads active character rule sets for identification scans. */
function loadCharacterContexts(): CharacterEvaluationContext[] {
  const characters = db
    .prepare('SELECT id, name FROM characters WHERE COALESCE(is_retired, 0) = 0')
    .all() as { id: number; name: string }[];
  if (characters.length === 0) return [];

  const charLorasByChar = new Map<number, CharacterLoraRule[]>();
  for (const cl of db
    .prepare(
      `SELECT character_id, LOWER(lora_name) AS lname, lora_hash,
              COALESCE(trigger_word, '') AS trigger_word, appearance_label
       FROM character_loras`
    )
    .all() as Array<{
    character_id: number;
    lname: string;
    lora_hash: string | null;
    trigger_word: string;
    appearance_label: string;
  }>) {
    const arr = charLorasByChar.get(cl.character_id) || [];
    arr.push({
      lname: cl.lname,
      baseName: normalizeLoraBasenameKey(cl.lname),
      hashLower: cl.lora_hash ? String(cl.lora_hash).trim().toLowerCase() : null,
      triggerWord: String(cl.trigger_word || '').trim(),
      appearanceLabel: cl.appearance_label || 'Default',
    });
    charLorasByChar.set(cl.character_id, arr);
  }

  const aliasesByChar = new Map<number, string[]>();
  for (const al of db.prepare('SELECT character_id, alias FROM character_aliases').all() as {
    character_id: number;
    alias: string;
  }[]) {
    const arr = aliasesByChar.get(al.character_id) || [];
    arr.push(al.alias);
    aliasesByChar.set(al.character_id, arr);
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

  return characters.map((char) => {
    const charLoras = charLorasByChar.get(char.id) || [];
    return {
      id: char.id,
      name: char.name,
      charLoras,
      promptTerms: buildCharacterPromptTerms(char.name, aliasesByChar.get(char.id) || []),
      triggerTerms: buildCharacterTriggerTerms(charLoras),
      charWfIds: charWfsByChar.get(char.id),
    };
  });
}

/**
 * Evaluates a single image against all known active characters.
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

  const characters = loadCharacterContexts();
  if (characters.length === 0) return 0;

  const imageLoras: ImageLoraEntry[] = (
    db
      .prepare('SELECT LOWER(lora_name) AS lname, lora_hash FROM image_loras WHERE image_id = ?')
      .all(img.id) as { lname: string; lora_hash: string | null }[]
  ).map((il) => ({
    lname: il.lname,
    baseName: normalizeLoraBasenameKey(il.lname),
    hashLower: il.lora_hash ? il.lora_hash.trim().toLowerCase() : null,
  }));

  const imageWorkflows = (
    db.prepare('SELECT workflow_id FROM image_workflows WHERE image_id = ?').all(img.id) as {
      workflow_id: number;
    }[]
  ).map((w) => w.workflow_id);

  const existingByCharId = new Map<number, ExistingAssocEntry>();
  for (const r of db
    .prepare(
      `SELECT character_id, status, source, confidence, match_reason
       FROM image_characters
       WHERE image_content_hash = ?`
    )
    .all(img.content_hash) as Array<{
    character_id: number;
    status: string;
    source: string | null;
    confidence: number | null;
    match_reason: string | null;
  }>) {
    existingByCharId.set(r.character_id, {
      status: r.status,
      source: r.source,
      confidence: r.confidence,
      matchReason: r.match_reason,
    });
  }

  return evaluateImageAgainstCharacters({
    img,
    characters,
    existingByCharId,
    imageLoras,
    imageWorkflows,
    stmts: prepareIdentificationStatements(),
  });
}

/**
 * Bulk-loads character rules and image metadata to evaluate the entire library in one transaction.
 */
export function runAssistedCharacterIdentificationForAll(): number {
  const characters = loadCharacterContexts();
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

  const existingByHash = new Map<string, Map<number, ExistingAssocEntry>>();
  for (const r of db
    .prepare(
      `SELECT image_content_hash, character_id, status, source, confidence, match_reason
       FROM image_characters`
    )
    .all() as Array<{
    image_content_hash: string;
    character_id: number;
    status: string;
    source: string | null;
    confidence: number | null;
    match_reason: string | null;
  }>) {
    let map = existingByHash.get(r.image_content_hash);
    if (!map) {
      map = new Map<number, ExistingAssocEntry>();
      existingByHash.set(r.image_content_hash, map);
    }
    map.set(r.character_id, {
      status: r.status,
      source: r.source,
      confidence: r.confidence,
      matchReason: r.match_reason,
    });
  }

  const lorasByImageId = new Map<number, ImageLoraEntry[]>();
  for (const il of db
    .prepare('SELECT image_id, LOWER(lora_name) AS lname, lora_hash FROM image_loras')
    .all() as Array<{ image_id: number; lname: string; lora_hash: string | null }>) {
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

  const stmts = prepareIdentificationStatements();
  let totalChanged = 0;

  const tx = db.transaction(() => {
    for (const img of allImages) {
      const existingByCharId =
        existingByHash.get(img.content_hash) || new Map<number, ExistingAssocEntry>();
      totalChanged += evaluateImageAgainstCharacters({
        img,
        characters,
        existingByCharId,
        imageLoras: lorasByImageId.get(img.id) || [],
        imageWorkflows: wfsByImageId.get(img.id) || [],
        stmts,
      });
    }
  });
  tx();

  return totalChanged;
}
