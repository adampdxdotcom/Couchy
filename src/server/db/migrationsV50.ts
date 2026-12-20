import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Migration V50: Persist inline SQLite-backed Advisor chart specs on each live chat turn.
 */
export const migrationsV50: SchemaMigration[] = [
  {
    version: 50,
    name: 'civitai_advisor_chat_charts_json',
    sql: `
      ALTER TABLE civitai_advisor_chat_messages
      ADD COLUMN charts_json TEXT NOT NULL DEFAULT '[]';
    `,
  },
];
