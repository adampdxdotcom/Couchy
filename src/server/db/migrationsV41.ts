import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Migration v41:
 * Adds `scheduled_at` to `image_civitai_drafts` so scheduled Civitai image posts
 * track their target release time distinctly from unpublished drafts and live posts.
 */
export const migrationsV41: SchemaMigration[] = [
  {
    version: 41,
    name: 'civitai_post_scheduled_at',
    sql: `
      ALTER TABLE image_civitai_drafts ADD COLUMN scheduled_at TEXT;
    `,
  },
];
