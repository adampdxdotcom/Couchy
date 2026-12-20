import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Migration V49: Standalone Civitai Advisor live-data chat history decoupled from saved briefs.
 */
export const migrationsV49: SchemaMigration[] = [
  {
    version: 49,
    name: 'civitai_advisor_chat_messages',
    sql: `
      CREATE TABLE IF NOT EXISTS civitai_advisor_chat_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        window_days INTEGER NOT NULL DEFAULT 30,
        model_id_filter TEXT,
        llm_model TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_civitai_advisor_chat_messages_created
        ON civitai_advisor_chat_messages(id DESC);
    `,
  },
];
