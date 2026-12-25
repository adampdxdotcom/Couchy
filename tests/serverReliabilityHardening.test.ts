import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let server: http.Server;
let baseUrl = '';
let appConfig: typeof import('../src/server/config.ts').appConfig;
let backupService: typeof import('../src/server/services/backupService.ts');
let getNumberSetting: typeof import('../src/server/services/settingsService.ts').getNumberSetting;

before(async () => {
  ctx = await initTempDb('couchy-reliability-hardening-test');
  ({ appConfig } = await import('../src/server/config.ts'));
  appConfig.backupPath = path.join(path.dirname(ctx.dbPath), 'backups');
  backupService = await import('../src/server/services/backupService.ts');
  ({ getNumberSetting } = await import('../src/server/services/settingsService.ts'));
  const { apiErrorHandler, securityHeadersMiddleware } = await import(
    '../src/server/middleware/httpHardening.ts'
  );
  const { systemMaintenanceRouter } = await import(
    '../src/server/routes/systemMaintenanceRoutes.ts'
  );

  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeadersMiddleware);
  app.use(express.json({ limit: '1kb' }));
  app.use('/api', systemMaintenanceRouter);

  app.get('/api/ping', (_req, res) => {
    res.json({ ok: true });
  });
  app.post('/api/echo', (req, res) => {
    res.json({ body: req.body });
  });
  app.get('/api/boom', () => {
    throw new Error('secret database password leaked in stack');
  });
  app.get('/api/bad-input', (_req, _res, next) => {
    const err = Object.assign(new Error('Invalid filter parameter.'), { statusCode: 422 });
    next(err);
  });
  app.use(apiErrorHandler);

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

after(async () => {
  backupService?.stopScheduledBackups();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  ctx?.cleanup();
});

describe('scheduled backup persistence and rotation', () => {
  it('persists interval in app_settings, restores after restart, and stops cleanly without erasing setting', () => {
    const active = backupService.configureScheduledBackups(24);
    assert.equal(active, 24);
    assert.equal(appConfig.scheduledBackupHours, 24);
    assert.equal(
      getNumberSetting(backupService.SCHEDULED_BACKUP_HOURS_SETTING_KEY, 0),
      24
    );

    // Simulate graceful shutdown + fresh process boot where in-memory config starts at 0
    backupService.stopScheduledBackups();
    appConfig.scheduledBackupHours = 0;

    const restored = backupService.restoreScheduledBackupsFromSettings();
    assert.equal(restored, 24);
    assert.equal(appConfig.scheduledBackupHours, 24);

    // Turning off persists 0 cleanly
    backupService.configureScheduledBackups(0);
    assert.equal(
      getNumberSetting(backupService.SCHEDULED_BACKUP_HOURS_SETTING_KEY, -1),
      0
    );
  });

  it('prunes oldest scheduled backups past cap while leaving manual backups and JSON exports untouched', async () => {
    fs.mkdirSync(appConfig.backupPath, { recursive: true });
    const baseTime = Date.now() - 60_000;

    // Seed 12 scheduled backups, 2 manual backups, and 1 JSON annotations export
    for (let i = 1; i <= 12; i++) {
      const name = `gallery-backup-scheduled-2026-01-${String(i).padStart(2, '0')}T00-00-00-000Z.db`;
      const fullPath = path.join(appConfig.backupPath, name);
      fs.writeFileSync(fullPath, `db-${i}`);
      const mtime = new Date(baseTime + i * 1000);
      fs.utimesSync(fullPath, mtime, mtime);
    }

    const manualFile = path.join(
      appConfig.backupPath,
      'gallery-backup-manual-2025-12-01T00-00-00-000Z.db'
    );
    const jsonFile = path.join(appConfig.backupPath, 'annotations-2025-12-01.json');
    fs.writeFileSync(manualFile, 'manual-db');
    fs.writeFileSync(jsonFile, '{}');

    // Creating a new scheduled backup automatically prunes down to MAX_SCHEDULED_BACKUPS (10)
    await backupService.createDatabaseBackup('scheduled');

    const remainingFiles = fs.readdirSync(appConfig.backupPath);
    const remainingScheduled = remainingFiles
      .filter((f) => f.startsWith('gallery-backup-scheduled-'))
      .sort();

    assert.equal(remainingScheduled.length, backupService.MAX_SCHEDULED_BACKUPS);
    assert.ok(!remainingFiles.includes('gallery-backup-scheduled-2026-01-01T00-00-00-000Z.db'));
    assert.ok(!remainingFiles.includes('gallery-backup-scheduled-2026-01-02T00-00-00-000Z.db'));
    assert.ok(!remainingFiles.includes('gallery-backup-scheduled-2026-01-03T00-00-00-000Z.db'));
    assert.ok(remainingFiles.includes('gallery-backup-manual-2025-12-01T00-00-00-000Z.db'));
    assert.ok(remainingFiles.includes('annotations-2025-12-01.json'));
  });

  it('verifies written .db snapshot integrity, blocks traversal, and streams backup downloads', async () => {
    const created = await backupService.createDatabaseBackup('manual');
    assert.equal(created.integrityOk, true);
    assert.ok(created.filename.endsWith('.db'));

    // Valid snapshot resolves strictly inside backupPath; traversal and non-.db names are rejected
    assert.equal(backupService.resolveBackupFilePath(created.filename), created.filePath);
    assert.equal(backupService.resolveBackupFilePath('../gallery.db'), null);
    assert.equal(backupService.resolveBackupFilePath('annotations-2025-12-01.json'), null);
    assert.equal(backupService.resolveBackupFilePath('missing-backup.db'), null);

    // Listing only returns .db SQLite snapshots
    const listed = backupService.listDatabaseBackups();
    assert.ok(listed.length > 0);
    assert.ok(listed.every((b) => b.filename.endsWith('.db') && b.type === 'sqlite_binary'));

    // Download endpoint streams exact SQLite binary with attachment header
    const dlRes = await fetch(`${baseUrl}/api/backups/${encodeURIComponent(created.filename)}/download`);
    assert.equal(dlRes.status, 200);
    assert.match(dlRes.headers.get('content-disposition') || '', new RegExp(created.filename));
    const dlBytes = Buffer.from(await dlRes.arrayBuffer());
    const diskBytes = fs.readFileSync(created.filePath);
    assert.equal(dlBytes.length, diskBytes.length);
    assert.equal(dlBytes.subarray(0, 15).toString('utf8'), 'SQLite format 3');

    // Invalid or non-existent backup names return clean 404 JSON
    const badRes = await fetch(`${baseUrl}/api/backups/${encodeURIComponent('../evil.db')}/download`);
    assert.equal(badRes.status, 404);
  });
});

describe('HTTP hardening middleware and JSON error handler', () => {
  it('sets defensive headers and hides X-Powered-By', async () => {
    const res = await fetch(`${baseUrl}/api/ping`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'same-origin');
    assert.equal(res.headers.get('x-permitted-cross-domain-policies'), 'none');
  });

  it('returns clean JSON 400 on malformed JSON and 413 on oversized payloads', async () => {
    const badJsonRes = await fetch(`${baseUrl}/api/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"broken": ',
    });
    assert.equal(badJsonRes.status, 400);
    assert.match(badJsonRes.headers.get('content-type') || '', /application\/json/);
    const badJsonBody = await badJsonRes.json();
    assert.equal(badJsonBody.error, 'Invalid JSON request body.');

    const hugeRes = await fetch(`${baseUrl}/api/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: 'x'.repeat(2048) }),
    });
    assert.equal(hugeRes.status, 413);
    const hugeBody = await hugeRes.json();
    assert.equal(hugeBody.error, 'Request payload is too large.');
  });

  it('sanitizes 500 errors without leaking internals while preserving intentional 4xx errors', async () => {
    const err500 = await fetch(`${baseUrl}/api/boom`);
    assert.equal(err500.status, 500);
    const body500 = await err500.text();
    assert.ok(!body500.includes('secret database password'));
    assert.deepEqual(JSON.parse(body500), { error: 'Internal server error.' });

    const err422 = await fetch(`${baseUrl}/api/bad-input`);
    assert.equal(err422.status, 422);
    assert.deepEqual(await err422.json(), { error: 'Invalid filter parameter.' });
  });
});
