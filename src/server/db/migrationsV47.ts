import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Migration V47: Local history of Civitai models/versions and image posts scheduled
 * through Couchy so past releases remain visible (muted) on the full Schedule calendar
 * after Civitai publishes them and drops them from active draft/scheduled feeds.
 */
export const migrationsV47: SchemaMigration[] = [
  {
    version: 47,
    name: 'civitai_schedule_history',
    sql: `
      CREATE TABLE IF NOT EXISTS civitai_schedule_history (
        event_key TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        scheduled_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'scheduled',
        target_type TEXT,
        model_id INTEGER,
        version_id INTEGER,
        model_type TEXT,
        base_model TEXT,
        url TEXT,
        wizard_url TEXT,
        civitai_post_id INTEGER,
        image_id INTEGER,
        image_count INTEGER NOT NULL DEFAULT 1,
        character_name TEXT,
        filename TEXT,
        draft_url TEXT,
        published_url TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_civitai_schedule_history_scheduled_at
        ON civitai_schedule_history(scheduled_at DESC);

      CREATE INDEX IF NOT EXISTS idx_civitai_schedule_history_status
        ON civitai_schedule_history(status, scheduled_at DESC);
    `,
  },
];
