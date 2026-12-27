import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Adds `tags_json` to `generation_batches` so Quick Gen `#hashtag` pills persist on the batch
 * and auto-tag every produced image once ComfyUI finishes.
 */
export const migrationsV52: SchemaMigration[] = [
  {
    version: 52,
    name: 'add_generation_batch_tags',
    sql: `
      ALTER TABLE generation_batches
        ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';
    `,
  },
];
