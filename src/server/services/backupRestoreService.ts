import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import Database from 'better-sqlite3';
import {
  LATEST_SCHEMA_MIGRATION_VERSION,
  closeDatabase,
  db,
  reopenDatabase,
  runMigrations,
} from '../db.ts';
import { appConfig } from '../config.ts';
import { logger } from '../logger.ts';
import { syncEnvAdminBootstrap } from './authService.ts';
import { notifyWorkspaceDataChanged } from './comfyuiLiveMonitor.ts';
import {
  createDatabaseBackup,
  resolveBackupFilePath,
  restoreScheduledBackupsFromSettings,
  stopScheduledBackups,
} from './backupService.ts';
import {
  waitForActiveDirectoryScan,
  waitForBackgroundThumbnailMigration,
} from './scannerService.ts';
import { waitForActiveModelInventorySync } from './modelInventoryService.ts';
import type { DatabaseRestoreResult } from '../../shared/apiSystemTypes.ts';

const SQLITE_HEADER_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');
const REQUIRED_CORE_TABLES = ['schema_migrations', 'images', 'app_settings'] as const;
export const MAX_RESTORE_UPLOAD_BYTES = 1024 * 1024 * 1024; // 1 GiB

export class BackupRestoreError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'BackupRestoreError';
    this.statusCode = statusCode;
  }
}

export interface RestoreLifecycleHooks {
  pauseBackgroundServices: () => Promise<void> | void;
  resumeBackgroundServices: () => Promise<void> | void;
}

let isRestoring = false;
let lifecycleHooks: RestoreLifecycleHooks | null = null;

/** Registers server lifecycle callbacks to pause/resume watchers during a live DB swap. */
export function registerRestoreLifecycleHooks(hooks: RestoreLifecycleHooks): void {
  lifecycleHooks = hooks;
}

/** Returns true while an in-process SQLite restore swap is actively running. */
export function isDatabaseRestoring(): boolean {
  return isRestoring;
}

/** Express middleware that returns 503 for concurrent API traffic during a DB swap. */
export function rejectWhileDatabaseRestoring(
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  if (isRestoring) {
    res.status(503).json({
      error: 'Database restore is currently in progress. Please retry in a moment.',
      code: 'DB_RESTORE_IN_PROGRESS',
    });
    return;
  }
  next();
}

function removeFileQuietly(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Ignore cleanup errors for transient files
  }
}

function removeSqliteSidecars(dbPath: string): void {
  removeFileQuietly(`${dbPath}-wal`);
  removeFileQuietly(`${dbPath}-shm`);
}

function makeTempPathInDbDir(prefix: string): string {
  const dbDir = path.dirname(path.resolve(appConfig.databasePath));
  fs.mkdirSync(dbDir, { recursive: true });
  const token = crypto.randomBytes(12).toString('hex');
  return path.join(dbDir, `.${prefix}-${token}.tmp`);
}

/**
 * Validates that `candidatePath` is a healthy Couchy SQLite database whose schema
 * version does not exceed this build, staging a normalized standalone copy for swap.
 */
function stageAndValidateCandidate(candidatePath: string): {
  stagePath: string;
  sourceSchemaVersion: number;
} {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(candidatePath);
  } catch {
    throw new BackupRestoreError('Selected backup file could not be read.', 404);
  }
  if (!stat.isFile() || stat.size < 100) {
    throw new BackupRestoreError('File is too small to be a valid SQLite database.', 400);
  }

  // Verify the 16-byte SQLite header before opening with better-sqlite3
  const header = Buffer.alloc(16);
  const fd = fs.openSync(candidatePath, 'r');
  try {
    fs.readSync(fd, header, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (!header.equals(SQLITE_HEADER_MAGIC)) {
    throw new BackupRestoreError('Invalid file format: expected a SQLite 3 (.db) database file.', 400);
  }

  // Work on a staging copy in the DB directory so stored backups are never mutated
  const stagePath = makeTempPathInDbDir('couchy-restore-stage');
  fs.copyFileSync(candidatePath, stagePath);

  let checkDb: Database.Database | null = null;
  try {
    checkDb = new Database(stagePath, { fileMustExist: true });
    checkDb.pragma('journal_mode = DELETE');

    const integrity = checkDb.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') {
      throw new BackupRestoreError('SQLite integrity check failed on the selected backup file.', 400);
    }

    const tableRows = checkDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const existingTables = new Set(tableRows.map((row) => row.name));
    const missingTables = REQUIRED_CORE_TABLES.filter((name) => !existingTables.has(name));
    if (missingTables.length > 0) {
      throw new BackupRestoreError(
        `This SQLite file is not a valid Couchy database (missing required tables: ${missingTables.join(', ')}).`,
        400
      );
    }

    const versionRow = checkDb
      .prepare('SELECT COALESCE(MAX(version), 0) AS maxVersion FROM schema_migrations')
      .get() as { maxVersion: number } | undefined;
    const sourceSchemaVersion = Number(versionRow?.maxVersion ?? 0);

    if (!Number.isFinite(sourceSchemaVersion) || sourceSchemaVersion < 1) {
      throw new BackupRestoreError(
        'Backup is missing Couchy schema migration history and cannot be restored safely.',
        400
      );
    }

    if (sourceSchemaVersion > LATEST_SCHEMA_MIGRATION_VERSION) {
      throw new BackupRestoreError(
        `This backup uses schema v${sourceSchemaVersion}, which is newer than this Couchy version supports (v${LATEST_SCHEMA_MIGRATION_VERSION}). Upgrade Couchy before restoring.`,
        400
      );
    }

    checkDb.close();
    checkDb = null;
    removeSqliteSidecars(stagePath);

    return { stagePath, sourceSchemaVersion };
  } catch (err: unknown) {
    try {
      checkDb?.close();
    } catch {
      // ignore close errors
    }
    removeFileQuietly(stagePath);
    removeSqliteSidecars(stagePath);
    if (err instanceof BackupRestoreError) throw err;
    throw new BackupRestoreError(
      'Selected file could not be opened as a valid Couchy SQLite database.',
      400
    );
  }
}

/** Replaces the live database file cleanly, falling back to copy+unlink across devices. */
function replaceLiveDatabaseFile(sourcePath: string, targetPath: string): void {
  try {
    fs.renameSync(sourcePath, targetPath);
  } catch {
    fs.copyFileSync(sourcePath, targetPath);
    removeFileQuietly(sourcePath);
  }
}

/**
 * Core in-process restore orchestrator:
 * 1) Validates candidate DB into a staging copy before touching live state.
 * 2) Pauses background writers and creates an automatic `pre-restore` safety backup.
 * 3) Closes live DB, swaps the file, reopens in WAL mode, and runs forward migrations.
 * 4) Rolls back automatically to the pre-restore safety backup if anything fails mid-swap.
 */
async function executeRestoreFromCandidate(
  candidatePath: string,
  displaySourceName: string
): Promise<DatabaseRestoreResult> {
  if (isRestoring) {
    throw new BackupRestoreError('A database restore is already in progress.', 409);
  }

  isRestoring = true;
  let stagePath: string | null = null;
  let backgroundPaused = false;
  let safetyBackupPath: string | null = null;
  let safetyBackupFilename = '';

  try {
    // 1. Validate candidate strictly before disturbing the live database
    const validated = stageAndValidateCandidate(candidatePath);
    stagePath = validated.stagePath;

    // 2. Pause scheduled backups and server background watchers/queues
    stopScheduledBackups();
    if (lifecycleHooks) {
      await lifecycleHooks.pauseBackgroundServices();
      backgroundPaused = true;
    }

    // 2b. Let any already-running library scan, model sync, or thumbnail pass finish cleanly
    await Promise.all([
      waitForActiveDirectoryScan(),
      waitForActiveModelInventorySync(),
      waitForBackgroundThumbnailMigration(),
    ]);

    // 3. Create an automatic pre-restore safety backup (exempt from scheduled rotation)
    const safetyBackup = await createDatabaseBackup('pre-restore');
    if (!safetyBackup.integrityOk) {
      throw new BackupRestoreError(
        'Pre-restore safety backup failed integrity verification. Restore aborted.',
        500
      );
    }
    safetyBackupPath = safetyBackup.filePath;
    safetyBackupFilename = safetyBackup.filename;

    // 4. Close live handle, remove WAL/SHM sidecars, swap file, reopen, and migrate forward
    try {
      closeDatabase();
      removeSqliteSidecars(appConfig.databasePath);
      replaceLiveDatabaseFile(stagePath, appConfig.databasePath);
      stagePath = null;

      reopenDatabase(appConfig.databasePath);
      runMigrations();

      const postCheck = db.pragma('integrity_check', { simple: true });
      if (postCheck !== 'ok') {
        throw new Error('Post-restore integrity_check returned non-ok');
      }

      syncEnvAdminBootstrap();
      restoreScheduledBackupsFromSettings();
      notifyWorkspaceDataChanged();
    } catch (swapErr: unknown) {
      logger.error('Backups', 'Database restore swap failed; attempting rollback', swapErr);
      try {
        closeDatabase();
      } catch {
        // ignore close failure during rollback
      }
      if (safetyBackupPath && fs.existsSync(safetyBackupPath)) {
        removeSqliteSidecars(appConfig.databasePath);
        fs.copyFileSync(safetyBackupPath, appConfig.databasePath);
        reopenDatabase(appConfig.databasePath);
        runMigrations();
        syncEnvAdminBootstrap();
        restoreScheduledBackupsFromSettings();
      }
      throw new BackupRestoreError(
        `Database restore failed and was safely rolled back using ${safetyBackupFilename}.`,
        500
      );
    }

    logger.info(
      'Backups',
      `Database restored from ${displaySourceName} (schema v${validated.sourceSchemaVersion} -> v${LATEST_SCHEMA_MIGRATION_VERSION}); safety backup: ${safetyBackupFilename}`
    );

    return {
      restoredFrom: displaySourceName,
      safetyBackupFilename,
      sourceSchemaVersion: validated.sourceSchemaVersion,
      currentSchemaVersion: LATEST_SCHEMA_MIGRATION_VERSION,
      integrityOk: true,
      reauthMayBeRequired: appConfig.authEnabled,
    };
  } finally {
    if (stagePath) {
      removeFileQuietly(stagePath);
      removeSqliteSidecars(stagePath);
    }
    isRestoring = false;
    if (backgroundPaused && lifecycleHooks) {
      Promise.resolve(lifecycleHooks.resumeBackgroundServices()).catch((err) => {
        logger.error('Backups', 'Failed to resume background services after restore', err);
      });
    }
  }
}

/** Restores the live database from an existing `.db` snapshot stored in `BACKUP_PATH`. */
export async function restoreDatabaseFromSnapshot(
  filename: string
): Promise<DatabaseRestoreResult> {
  const resolved = resolveBackupFilePath(filename);
  if (!resolved) {
    throw new BackupRestoreError('Backup snapshot not found.', 404);
  }
  return executeRestoreFromCandidate(resolved, path.basename(resolved));
}

/** Restores the live database from a streamed upload temp file, deleting the temp file afterward. */
export async function restoreDatabaseFromUploadedFile(
  tempFilePath: string,
  originalFilename?: string
): Promise<DatabaseRestoreResult> {
  const safeDisplayName =
    String(originalFilename || '')
      .replace(/[^a-zA-Z0-9._ -]/g, '')
      .trim()
      .slice(0, 120) || 'uploaded-backup.db';
  try {
    return await executeRestoreFromCandidate(tempFilePath, safeDisplayName);
  } finally {
    removeFileQuietly(tempFilePath);
    removeSqliteSidecars(tempFilePath);
  }
}

/**
 * Streams a raw binary request body directly to a temp file in the DB directory
 * while enforcing a strict byte cap without buffering the file in memory.
 */
export function streamRestoreUploadToTempFile(
  req: Request,
  maxBytes: number = MAX_RESTORE_UPLOAD_BYTES
): Promise<string> {
  return new Promise((resolve, reject) => {
    const tempPath = makeTempPathInDbDir('couchy-restore-upload');
    const out = fs.createWriteStream(tempPath, { flags: 'wx', mode: 0o600 });
    let totalBytes = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      req.unpipe?.(out);
      out.destroy();
      removeFileQuietly(tempPath);
      reject(err);
    };

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        req.pause();
        fail(
          new BackupRestoreError(
            `Uploaded backup exceeds the maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`,
            413
          )
        );
        return;
      }
      if (!out.write(chunk)) {
        req.pause();
        out.once('drain', () => {
          if (!settled) req.resume();
        });
      }
    });

    req.on('aborted', () => {
      fail(new BackupRestoreError('Backup upload was cancelled before completion.', 400));
    });

    req.on('error', () => {
      fail(new BackupRestoreError('Failed while reading uploaded backup stream.', 400));
    });

    req.on('end', () => {
      if (settled) return;
      if (totalBytes === 0) {
        fail(new BackupRestoreError('Uploaded backup file is empty.', 400));
        return;
      }
      out.end();
    });

    out.on('error', () => {
      fail(new BackupRestoreError('Failed to stage uploaded backup file on disk.', 500));
    });

    out.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve(tempPath);
    });
  });
}
