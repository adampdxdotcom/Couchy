import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Schema migration v35: stores local time-series metric snapshots for the user's
 * uploaded Civitai models so Couchy can graph downloads and separated reactions over time.
 */
export const migrationsV35: SchemaMigration[] = [
  {
    version: 35,
    name: 'civitai_model_metric_snapshots',
    sql: `
      CREATE TABLE IF NOT EXISTS civitai_model_metric_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        civitai_model_id TEXT NOT NULL,
        captured_at TEXT NOT NULL DEFAULT (datetime('now')),
        download_count INTEGER NOT NULL DEFAULT 0,
        thumbs_up_count INTEGER NOT NULL DEFAULT 0,
        thumbs_down_count INTEGER NOT NULL DEFAULT 0,
        comment_count INTEGER NOT NULL DEFAULT 0,
        collected_count INTEGER NOT NULL DEFAULT 0,
        tipped_amount_count INTEGER NOT NULL DEFAULT 0,
        generation_count INTEGER NOT NULL DEFAULT 0,
        photo_reaction_count INTEGER NOT NULL DEFAULT 0,
        photo_comment_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_civitai_model_snapshots_model_time
        ON civitai_model_metric_snapshots(civitai_model_id, captured_at);
    `,
  },
];
