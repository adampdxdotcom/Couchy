import { db } from '../../db.ts';
import { invalidateInstalledModelsCache } from '../civitai/models/civitaiModelEnrichmentService.ts';

export interface LoraMentionConfigInput {
  loraName: string;
  name?: unknown;
  mentionEnabled?: unknown;
  nickname?: unknown;
  defaultModelStrength?: unknown;
  defaultClipStrength?: unknown;
  triggerWord?: unknown;
  llmDescription?: unknown;
}

/**
 * Persists visibility (hidden vs shown across Explorer, @mention, Agent, and pickers) for a LoRA.
 */
export function updateLoraVisibility(loraName: string, isHidden: boolean): void {
  const cleanName = loraName.trim();
  const hiddenFlag = isHidden ? 1 : 0;

  db.prepare(
    `INSERT INTO models (name, filename, model_type, lora_category, is_hidden)
     VALUES (?, ?, 'lora', 'unclassified', ?)
     ON CONFLICT(filename) DO UPDATE SET
       is_hidden = excluded.is_hidden`
  ).run(cleanName.replace(/\.(safetensors|pt|ckpt)$/i, ''), cleanName, hiddenFlag);
  invalidateInstalledModelsCache();
}

/**
 * Updates Quick Gen @mention settings (nickname, strengths, trigger word, description)
 * with nickname uniqueness checks and strength clamping.
 */
export function updateLoraMentionConfig(input: LoraMentionConfigInput): void {
  const {
    loraName,
    name,
    mentionEnabled,
    nickname,
    defaultModelStrength,
    defaultClipStrength,
    triggerWord,
    llmDescription,
  } = input;

  const existingRow = db
    .prepare(
      `SELECT id, name, filename, nickname, mention_enabled, default_model_strength, default_clip_strength, trigger_word, llm_description
       FROM models WHERE LOWER(filename) = LOWER(?)`
    )
    .get(loraName) as
    | {
        id: number;
        name: string;
        filename: string;
        nickname: string | null;
        mention_enabled: number;
        default_model_strength: number | null;
        default_clip_strength: number | null;
        trigger_word: string | null;
        llm_description: string | null;
      }
    | undefined;

  let nextName = existingRow?.name ?? loraName.replace(/\.(safetensors|pt|ckpt)$/i, '');
  if (name !== undefined) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName) {
      throw new Error('Model name cannot be empty');
    }
    nextName = cleanName;
  }

  const cleanNick =
    nickname !== undefined
      ? typeof nickname === 'string'
        ? nickname.trim().replace(/^@+/, '').toLowerCase() || null
        : null
      : (existingRow?.nickname ?? null);

  if (cleanNick) {
    const existing = db
      .prepare(
        `SELECT filename FROM models WHERE LOWER(nickname) = ? AND LOWER(filename) != LOWER(?)`
      )
      .get(cleanNick, loraName) as { filename: string } | undefined;
    if (existing) {
      throw new Error(`Nickname "@${cleanNick}" is already assigned to ${existing.filename}`);
    }
  }

  const cleanTriggerWord =
    triggerWord !== undefined
      ? typeof triggerWord === 'string'
        ? triggerWord.trim() || null
        : null
      : (existingRow?.trigger_word ?? null);

  const cleanLlmDescription =
    llmDescription !== undefined
      ? typeof llmDescription === 'string'
        ? llmDescription.trim() || null
        : null
      : (existingRow?.llm_description ?? null);

  const cleanModelStr =
    defaultModelStrength !== undefined && !Number.isNaN(Number(defaultModelStrength))
      ? Math.max(-10.0, Math.min(10.0, Number(defaultModelStrength)))
      : (existingRow?.default_model_strength ?? 1.0);
  const cleanClipStr =
    defaultClipStrength !== undefined && !Number.isNaN(Number(defaultClipStrength))
      ? Math.max(-10.0, Math.min(10.0, Number(defaultClipStrength)))
      : (existingRow?.default_clip_strength ?? 1.0);
  const isMention =
    mentionEnabled !== undefined ? (mentionEnabled ? 1 : 0) : (existingRow?.mention_enabled ?? 0);

  if (existingRow) {
    db.prepare(
      `UPDATE models
       SET name = ?,
           nickname = ?,
           mention_enabled = ?,
           default_model_strength = ?,
           default_clip_strength = ?,
           trigger_word = ?,
           llm_description = ?
       WHERE id = ?`
    ).run(
      nextName,
      cleanNick,
      isMention,
      cleanModelStr,
      cleanClipStr,
      cleanTriggerWord,
      cleanLlmDescription,
      existingRow.id
    );
  } else {
    db.prepare(
      `INSERT INTO models (name, filename, model_type, lora_category, nickname, mention_enabled, default_model_strength, default_clip_strength, trigger_word, llm_description)
       VALUES (?, ?, 'lora', 'unclassified', ?, ?, ?, ?, ?, ?)`
    ).run(
      nextName,
      loraName,
      cleanNick,
      isMention,
      cleanModelStr,
      cleanClipStr,
      cleanTriggerWord,
      cleanLlmDescription
    );
  }
  invalidateInstalledModelsCache();
}

/**
 * Toggles visibility (hidden vs shown) for any model row by numeric ID.
 */
export function updateModelVisibility(modelId: number, isHidden: boolean): void {
  const result = db
    .prepare(`UPDATE models SET is_hidden = ? WHERE id = ?`)
    .run(isHidden ? 1 : 0, modelId);
  if (result.changes === 0) {
    throw new Error(`Model #${modelId} not found`);
  }
  invalidateInstalledModelsCache();
}

/**
 * Updates user-facing @mention settings, Details & Strengths (llm_description),
 * and personal user notes for a base/utility model by numeric ID.
 */
export function updateModelConfig(
  modelId: number,
  input: {
    name?: unknown;
    mentionEnabled?: unknown;
    nickname?: unknown;
    llmDescription?: unknown;
    userNotes?: unknown;
  }
): void {
  const existingRow = db
    .prepare(
      `SELECT id, name, filename, nickname, mention_enabled, llm_description, user_notes
       FROM models WHERE id = ?`
    )
    .get(modelId) as
    | {
        id: number;
        name: string;
        filename: string;
        nickname: string | null;
        mention_enabled: number;
        llm_description: string | null;
        user_notes: string | null;
      }
    | undefined;

  if (!existingRow) {
    throw new Error(`Model #${modelId} not found`);
  }

  let nextName = existingRow.name;
  if (input.name !== undefined) {
    const cleanName = typeof input.name === 'string' ? input.name.trim() : '';
    if (!cleanName) {
      throw new Error('Model name cannot be empty');
    }
    nextName = cleanName;
  }

  const cleanNick =
    input.nickname !== undefined
      ? typeof input.nickname === 'string'
        ? input.nickname.trim().replace(/^@+/, '').toLowerCase() || null
        : null
      : (existingRow.nickname ?? null);

  if (cleanNick) {
    const conflict = db
      .prepare(`SELECT filename FROM models WHERE LOWER(nickname) = ? AND id != ?`)
      .get(cleanNick, modelId) as { filename: string } | undefined;
    if (conflict) {
      throw new Error(`Nickname "@${cleanNick}" is already assigned to ${conflict.filename}`);
    }
  }

  const isMention =
    input.mentionEnabled !== undefined
      ? input.mentionEnabled
        ? 1
        : 0
      : (existingRow.mention_enabled ?? 0);

  const cleanDetails =
    input.llmDescription !== undefined
      ? typeof input.llmDescription === 'string'
        ? input.llmDescription.trim() || null
        : null
      : (existingRow.llm_description ?? null);

  const cleanUserNotes =
    input.userNotes !== undefined
      ? typeof input.userNotes === 'string'
        ? input.userNotes.trim() || null
        : null
      : (existingRow.user_notes ?? null);

  db.prepare(
    `UPDATE models
     SET name = ?,
         nickname = ?,
         mention_enabled = ?,
         llm_description = ?,
         user_notes = ?
     WHERE id = ?`
  ).run(nextName, cleanNick, isMention, cleanDetails, cleanUserNotes, modelId);
  invalidateInstalledModelsCache();
}
