import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Schema migration v38: stores Civitai `modelVersionIds` and `baseModel` metadata on
 * `civitai_account_posts` so initial model showcase posts and direct uploads can be linked
 * directly to Model Stats and Character Stats without extra API calls.
 */
export const migrationsV38: SchemaMigration[] = [
  {
    version: 38,
    name: 'civitai_account_posts_model_versions',
    sql: `
      ALTER TABLE civitai_account_posts ADD COLUMN model_version_ids_json TEXT;
      ALTER TABLE civitai_account_posts ADD COLUMN base_model TEXT;
    `,
  },
];
