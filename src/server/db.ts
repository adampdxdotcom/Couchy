import Database from 'better-sqlite3';
import { appConfig } from './config.ts';
import { migrationsCore, type SchemaMigration } from './db/migrationsCore.ts';
import { migrationsV2ToV14 } from './db/migrationsV2ToV14.ts';
import { migrationsV15ToV28 } from './db/migrationsV15ToV28.ts';
import { migrationsV29 } from './db/migrationsV29.ts';
import { migrationsV30 } from './db/migrationsV30.ts';
import { migrationsV31 } from './db/migrationsV31.ts';
import { migrationsV32 } from './db/migrationsV32.ts';
import { migrationsV33 } from './db/migrationsV33.ts';
import { migrationsV34 } from './db/migrationsV34.ts';
import { migrationsV35 } from './db/migrationsV35.ts';
import { migrationsV36 } from './db/migrationsV36.ts';
import { migrationsV37 } from './db/migrationsV37.ts';
import { migrationsV38 } from './db/migrationsV38.ts';
import { migrationsV39 } from './db/migrationsV39.ts';
import { migrationsV40 } from './db/migrationsV40.ts';
import { migrationsV41 } from './db/migrationsV41.ts';
import { migrationsV42 } from './db/migrationsV42.ts';
import { migrationsV43 } from './db/migrationsV43.ts';
import { migrationsV44 } from './db/migrationsV44.ts';
import { migrationsV45 } from './db/migrationsV45.ts';
import { migrationsV46 } from './db/migrationsV46.ts';
import { migrationsV47 } from './db/migrationsV47.ts';
import { migrationsV48 } from './db/migrationsV48.ts';
import { migrationsV49 } from './db/migrationsV49.ts';
import { migrationsV50 } from './db/migrationsV50.ts';
import { seedPromptsAndLlmSettings } from './db/seedPromptsAndLlm.ts';
import { seedWorkflowsAndInstances } from './db/seedWorkflowsAndInstances.ts';

/**
 * Initialize SQLite database in WAL mode with foreign keys enabled.
 */
export const db = new Database(appConfig.databasePath);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

const ALL_MIGRATIONS: SchemaMigration[] = [
  ...migrationsCore,
  ...migrationsV2ToV14,
  ...migrationsV15ToV28,
  ...migrationsV29,
  ...migrationsV30,
  ...migrationsV31,
  ...migrationsV32,
  ...migrationsV33,
  ...migrationsV34,
  ...migrationsV35,
  ...migrationsV36,
  ...migrationsV37,
  ...migrationsV38,
  ...migrationsV39,
  ...migrationsV40,
  ...migrationsV41,
  ...migrationsV42,
  ...migrationsV43,
  ...migrationsV44,
  ...migrationsV45,
  ...migrationsV46,
  ...migrationsV47,
  ...migrationsV48,
  ...migrationsV49,
  ...migrationsV50,
];

/**
 * Runs pending versioned schema migrations and idempotent startup seeders.
 */
export function runMigrations(targetDb: Database.Database = db): void {
  targetDb.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const applied = new Set<number>(
    (targetDb.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map(
      (r) => r.version
    )
  );

  const insertMigration = targetDb.prepare(
    'INSERT INTO schema_migrations (version, name) VALUES (?, ?)'
  );
  for (const migration of ALL_MIGRATIONS) {
    if (!applied.has(migration.version)) {
      const tx = targetDb.transaction(() => {
        targetDb.exec(migration.sql);
        insertMigration.run(migration.version, migration.name);
      });
      tx();
    }
  }

  seedPromptsAndLlmSettings(targetDb);
  seedWorkflowsAndInstances(targetDb);
}
