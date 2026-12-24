import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import type { LmStudioGuidingTemplate } from '../../../shared/types.ts';
import {
  DEFAULT_CONVERSATION_SYSTEM_PROMPT,
  DEFAULT_BATCH_EXPANSION_PROMPT,
} from '../../../shared/agentPromptDefaults.ts';
import { invalidateLmStudioStatusCache } from './llmStatusCache.ts';

function mapGuidingRow(row: any): LmStudioGuidingTemplate {
  return {
    id: row.id,
    name: row.name,
    systemPrompt: row.system_prompt,
    userPromptTemplate: row.user_prompt_template,
    isDefault: Boolean(row.is_default),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Lists all saved LM Studio Guiding Prompt Templates from SQLite.
 */
export function listLmStudioGuidingTemplates(): LmStudioGuidingTemplate[] {
  const rows = db
    .prepare('SELECT * FROM lm_studio_prompt_templates ORDER BY is_default DESC, id ASC')
    .all() as any[];
  return rows.map(mapGuidingRow);
}

/**
 * Creates or updates a saved LM Studio Guiding Prompt Template.
 */
export function saveLmStudioGuidingTemplate(payload: {
  id?: number;
  name: string;
  systemPrompt: string;
  userPromptTemplate: string;
  isDefault?: boolean;
}): { template: LmStudioGuidingTemplate; items: LmStudioGuidingTemplate[] } {
  if (!payload.name?.trim() || !payload.systemPrompt?.trim()) {
    throw new Error('Template name and system prompt are required.');
  }

  const tx = db.transaction(() => {
    if (payload.isDefault) {
      db.prepare('UPDATE lm_studio_prompt_templates SET is_default = 0').run();
    }
    if (payload.id) {
      db.prepare(
        `UPDATE lm_studio_prompt_templates
         SET name = ?, system_prompt = ?, user_prompt_template = ?,
             is_default = CASE WHEN ? = 1 THEN 1 ELSE is_default END,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        payload.name.trim(),
        payload.systemPrompt.trim(),
        (payload.userPromptTemplate || '').trim(),
        payload.isDefault ? 1 : 0,
        Number(payload.id)
      );
      return Number(payload.id);
    }

    const info = db
      .prepare(
        `INSERT INTO lm_studio_prompt_templates (name, system_prompt, user_prompt_template, is_default)
         VALUES (?, ?, ?, ?)`
      )
      .run(
        payload.name.trim(),
        payload.systemPrompt.trim(),
        (payload.userPromptTemplate || '').trim(),
        payload.isDefault ? 1 : 0
      );
    return Number(info.lastInsertRowid);
  });

  const savedId = tx();
  invalidateLmStudioStatusCache();
  const savedRow = db.prepare('SELECT * FROM lm_studio_prompt_templates WHERE id = ?').get(savedId);
  return {
    template: mapGuidingRow(savedRow),
    items: listLmStudioGuidingTemplates(),
  };
}

/**
 * Deletes a saved LM Studio Guiding Prompt Template, promoting the oldest remaining one to default if needed.
 */
export function deleteLmStudioGuidingTemplate(id: number): LmStudioGuidingTemplate[] {
  db.prepare('DELETE FROM lm_studio_prompt_templates WHERE id = ?').run(id);
  const def = db.prepare('SELECT id FROM lm_studio_prompt_templates WHERE is_default = 1').get();
  if (!def) {
    const first = db
      .prepare('SELECT id FROM lm_studio_prompt_templates ORDER BY id ASC LIMIT 1')
      .get() as { id: number } | undefined;
    if (first) {
      db.prepare('UPDATE lm_studio_prompt_templates SET is_default = 1 WHERE id = ?').run(first.id);
    }
  }
  invalidateLmStudioStatusCache();
  return listLmStudioGuidingTemplates();
}

/**
 * Retrieves current Local LLM settings from SQLite.
 */
export function getLmStudioSettings(): {
  baseUrl: string;
  selectedModel: string;
  followLoadedModel: boolean;
  systemPrompt: string;
  conversationSystemPrompt: string;
  batchExpansionPrompt: string;
} {
  const row = db.prepare('SELECT * FROM lm_studio_settings WHERE id = 1').get() as any;
  if (!row) {
    return {
      baseUrl: appConfig.lmStudioUrl,
      selectedModel: '',
      followLoadedModel: true,
      systemPrompt:
        'You are a creative photography director and Stable Diffusion / Flux prompt engineer.',
      conversationSystemPrompt: DEFAULT_CONVERSATION_SYSTEM_PROMPT,
      batchExpansionPrompt: DEFAULT_BATCH_EXPANSION_PROMPT,
    };
  }
  return {
    baseUrl: row.base_url || appConfig.lmStudioUrl,
    selectedModel: row.selected_model || '',
    followLoadedModel:
      row.follow_loaded_model !== undefined ? Boolean(row.follow_loaded_model) : true,
    systemPrompt: row.system_prompt || '',
    conversationSystemPrompt:
      row.conversation_system_prompt?.trim() || DEFAULT_CONVERSATION_SYSTEM_PROMPT,
    batchExpansionPrompt:
      row.batch_expansion_prompt?.trim() || DEFAULT_BATCH_EXPANSION_PROMPT,
  };
}

/**
 * Updates Local LLM settings in SQLite and mirrors the active endpoint onto `appConfig`.
 */
export function updateLmStudioSettings(payload: {
  baseUrl?: string;
  selectedModel?: string;
  followLoadedModel?: boolean;
  systemPrompt?: string;
  conversationSystemPrompt?: string;
  batchExpansionPrompt?: string;
}): {
  baseUrl: string;
  selectedModel: string;
  followLoadedModel: boolean;
  systemPrompt: string;
  conversationSystemPrompt: string;
  batchExpansionPrompt: string;
} {
  const current = getLmStudioSettings();
  const nextUrl = (payload.baseUrl ?? current.baseUrl).replace(/\/+$/, '');
  const nextModel = payload.selectedModel ?? current.selectedModel;
  const nextFollowLoaded =
    payload.followLoadedModel !== undefined
      ? Boolean(payload.followLoadedModel)
      : current.followLoadedModel;
  const nextPrompt = payload.systemPrompt ?? current.systemPrompt;
  const nextConversationPrompt =
    payload.conversationSystemPrompt !== undefined
      ? payload.conversationSystemPrompt.trim() || DEFAULT_CONVERSATION_SYSTEM_PROMPT
      : current.conversationSystemPrompt;
  const nextBatchExpansionPrompt =
    payload.batchExpansionPrompt !== undefined
      ? payload.batchExpansionPrompt.trim() || DEFAULT_BATCH_EXPANSION_PROMPT
      : current.batchExpansionPrompt;

  db.prepare(
    `UPDATE lm_studio_settings
     SET base_url = ?, selected_model = ?, follow_loaded_model = ?, system_prompt = ?, conversation_system_prompt = ?, batch_expansion_prompt = ?, updated_at = datetime('now')
     WHERE id = 1`
  ).run(
    nextUrl,
    nextModel,
    nextFollowLoaded ? 1 : 0,
    nextPrompt,
    nextConversationPrompt,
    nextBatchExpansionPrompt
  );

  appConfig.lmStudioUrl = nextUrl;
  invalidateLmStudioStatusCache({ clearProvider: nextUrl !== current.baseUrl });
  return {
    baseUrl: nextUrl,
    selectedModel: nextModel,
    followLoadedModel: nextFollowLoaded,
    systemPrompt: nextPrompt,
    conversationSystemPrompt: nextConversationPrompt,
    batchExpansionPrompt: nextBatchExpansionPrompt,
  };
}
