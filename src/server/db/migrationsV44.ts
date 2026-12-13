import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Schema migration v44:
 * Persists on-demand Local LLM Civitai analytics performance briefs, their frozen
 * deterministic digest snapshots, and any scoped follow-up Q&A turns.
 */
export const migrationsV44: SchemaMigration[] = [
  {
    version: 44,
    name: 'civitai_analytics_llm_briefs',
    sql: `
      CREATE TABLE IF NOT EXISTS civitai_analytics_briefs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        window_days INTEGER NOT NULL DEFAULT 30,
        model_id_filter TEXT,
        model_name_filter TEXT,
        focus TEXT NOT NULL DEFAULT 'overall',
        custom_question TEXT,
        llm_model TEXT NOT NULL,
        digest_json TEXT NOT NULL,
        brief_json TEXT NOT NULL,
        followups_json TEXT NOT NULL DEFAULT '[]',
        duration_ms INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_civitai_analytics_briefs_created
        ON civitai_analytics_briefs(created_at DESC, id DESC);
    `,
  },
];
