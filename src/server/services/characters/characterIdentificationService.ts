import { db } from '../../db.ts';
import { normalizeLoraBasenameKey } from '../characterBatchUtils.ts';
import { ensureCharacterPortraitIfUnset } from './characterPortraitService.ts';

interface CharacterLoraRule {
  lname: string;
  baseName: string;
  hashLower: string | null;
  appearanceLabel: string;
}

interface ImageLoraEntry {
  lname: string;
  baseName: string;
  hashLower: string | null;
}

interface CharacterTermRegex {
  term: string;
  regex: RegExp;
}

/** Builds word-boundary regex matchers for a character's primary name and aliases (>= 3 chars). */
function buildCharacterTermRegexes(name: string, aliases: string[]): CharacterTermRegex[] {
  const terms = [name, ...aliases].filter((t) => t.trim().length >= 3);
  return terms.map((term) => {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return {
      term,
      regex: new RegExp(`(^|[^a-zA-Z0-9_])${escaped}([^a-zA-Z0-9_]|$)`, 'i'),
    };
  });
}

/** Prepares the shared write statements used by both single-image and library-wide scans. */
function prepareIdentificationStatements() {
  return {
    insertSuggestion: db.prepare(`
      INSERT OR IGNORE INTO image_characters
        (image_id, image_content_hash, character_id, status, source, confidence, match_reason, appearance_label)
      VALUES (?, ?, ?, 'suggested', ?, ?, ?, ?)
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
 * Evaluates one (image, character) pair against the 3-tier deterministic identification rules:
 * 1) Linked character LoRA -> auto-confirm (1.0) & auto-lock portrait if unset
 * 2) Prompt name/alias match -> suggest (0.75)
 * 3) Linked character workflow -> suggest (0.65)
 * Never overwrites user-confirmed or explicitly rejected associations.
 */
function matchImageAgainstCharacter(params: {
  img: { id: number; content_hash: string; positive_prompt: string | null };
  characterId: number;
  existingStatus: string | undefined;
  imageLoras: ImageLoraEntry[];
  imageWorkflows: number[];
  charLoras: CharacterLoraRule[];
  termRegexes: CharacterTermRegex[];
  charWfIds: Set<number> | undefined;
  stmts: ReturnType<typeof prepareIdentificationStatements>;
}): { changed: boolean; promotedToConfirmed: boolean } {
  const {
    img,
    characterId,
    existingStatus,
    imageLoras,
    imageWorkflows,
    charLoras,
    termRegexes,
    charWfIds,
    stmts,
  } = params;

  if (existingStatus && existingStatus !== 'suggested') {
    return { changed: false, promotedToConfirmed: false };
  }

  // 1. Check Linked Character LoRAs (Confidence 1.0 -> auto-confirm, upgrading legacy suggestions)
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
        ? stmts.upgradeSuggestedToConfirmedLora.run(
            img.id,
            reason,
            cl.appearanceLabel,
            img.content_hash,
            characterId
          )
        : stmts.insertConfirmedLora.run(
            img.id,
            img.content_hash,
            characterId,
            reason,
            cl.appearanceLabel
          );
      ensureCharacterPortraitIfUnset(characterId, img.id, img.content_hash);
      return { changed: info.changes > 0, promotedToConfirmed: true };
    }
  }
  if (existingStatus) {
    return { changed: false, promotedToConfirmed: false };
  }

  // 2. Check Positive Prompt for Character Name or Aliases (Confidence 0.75)
  if (img.positive_prompt && img.positive_prompt.trim().length > 0) {
    for (const { term, regex } of termRegexes) {
      if (regex.test(img.positive_prompt)) {
        const info = stmts.insertSuggestion.run(
          img.id,
          img.content_hash,
          characterId,
          'prompt_alias',
          0.75,
          `Prompt text matched character name/alias: "${term}"`,
          null
        );
        return { changed: info.changes > 0, promotedToConfirmed: false };
      }
    }
  }

  // 3. Check Linked Character Workflows (Confidence 0.65)
  if (imageWorkflows.length > 0 && charWfIds) {
    for (const wfId of imageWorkflows) {
      if (charWfIds.has(wfId)) {
        const info = stmts.insertSuggestion.run(
          img.id,
          img.content_hash,
          characterId,
          'workflow_match',
          0.65,
          'Generated using a workflow linked to this character',
          null
        );
        return { changed: info.changes > 0, promotedToConfirmed: false };
      }
    }
  }

  return { changed: false, promotedToConfirmed: false };
}

/**
 * Evaluates a single image against all known characters.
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

  const characters = db
    .prepare('SELECT id, name FROM characters WHERE COALESCE(is_retired, 0) = 0')
    .all() as {
    id: number;
    name: string;
  }[];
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

  const stmts = prepareIdentificationStatements();
  let createdCount = 0;

  for (const char of characters) {
    const existing = db
      .prepare('SELECT status FROM image_characters WHERE image_content_hash = ? AND character_id = ?')
      .get(img.content_hash, char.id) as { status: string } | undefined;

    if (existing && existing.status !== 'suggested') continue;

    const charLoras: CharacterLoraRule[] = (
      db
        .prepare(
          'SELECT LOWER(lora_name) AS lname, lora_hash, appearance_label FROM character_loras WHERE character_id = ?'
        )
        .all(char.id) as { lname: string; lora_hash: string | null; appearance_label: string }[]
    ).map((cl) => ({
      lname: cl.lname,
      baseName: normalizeLoraBasenameKey(cl.lname),
      hashLower: cl.lora_hash ? cl.lora_hash.trim().toLowerCase() : null,
      appearanceLabel: cl.appearance_label || 'Default',
    }));

    const aliases = (
      db
        .prepare('SELECT alias FROM character_aliases WHERE character_id = ?')
        .all(char.id) as { alias: string }[]
    ).map((a) => a.alias);

    const charWfIds =
      imageWorkflows.length > 0
        ? new Set(
            (
              db
                .prepare('SELECT workflow_id FROM character_workflows WHERE character_id = ?')
                .all(char.id) as { workflow_id: number }[]
            ).map((w) => w.workflow_id)
          )
        : undefined;

    const outcome = matchImageAgainstCharacter({
      img,
      characterId: char.id,
      existingStatus: existing?.status,
      imageLoras,
      imageWorkflows,
      charLoras,
      termRegexes: buildCharacterTermRegexes(char.name, aliases),
      charWfIds,
      stmts,
    });
    if (outcome.changed) createdCount++;
  }

  return createdCount;
}

/**
 * Bulk-loads character rules and image metadata to evaluate the entire library in one transaction.
 */
export function runAssistedCharacterIdentificationForAll(): number {
  const characters = db
    .prepare('SELECT id, name FROM characters WHERE COALESCE(is_retired, 0) = 0')
    .all() as {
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

  const charLorasByChar = new Map<number, CharacterLoraRule[]>();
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

  const charRegexesByChar = new Map<number, CharacterTermRegex[]>();
  for (const char of characters) {
    charRegexesByChar.set(
      char.id,
      buildCharacterTermRegexes(char.name, aliasesByChar.get(char.id) || [])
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

  const existingAssocStatus = new Map<string, string>();
  for (const r of db
    .prepare('SELECT image_content_hash, character_id, status FROM image_characters')
    .all() as { image_content_hash: string; character_id: number; status: string }[]) {
    existingAssocStatus.set(`${r.image_content_hash}:${r.character_id}`, r.status);
  }

  const lorasByImageId = new Map<number, ImageLoraEntry[]>();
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

  const stmts = prepareIdentificationStatements();
  let totalSuggested = 0;

  const tx = db.transaction(() => {
    for (const img of allImages) {
      const imageLoras = lorasByImageId.get(img.id) || [];
      const imageWorkflows = wfsByImageId.get(img.id) || [];

      for (const char of characters) {
        const assocKey = `${img.content_hash}:${char.id}`;
        const outcome = matchImageAgainstCharacter({
          img,
          characterId: char.id,
          existingStatus: existingAssocStatus.get(assocKey),
          imageLoras,
          imageWorkflows,
          charLoras: charLorasByChar.get(char.id) || [],
          termRegexes: charRegexesByChar.get(char.id) || [],
          charWfIds: charWfsByChar.get(char.id),
          stmts,
        });
        if (outcome.changed) totalSuggested++;
        if (outcome.promotedToConfirmed) existingAssocStatus.set(assocKey, 'confirmed');
      }
    }
  });
  tx();

  return totalSuggested;
}
