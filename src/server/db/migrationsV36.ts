import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Schema migration v36: adds retirement lifecycle fields to characters so retired
 * characters and their exclusive LoRAs can be hidden/uninstalled while keeping photos
 * and redownload metadata intact for later reactivation.
 */
export const migrationsV36: SchemaMigration[] = [
  {
    version: 36,
    name: 'characters_retire_lifecycle',
    sql: `
      ALTER TABLE characters ADD COLUMN is_retired INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE characters ADD COLUMN retired_at TEXT;
      CREATE INDEX IF NOT EXISTS idx_characters_is_retired ON characters(is_retired);
    `,
  },
];
