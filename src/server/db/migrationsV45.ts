import type { SchemaMigration } from './migrationsCore.ts';

/**
 * V45: Store Civitai's assigned per-image maturity rating (`nsfwLevel`: 1=PG .. 16=XXX)
 * on `image_civitai_drafts` so the Inspector CIVITAI POST card can show it alongside post status.
 */
export const migrationsV45: SchemaMigration[] = [
  {
    version: 45,
    name: 'image_civitai_drafts_nsfw_level',
    sql: `
      ALTER TABLE image_civitai_drafts ADD COLUMN civitai_nsfw_level INTEGER;
    `,
  },
];
