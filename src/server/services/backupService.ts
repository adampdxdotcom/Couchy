import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { db } from '../db.ts';
import { appConfig } from '../config.ts';
import { logger } from '../logger.ts';
import { getNumberSetting, setSetting } from './settingsService.ts';

export const SCHEDULED_BACKUP_HOURS_SETTING_KEY = 'scheduled_backup_hours';
export const MAX_SCHEDULED_BACKUPS = 10;
const SCHEDULED_BACKUP_FILE_RE = /^gallery-backup-scheduled-.*\.db$/;
const SAFE_BACKUP_FILENAME_RE = /^[a-zA-Z0-9._-]+\.db$/;

let backupTimer: ReturnType<typeof setInterval> | null = null;

/** Normalizes a standalone backup snapshot to DELETE journal mode and verifies PRAGMA integrity_check. */
function verifyBackupFileIntegrity(filePath: string): boolean {
  let checkDb: Database.Database | null = null;
  try {
    checkDb = new Database(filePath, { fileMustExist: true });
    checkDb.pragma('journal_mode = DELETE');
    return checkDb.pragma('integrity_check', { simple: true }) === 'ok';
  } catch {
    return false;
  } finally {
    try {
      checkDb?.close();
    } catch {
      // ignore close errors
    }
  }
}

/**
 * Resolves a requested `.db` backup filename strictly within `appConfig.backupPath`.
 * Returns `null` if the name is invalid, escapes the backup directory, or does not exist.
 */
export function resolveBackupFilePath(filename: string): string | null {
  const cleanName = String(filename || '').trim();
  if (!cleanName || path.basename(cleanName) !== cleanName || !SAFE_BACKUP_FILENAME_RE.test(cleanName)) {
    return null;
  }
  const baseDir = path.resolve(appConfig.backupPath);
  const candidate = path.resolve(baseDir, cleanName);
  if (!candidate.startsWith(`${baseDir}${path.sep}`)) {
    return null;
  }
  try {
    const stat = fs.statSync(candidate);
    return stat.isFile() ? candidate : null;
  } catch {
    return null;
  }
}

/**
 * Creates a safe SQLite binary backup in BACKUP_PATH and verifies the written snapshot file.
 */
export async function createDatabaseBackup(label = 'manual'): Promise<{
  filename: string;
  filePath: string;
  sizeBytes: number;
  createdAt: string;
  integrityOk: boolean;
}> {
  fs.mkdirSync(appConfig.backupPath, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '');
  const filename = `gallery-backup-${safeLabel}-${timestamp}.db`;
  const destPath = path.join(appConfig.backupPath, filename);

  await db.backup(destPath);
  const integrityOk = verifyBackupFileIntegrity(destPath);
  const stat = fs.statSync(destPath);

  if (safeLabel === 'scheduled') {
    pruneScheduledBackups();
  }

  return {
    filename,
    filePath: destPath,
    sizeBytes: stat.size,
    createdAt: new Date().toISOString(),
    integrityOk,
  };
}

/**
 * Deletes oldest scheduled SQLite snapshots beyond `maxKeep`, leaving manual backups untouched.
 */
export function pruneScheduledBackups(maxKeep = MAX_SCHEDULED_BACKUPS): string[] {
  if (maxKeep < 1 || !fs.existsSync(appConfig.backupPath)) return [];
  const entries = fs
    .readdirSync(appConfig.backupPath)
    .filter((f) => SCHEDULED_BACKUP_FILE_RE.test(f))
    .map((filename) => {
      const fullPath = path.join(appConfig.backupPath, filename);
      const stat = fs.statSync(fullPath);
      return { filename, fullPath, mtimeMs: stat.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.filename.localeCompare(a.filename));

  const removed: string[] = [];
  for (const stale of entries.slice(maxKeep)) {
    try {
      fs.unlinkSync(stale.fullPath);
      removed.push(stale.filename);
    } catch (err) {
      logger.warn('Backups', `Failed to remove rotated backup ${stale.filename}: ${String(err)}`);
    }
  }
  return removed;
}

export function listDatabaseBackups() {
  if (!fs.existsSync(appConfig.backupPath)) return [];
  return fs
    .readdirSync(appConfig.backupPath)
    .filter((f) => f.endsWith('.db'))
    .map((f) => {
      const full = path.join(appConfig.backupPath, f);
      const stat = fs.statSync(full);
      return {
        filename: f,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
        type: 'sqlite_binary' as const,
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function configureScheduledBackups(
  hours: number,
  options?: { persist?: boolean }
): number {
  const normalized =
    Number.isFinite(hours) && hours > 0 ? Math.min(500, hours) : 0;
  appConfig.scheduledBackupHours = normalized;
  if (options?.persist !== false) {
    setSetting(SCHEDULED_BACKUP_HOURS_SETTING_KEY, String(normalized));
  }
  if (backupTimer) {
    clearInterval(backupTimer);
    backupTimer = null;
  }
  if (normalized > 0) {
    backupTimer = setInterval(() => {
      createDatabaseBackup('scheduled').catch((err) =>
        logger.error('Backups', 'Scheduled backup failed', err)
      );
    }, normalized * 3600 * 1000);
  }
  return normalized;
}

/**
 * Restores persisted scheduled backup interval from `app_settings` on server startup.
 */
export function restoreScheduledBackupsFromSettings(): number {
  const savedHours = getNumberSetting(
    SCHEDULED_BACKUP_HOURS_SETTING_KEY,
    appConfig.scheduledBackupHours
  );
  return configureScheduledBackups(savedHours, { persist: false });
}

/**
 * Stops the scheduled backup timer during graceful server shutdown without altering saved settings.
 */
export function stopScheduledBackups(): void {
  if (backupTimer) {
    clearInterval(backupTimer);
    backupTimer = null;
  }
}
