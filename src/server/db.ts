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
import { migrationsV51 } from './db/migrationsV51.ts';
import { migrationsV52 } from './db/migrationsV52.ts';
import { seedPromptsAndLlmSettings } from './db/seedPromptsAndLlm.ts';
import { seedWorkflowsAndInstances } from './db/seedWorkflowsAndInstances.ts';

/** Opens a SQLite connection with Couchy's standard WAL, FK, and busy_timeout pragmas. */
function openSqliteConnection(dbPath: string): Database.Database {
  const conn = new Database(dbPath);
  conn.pragma('journal_mode = WAL');
  conn.pragma('foreign_keys = ON');
  conn.pragma('busy_timeout = 5000');
  return conn;
}

let currentDb: Database.Database = openSqliteConnection(appConfig.databasePath);

/**
 * Live proxy over the active SQLite connection so all modules automatically
 * observe the new handle after an in-process database restore.
 */
export const db: Database.Database = new Proxy({} as Database.Database, {
  get(_target, prop) {
    const value = Reflect.get(currentDb, prop, currentDb);
    return typeof value === 'function' ? value.bind(currentDb) : value;
  },
  set(_target, prop, value) {
    return Reflect.set(currentDb, prop, value, currentDb);
  },
  has(_target, prop) {
    return Reflect.has(currentDb, prop);
  },
});

/** Checkpoints WAL and closes the active SQLite connection cleanly. */
export function closeDatabase(): void {
  if (!currentDb.open) return;
  try {
    currentDb.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // Ignore checkpoint errors if the handle is already closing or read-only
  }
  currentDb.close();
}

/** Closes any open connection and opens a fresh SQLite handle at `dbPath`. */
export function reopenDatabase(dbPath: string = appConfig.databasePath): Database.Database {
  if (currentDb.open) {
    closeDatabase();
  }
  currentDb = openSqliteConnection(dbPath);
  return currentDb;
}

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
  ...migrationsV51,
  ...migrationsV52,
];

/** Highest schema migration version supported by this build of Couchy. */
export const LATEST_SCHEMA_MIGRATION_VERSION = ALL_MIGRATIONS.reduce(
  (max, m) => Math.max(max, m.version),
  0
);

/**
 * Runs pending versioned schema migrations and idempotent startup seeders.
 */
export function runMigrations(targetDb: Database.Database = currentDb): void {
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
