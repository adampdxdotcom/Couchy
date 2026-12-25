import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import Database from 'better-sqlite3';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let server: http.Server;
let baseUrl = '';
let appConfig: typeof import('../src/server/config.ts').appConfig;
let dbModule: typeof import('../src/server/db.ts');
let backupService: typeof import('../src/server/services/backupService.ts');
let restoreService: typeof import('../src/server/services/backupRestoreService.ts');
let settingsService: typeof import('../src/server/services/settingsService.ts');

before(async () => {
  ctx = await initTempDb('couchy-backup-restore-test');
  ({ appConfig } = await import('../src/server/config.ts'));
  appConfig.backupPath = path.join(path.dirname(ctx.dbPath), 'backups');
  dbModule = await import('../src/server/db.ts');
  backupService = await import('../src/server/services/backupService.ts');
  restoreService = await import('../src/server/services/backupRestoreService.ts');
  settingsService = await import('../src/server/services/settingsService.ts');

  const { systemMaintenanceRouter } = await import(
    '../src/server/routes/systemMaintenanceRoutes.ts'
  );

  const app = express();
  app.use('/api', restoreService.rejectWhileDatabaseRestoring);
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', systemMaintenanceRouter);

  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  backupService.stopScheduledBackups();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  ctx.cleanup();
});

describe('SQLite database restore (snapshot and binary upload)', () => {
  it('restores live DB from a stored snapshot, creates a pre-restore safety backup, and invokes lifecycle hooks', async () => {
    const events: string[] = [];
    restoreService.registerRestoreLifecycleHooks({
      pauseBackgroundServices: () => {
        events.push('pause');
      },
      resumeBackgroundServices: () => {
        events.push('resume');
      },
    });

    settingsService.setSetting('restore_test_marker', 'state-v1');
    const snap1 = await backupService.createDatabaseBackup('manual');
    assert.equal(snap1.integrityOk, true);

    settingsService.setSetting('restore_test_marker', 'state-v2');
    assert.equal(settingsService.getSetting('restore_test_marker'), 'state-v2');

    const res = await fetch(`${baseUrl}/api/backups/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: snap1.filename }),
    });
    assert.equal(res.status, 200);
    const payload = (await res.json()) as {
      ok: boolean;
      result: {
        restoredFrom: string;
        safetyBackupFilename: string;
        sourceSchemaVersion: number;
        currentSchemaVersion: number;
        integrityOk: boolean;
      };
    };

    assert.equal(payload.ok, true);
    assert.equal(payload.result.restoredFrom, snap1.filename);
    assert.equal(payload.result.integrityOk, true);
    assert.match(payload.result.safetyBackupFilename, /^gallery-backup-pre-restore-.*\.db$/);
    assert.equal(payload.result.currentSchemaVersion, dbModule.LATEST_SCHEMA_MIGRATION_VERSION);

    // Live DB handle (including Proxy references) now serves state-v1
    assert.equal(settingsService.getSetting('restore_test_marker'), 'state-v1');
    assert.deepEqual(events, ['pause', 'resume']);

    // Automatic pre-restore safety backup preserved state-v2 on disk
    const safetyPath = backupService.resolveBackupFilePath(payload.result.safetyBackupFilename);
    assert.ok(safetyPath && fs.existsSync(safetyPath));
    const safetyDb = new Database(safetyPath, { readonly: true });
    try {
      const row = safetyDb
        .prepare("SELECT value FROM app_settings WHERE key = 'restore_test_marker'")
        .get() as { value: string } | undefined;
      assert.equal(row?.value, 'state-v2');
    } finally {
      safetyDb.close();
    }

    // Streamed binary upload restore brings state-v2 back from the safety backup bytes
    const safetyBytes = fs.readFileSync(safetyPath);
    const uploadRes = await fetch(`${baseUrl}/api/backups/restore-upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Backup-Filename': 'downloaded-copy.db',
      },
      body: safetyBytes,
    });
    assert.equal(uploadRes.status, 200);
    const uploadPayload = (await uploadRes.json()) as { ok: boolean; result: { restoredFrom: string } };
    assert.equal(uploadPayload.ok, true);
    assert.equal(uploadPayload.result.restoredFrom, 'downloaded-copy.db');
    assert.equal(settingsService.getSetting('restore_test_marker'), 'state-v2');

    // Confirm no stray temporary restore files were left in the DB directory
    const dbDirFiles = fs.readdirSync(path.dirname(ctx.dbPath));
    assert.equal(
      dbDirFiles.filter((f) => f.includes('.couchy-restore-')).length,
      0
    );
  });

  it('rejects invalid files, non-Couchy SQLite files, newer schemas, and traversal paths without touching live DB', async () => {
    settingsService.setSetting('restore_guard_marker', 'keep-intact');

    // 1. Path traversal on snapshot restore -> 404
    const traversalRes = await fetch(`${baseUrl}/api/backups/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: '../test-gallery.db' }),
    });
    assert.equal(traversalRes.status, 404);

    // 2. Non-SQLite text upload -> 400
    const badMagicRes = await fetch(`${baseUrl}/api/backups/restore-upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from('not a sqlite database file at all '.repeat(8)),
    });
    assert.equal(badMagicRes.status, 400);

    // 3. Valid SQLite file missing Couchy core tables -> 400
    const foreignDbPath = path.join(path.dirname(ctx.dbPath), 'foreign.db');
    const foreignDb = new Database(foreignDbPath);
    foreignDb.exec('CREATE TABLE random_notes (id INTEGER PRIMARY KEY, body TEXT);');
    foreignDb.close();

    const foreignRes = await fetch(`${baseUrl}/api/backups/restore-upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: fs.readFileSync(foreignDbPath),
    });
    assert.equal(foreignRes.status, 400);
    const foreignErr = (await foreignRes.json()) as { error: string };
    assert.match(foreignErr.error, /not a valid Couchy database/i);

    // 4. Backup claiming a future schema version -> 400
    const futureBackup = await backupService.createDatabaseBackup('manual');
    const futureCopyPath = path.join(path.dirname(ctx.dbPath), 'future-schema.db');
    fs.copyFileSync(futureBackup.filePath, futureCopyPath);
    const futureDb = new Database(futureCopyPath);
    futureDb
      .prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)')
      .run(dbModule.LATEST_SCHEMA_MIGRATION_VERSION + 5, 'future_migration');
    futureDb.close();

    const futureRes = await fetch(`${baseUrl}/api/backups/restore-upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: fs.readFileSync(futureCopyPath),
    });
    assert.equal(futureRes.status, 400);
    const futureErr = (await futureRes.json()) as { error: string };
    assert.match(futureErr.error, /newer than this Couchy version supports/i);

    // 5. Empty upload -> 400, JSON content-type -> 415
    const emptyRes = await fetch(`${baseUrl}/api/backups/restore-upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.alloc(0),
    });
    assert.equal(emptyRes.status, 400);

    const wrongCtRes = await fetch(`${baseUrl}/api/backups/restore-upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oops: true }),
    });
    assert.equal(wrongCtRes.status, 415);

    // Live DB remained completely untouched throughout all rejected attempts
    assert.equal(settingsService.getSetting('restore_guard_marker'), 'keep-intact');
  });

  it('waits for an active directory scan to finish cleanly before swapping the database', async () => {
    const { runDirectoryScan, getActiveScanStatus } = await import(
      '../src/server/services/scannerService.ts'
    );
    const tempOutDir = path.join(path.dirname(ctx.dbPath), 'scan-output');
    fs.mkdirSync(tempOutDir, { recursive: true });
    appConfig.comfyuiOutputDir = tempOutDir;

    settingsService.setSetting('scan_race_marker', 'pre-scan-snapshot');
    const snap = await backupService.createDatabaseBackup('manual');
    settingsService.setSetting('scan_race_marker', 'mutated-during-scan');

    // Start an asynchronous directory scan and immediately trigger restore before it finishes
    const scanJobId = await runDirectoryScan('incremental');
    assert.ok(scanJobId > 0);

    const result = await restoreService.restoreDatabaseFromSnapshot(snap.filename);
    assert.equal(result.integrityOk, true);
    assert.equal(settingsService.getSetting('scan_race_marker'), 'pre-scan-snapshot');

    // Verify the safety backup recorded the completed scan job (meaning scan finished before swap)
    const safetyPath = backupService.resolveBackupFilePath(result.safetyBackupFilename);
    assert.ok(safetyPath && fs.existsSync(safetyPath));
    const safetyDb = new Database(safetyPath, { readonly: true });
    try {
      const scanRow = safetyDb
        .prepare('SELECT status FROM scan_jobs WHERE id = ?')
        .get(scanJobId) as { status: string } | undefined;
      assert.equal(scanRow?.status, 'completed');
    } finally {
      safetyDb.close();
    }

    // Active scan tracker is clean after restore
    const status = getActiveScanStatus() as { status?: string } | null;
    assert.notEqual(status?.status, 'running');
  });
});
