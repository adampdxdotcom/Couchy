import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Schema migration v43:
 * Adds background Civitai telemetry & analytics snapshot tables for historical
 * post momentum, per-version model tracking, ClickHouse Buzz compensation/reach,
 * Creator Score progression, opportunistic view-count capture, and collector state.
 */
export const migrationsV43: SchemaMigration[] = [
  {
    version: 43,
    name: 'civitai_background_telemetry_snapshots',
    sql: `
      CREATE TABLE IF NOT EXISTS civitai_post_metric_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        civitai_post_id INTEGER NOT NULL,
        captured_at TEXT NOT NULL DEFAULT (datetime('now')),
        domain TEXT NOT NULL DEFAULT 'civitai.com',
        image_count INTEGER NOT NULL DEFAULT 1,
        reaction_count INTEGER NOT NULL DEFAULT 0,
        heart_count INTEGER NOT NULL DEFAULT 0,
        like_count INTEGER NOT NULL DEFAULT 0,
        laugh_count INTEGER NOT NULL DEFAULT 0,
        cry_count INTEGER NOT NULL DEFAULT 0,
        comment_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_civitai_post_snapshots_post_time
        ON civitai_post_metric_snapshots(civitai_post_id, captured_at);

      CREATE TABLE IF NOT EXISTS civitai_model_version_metric_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        civitai_model_id TEXT NOT NULL,
        civitai_version_id TEXT NOT NULL,
        version_name TEXT,
        base_model TEXT,
        captured_at TEXT NOT NULL DEFAULT (datetime('now')),
        download_count INTEGER NOT NULL DEFAULT 0,
        thumbs_up_count INTEGER NOT NULL DEFAULT 0,
        thumbs_down_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_civitai_version_snapshots_ver_time
        ON civitai_model_version_metric_snapshots(civitai_version_id, captured_at);
      CREATE INDEX IF NOT EXISTS idx_civitai_version_snapshots_model_time
        ON civitai_model_version_metric_snapshots(civitai_model_id, captured_at);

      CREATE TABLE IF NOT EXISTS civitai_buzz_compensation_daily (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        comp_date TEXT NOT NULL,
        civitai_version_id TEXT NOT NULL,
        account_type TEXT NOT NULL DEFAULT 'yellow',
        source TEXT NOT NULL DEFAULT 'compensation',
        model_name TEXT,
        version_name TEXT,
        total_buzz INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(comp_date, civitai_version_id, account_type, source)
      );
      CREATE INDEX IF NOT EXISTS idx_civitai_buzz_comp_date
        ON civitai_buzz_compensation_daily(comp_date DESC);

      CREATE TABLE IF NOT EXISTS civitai_earn_potential_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        captured_at TEXT NOT NULL DEFAULT (datetime('now')),
        users_30d INTEGER NOT NULL DEFAULT 0,
        jobs_30d INTEGER NOT NULL DEFAULT 0,
        avg_job_cost REAL NOT NULL DEFAULT 0,
        creator_comp_30d REAL NOT NULL DEFAULT 0,
        tips_30d REAL NOT NULL DEFAULT 0,
        total_30d REAL NOT NULL DEFAULT 0,
        raw_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_civitai_earn_potential_time
        ON civitai_earn_potential_snapshots(captured_at DESC);

      CREATE TABLE IF NOT EXISTS civitai_buzz_report_buckets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bucket_date TEXT NOT NULL,
        window_type TEXT NOT NULL DEFAULT 'day',
        account_type TEXT NOT NULL DEFAULT 'yellow',
        gained_buzz INTEGER NOT NULL DEFAULT 0,
        spent_buzz INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(bucket_date, window_type, account_type)
      );
      CREATE INDEX IF NOT EXISTS idx_civitai_buzz_report_date
        ON civitai_buzz_report_buckets(bucket_date DESC);

      CREATE TABLE IF NOT EXISTS civitai_creator_score_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        captured_at TEXT NOT NULL DEFAULT (datetime('now')),
        total_score INTEGER NOT NULL DEFAULT 0,
        achieved_count INTEGER NOT NULL DEFAULT 0,
        scores_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_civitai_creator_score_time
        ON civitai_creator_score_snapshots(captured_at DESC);

      CREATE TABLE IF NOT EXISTS civitai_engagement_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_type TEXT NOT NULL,
        entity_id INTEGER NOT NULL,
        captured_at TEXT NOT NULL DEFAULT (datetime('now')),
        views_7d INTEGER,
        views_30d INTEGER,
        views_all INTEGER,
        reactions_7d INTEGER NOT NULL DEFAULT 0,
        reactions_30d INTEGER NOT NULL DEFAULT 0,
        reactions_all INTEGER NOT NULL DEFAULT 0,
        comments_7d INTEGER NOT NULL DEFAULT 0,
        comments_30d INTEGER NOT NULL DEFAULT 0,
        comments_all INTEGER NOT NULL DEFAULT 0,
        collects_7d INTEGER NOT NULL DEFAULT 0,
        collects_30d INTEGER NOT NULL DEFAULT 0,
        collects_all INTEGER NOT NULL DEFAULT 0,
        downloads_all INTEGER,
        tipped_buzz_all INTEGER NOT NULL DEFAULT 0,
        nsfw_level INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_civitai_engagement_entity_time
        ON civitai_engagement_snapshots(entity_type, entity_id, captured_at);

      CREATE TABLE IF NOT EXISTS civitai_telemetry_collector_state (
        source_key TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'idle',
        last_attempt_at TEXT,
        last_success_at TEXT,
        next_due_at TEXT,
        items_last_run INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        meta_json TEXT
      );
    `,
  },
];
