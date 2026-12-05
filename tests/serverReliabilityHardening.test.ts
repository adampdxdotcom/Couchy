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
  backupService = await import('../src/server/services/backupService.ts');
  ({ getNumberSetting } = await import('../src/server/services/settingsService.ts'));
  const { apiErrorHandler, securityHeadersMiddleware } = await import(
    '../src/server/middleware/httpHardening.ts'
  );

  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeadersMiddleware);
  app.use(express.json({ limit: '1kb' }));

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

  it('exports and restores v2 JSON annotations including Series Stacks, LoRA Presets, Saved Searches, and Civitai share flags', async () => {
    const { db } = await import('../src/server/db.ts');

    // Seed an image, character with Civitai share flags + tag/collection, saved search, LoRA preset, and Series Stack
    const imgInfo = db
      .prepare(
        `INSERT INTO images (filename, relative_path, content_hash, file_size, width, height, created_at, file_mtime)
         VALUES ('sample.png', 'sample.png', 'hash-series-1', 1024, 512, 512, datetime('now'), datetime('now'))`
      )
      .run();
    const imgId = Number(imgInfo.lastInsertRowid);

    const tagId = Number(db.prepare(`INSERT INTO tags (name, color) VALUES ('Neon', '#10b981')`).run().lastInsertRowid);
    const colId = Number(
      db.prepare(`INSERT INTO collections (name, description) VALUES ('Favorites Set', 'Best shots')`).run().lastInsertRowid
    );
    const charId = Number(
      db
        .prepare(
          `INSERT INTO characters (name, description, allow_civitai_share, civitai_share_manual_off)
           VALUES ('Nova', 'Sci-fi hero', 0, 1)`
        )
        .run().lastInsertRowid
    );
    db.prepare(`INSERT INTO character_tags (character_id, tag_id) VALUES (?, ?)`).run(charId, tagId);
    db.prepare(`INSERT INTO character_collections (character_id, collection_id) VALUES (?, ?)`).run(charId, colId);
    db.prepare(`INSERT INTO saved_searches (name, query_string, filter_json) VALUES ('High Rated', 'nova', '{"minRating":4}')`).run();

    const presetId = Number(
      db
        .prepare(
          `INSERT INTO lora_presets (name, nickname, user_description, pill_color)
           VALUES ('Cinematic Glow', 'glow', 'Warm rim lighting', 'amber')`
        )
        .run().lastInsertRowid
    );
    db.prepare(
      `INSERT INTO lora_preset_items (preset_id, lora_name, model_strength, clip_strength, sort_order)
       VALUES (?, 'glow_v1.safetensors', 0.8, 0.7, 0)`
    ).run(presetId);

    const seriesId = Number(
      db
        .prepare(`INSERT INTO image_series (poster_image_id, series_kind) VALUES (?, 'multishot')`)
        .run(imgId).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO image_series_items (series_id, image_id, step_order, chat_snapshot_json)
       VALUES (?, ?, 1, '{"role":"assistant"}')`
    ).run(seriesId, imgId);

    const exported = backupService.exportUserAnnotationsJson();
    assert.equal(exported.version, 2);
    assert.equal(exported.loraPresets.length, 1);
    assert.equal(exported.imageSeries.length, 1);

    // Clear annotation tables and re-insert image under a brand-new ID to verify content_hash resolution
    db.exec(`
      DELETE FROM image_series_items;
      DELETE FROM image_series;
      DELETE FROM lora_preset_items;
      DELETE FROM lora_presets;
      DELETE FROM saved_searches;
      DELETE FROM character_tags;
      DELETE FROM character_collections;
      DELETE FROM characters;
      DELETE FROM tags;
      DELETE FROM collections;
      DELETE FROM images;
    `);
    const newImgId = Number(
      db
        .prepare(
          `INSERT INTO images (id, filename, relative_path, content_hash, file_size, width, height, created_at, file_mtime)
           VALUES (999, 'sample.png', 'sample.png', 'hash-series-1', 1024, 512, 512, datetime('now'), datetime('now'))`
        )
        .run().lastInsertRowid
    );
    assert.equal(newImgId, 999);

    const { restoredCounts } = backupService.restoreUserAnnotationsJson(exported);
    assert.equal(restoredCounts.savedSearches, 1);
    assert.equal(restoredCounts.loraPresets, 1);
    assert.equal(restoredCounts.imageSeries, 1);

    const restoredChar = db
      .prepare('SELECT allow_civitai_share, civitai_share_manual_off FROM characters WHERE name = ?')
      .get('Nova') as { allow_civitai_share: number; civitai_share_manual_off: number };
    assert.equal(restoredChar.allow_civitai_share, 0);
    assert.equal(restoredChar.civitai_share_manual_off, 1);

    const restoredSeries = db
      .prepare('SELECT poster_image_id, series_kind FROM image_series WHERE id = ?')
      .get(seriesId) as { poster_image_id: number; series_kind: string };
    assert.equal(restoredSeries.poster_image_id, 999);
    assert.equal(restoredSeries.series_kind, 'multishot');

    const restoredItem = db
      .prepare('SELECT image_id, step_order FROM image_series_items WHERE series_id = ?')
      .get(seriesId) as { image_id: number; step_order: number };
    assert.equal(restoredItem.image_id, 999);
    assert.equal(restoredItem.step_order, 1);

    const restoredPresetItems = db
      .prepare('SELECT lora_name, model_strength FROM lora_preset_items WHERE preset_id = ?')
      .all(presetId) as { lora_name: string; model_strength: number }[];
    assert.equal(restoredPresetItems.length, 1);
    assert.equal(restoredPresetItems[0].lora_name, 'glow_v1.safetensors');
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
