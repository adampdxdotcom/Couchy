import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Migration v40:
 * - Tracks manual Share-on-Civitai opt-outs on `characters` so auto-enable never overrides an explicit Off toggle.
 * - Tracks Civitai publication status (`Draft` / `Scheduled` / `Published`) on `models` to detect models going live.
 */
export const migrationsV40: SchemaMigration[] = [
  {
    version: 40,
    name: 'civitai_auto_share_eligibility',
    sql: `
      ALTER TABLE characters ADD COLUMN civitai_share_manual_off INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE models ADD COLUMN civitai_model_status TEXT;
    `,
  },
];
