import type { SchemaMigration } from './migrationsCore.ts';

/**
 * Migration V48: Local queue of Couchy-orchestrated Civitai Showcase schedule jobs
 * (publish/update section snapshots, toggle visibility, and delayed add-item pins).
 */
export const migrationsV48: SchemaMigration[] = [
  {
    version: 48,
    name: 'civitai_showcase_schedules',
    sql: `
      CREATE TABLE IF NOT EXISTS civitai_showcase_schedules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action_type TEXT NOT NULL,
        title TEXT NOT NULL,
        scheduled_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        payload_json TEXT NOT NULL,
        last_error TEXT,
        executed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_civitai_showcase_schedules_status_time
        ON civitai_showcase_schedules(status, scheduled_at ASC);
    `,
  },
];
