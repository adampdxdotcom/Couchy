import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Schema migration v34: stores multi-character IDs (up to 2) on generation_batches
 * while keeping legacy character_id populated with the primary character.
 */
export const migrationsV34: SchemaMigration[] = [
  {
    version: 34,
    name: 'generation_batches_multi_character_ids',
    sql: `
      ALTER TABLE generation_batches ADD COLUMN character_ids_json TEXT;
    `,
  },
];
