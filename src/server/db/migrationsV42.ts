import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Schema migration v42:
 * Adds local historical snapshot tables for Civitai creator-level growth metrics
 * (followers, downloads, generations, total models, thumbs up, Buzz) and
 * dual-domain leaderboard placements (`civitai.com` and `civitai.red`).
 */
export const migrationsV42: SchemaMigration[] = [
  {
    version: 42,
    name: 'civitai_creator_growth_and_leaderboard_snapshots',
    sql: `
      CREATE TABLE IF NOT EXISTS civitai_creator_metric_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        captured_at TEXT NOT NULL DEFAULT (datetime('now')),
        follower_count INTEGER NOT NULL DEFAULT 0,
        download_count INTEGER NOT NULL DEFAULT 0,
        generation_count INTEGER NOT NULL DEFAULT 0,
        upload_count INTEGER NOT NULL DEFAULT 0,
        thumbs_up_count INTEGER NOT NULL DEFAULT 0,
        tipped_amount_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_civitai_creator_metric_snapshots_captured
        ON civitai_creator_metric_snapshots(captured_at DESC);

      CREATE TABLE IF NOT EXISTS civitai_leaderboard_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        captured_at TEXT NOT NULL DEFAULT (datetime('now')),
        domain TEXT NOT NULL DEFAULT 'civitai.com',
        leaderboard_id TEXT NOT NULL,
        leaderboard_title TEXT NOT NULL,
        position INTEGER NOT NULL,
        score INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_civitai_leaderboard_snapshots_board_time
        ON civitai_leaderboard_snapshots(domain, leaderboard_id, captured_at DESC);
      CREATE INDEX IF NOT EXISTS idx_civitai_leaderboard_snapshots_captured
        ON civitai_leaderboard_snapshots(captured_at DESC);
    `,
  },
];
