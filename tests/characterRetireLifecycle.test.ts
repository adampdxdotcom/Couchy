import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let appConfig: typeof import('../src/server/config.ts').appConfig;
let getCharacterRetirePreview: typeof import('../src/server/services/characterService.ts').getCharacterRetirePreview;
let retireCharacter: typeof import('../src/server/services/characterService.ts').retireCharacter;
let reactivateCharacter: typeof import('../src/server/services/characterService.ts').reactivateCharacter;
let getCharacterProfileById: typeof import('../src/server/services/characterService.ts').getCharacterProfileById;
let listMissingRedownloadCandidates: typeof import('../src/server/services/modelRedownloadService.ts').listMissingRedownloadCandidates;

let outsideTempFile: string | null = null;
let createdLoraPaths: string[] = [];

before(async () => {
  ctx = await initTempDb('couchy-character-retire-test');
  ({ appConfig } = await import('../src/server/config.ts'));
  ({
    getCharacterRetirePreview,
    retireCharacter,
    reactivateCharacter,
    getCharacterProfileById,
  } = await import('../src/server/services/characterService.ts'));
  ({ listMissingRedownloadCandidates } = await import(
    '../src/server/services/modelRedownloadService.ts'
  ));
});

after(() => {
  for (const p of createdLoraPaths) {
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      // ignore cleanup errors
    }
  }
  if (outsideTempFile && fs.existsSync(outsideTempFile)) {
    try {
      fs.unlinkSync(outsideTempFile);
    } catch {
      // ignore cleanup errors
    }
  }
  ctx.cleanup();
});

describe('Character Retire & Reactivate Lifecycle', () => {
  it('previews exclusive vs shared LoRAs, safely deletes verified files, keeps photos, and reactivates with redownload queue', () => {
    const lorasDir = path.join(appConfig.comfyuiModelsDir, 'loras');
    fs.mkdirSync(lorasDir, { recursive: true });

    const exclusiveFile = path.join(lorasDir, 'aria_retire_test.safetensors');
    const sharedFile = path.join(lorasDir, 'shared_twin_retire_test.safetensors');
    const localOnlyFile = path.join(lorasDir, 'aria_manual_local_test.safetensors');
    fs.writeFileSync(exclusiveFile, Buffer.alloc(2048, 1));
    fs.writeFileSync(sharedFile, Buffer.alloc(1024, 2));
    fs.writeFileSync(localOnlyFile, Buffer.alloc(512, 3));
    createdLoraPaths.push(exclusiveFile, sharedFile, localOnlyFile);

    // Seed two characters (Aria to retire, Bella active sharing one LoRA)
    const ariaId = Number(
      ctx.db.prepare(`INSERT INTO characters (name) VALUES ('Aria')`).run().lastInsertRowid
    );
    const bellaId = Number(
      ctx.db.prepare(`INSERT INTO characters (name) VALUES ('Bella')`).run().lastInsertRowid
    );

    // Seed models
    const exclusiveModelId = Number(
      ctx.db
        .prepare(
          `INSERT INTO models (name, filename, model_type, lora_category, file_path, is_installed, is_hidden, download_url, civitai_version_id)
           VALUES ('Aria LoRA', 'aria_retire_test.safetensors', 'lora', 'character', ?, 1, 0, 'https://civitai.com/api/download/models/9001', '9001')`
        )
        .run(exclusiveFile).lastInsertRowid
    );
    const sharedModelId = Number(
      ctx.db
        .prepare(
          `INSERT INTO models (name, filename, model_type, lora_category, file_path, is_installed, is_hidden, download_url, civitai_version_id)
           VALUES ('Shared Twin', 'shared_twin_retire_test.safetensors', 'lora', 'character', ?, 1, 0, 'https://civitai.com/api/download/models/9002', '9002')`
        )
        .run(sharedFile).lastInsertRowid
    );
    const localOnlyModelId = Number(
      ctx.db
        .prepare(
          `INSERT INTO models (name, filename, model_type, lora_category, file_path, is_installed, is_hidden)
           VALUES ('Aria Manual', 'aria_manual_local_test.safetensors', 'lora', 'character', ?, 1, 0)`
        )
        .run(localOnlyFile).lastInsertRowid
    );

    // Link LoRAs
    ctx.db
      .prepare(
        `INSERT INTO character_loras (character_id, model_id, lora_name, lora_category) VALUES
         (?, ?, 'aria_retire_test.safetensors', 'character'),
         (?, ?, 'shared_twin_retire_test.safetensors', 'character'),
         (?, ?, 'aria_manual_local_test.safetensors', 'character'),
         (?, ?, 'shared_twin_retire_test.safetensors', 'character')`
      )
      .run(ariaId, exclusiveModelId, ariaId, sharedModelId, ariaId, localOnlyModelId, bellaId, sharedModelId);

    // Seed a confirmed photo for Aria (must stay untouched!)
    const imgId = Number(
      ctx.db
        .prepare(
          `INSERT INTO images (content_hash, relative_path, filename, file_size, width, height, format, file_mtime, is_missing, is_uploaded_reference)
           VALUES ('aria-img-hash', 'aria.png', 'aria.png', 1024, 512, 512, 'png', '2026-12-01T00:00:00Z', 0, 0)`
        )
        .run().lastInsertRowid
    );
    ctx.db
      .prepare(
        `INSERT INTO image_characters (image_id, image_content_hash, character_id, status)
         VALUES (?, 'aria-img-hash', ?, 'confirmed')`
      )
      .run(imgId, ariaId);

    // 1. Preview check
    const preview = getCharacterRetirePreview(ariaId);
    assert.equal(preview.confirmedImageCount, 1);
    assert.equal(preview.exclusiveLoras.length, 2);
    assert.equal(preview.sharedOrSkippedLoras.length, 1);
    assert.equal(preview.sharedOrSkippedLoras[0].filename, 'shared_twin_retire_test.safetensors');
    assert.deepEqual(preview.sharedOrSkippedLoras[0].sharedCharacterNames, ['Bella']);
    assert.equal(preview.totalDeletableBytes, 2048 + 512);
    // Because localOnlyModel has no Civitai/HF source, allExclusiveCanRedownload must be false
    assert.equal(preview.allExclusiveCanRedownload, false);

    // 2. Retire with file deletion
    const retired = retireCharacter(ariaId, { deleteLoraFiles: true });
    assert.equal(retired.character.isRetired, true);
    assert.ok(retired.character.retiredAt);
    assert.equal(retired.freedBytes, 2048 + 512);
    assert.equal(fs.existsSync(exclusiveFile), false);
    assert.equal(fs.existsSync(localOnlyFile), false);
    // Shared LoRA must NOT be deleted or hidden
    assert.equal(fs.existsSync(sharedFile), true);
    const sharedModelRow = ctx.db
      .prepare('SELECT is_hidden, is_installed FROM models WHERE id = ?')
      .get(sharedModelId) as { is_hidden: number; is_installed: number };
    assert.equal(sharedModelRow.is_hidden, 0);
    assert.equal(sharedModelRow.is_installed, 1);

    // Exclusive model must be hidden, uninstalled, yet keep its Civitai metadata
    const exclModelRow = ctx.db
      .prepare('SELECT is_hidden, is_installed, civitai_version_id, download_url FROM models WHERE id = ?')
      .get(exclusiveModelId) as any;
    assert.equal(exclModelRow.is_hidden, 1);
    assert.equal(exclModelRow.is_installed, 0);
    assert.equal(exclModelRow.civitai_version_id, '9001');
    assert.equal(exclModelRow.download_url, 'https://civitai.com/api/download/models/9001');

    // Confirmed photo must remain intact
    const reloaded = getCharacterProfileById(ariaId);
    assert.equal(reloaded?.confirmedImageCount, 1);

    // Hidden retired LoRA must NOT show up in global missing redownload candidates
    const globalMissing = listMissingRedownloadCandidates();
    assert.equal(
      globalMissing.some((c) => c.filename === 'aria_retire_test.safetensors'),
      false
    );

    // 3. Reactivate with injected redownload handler
    const requestedRedownloads: string[] = [];
    const reactivated = reactivateCharacter(ariaId, {
      redownloadMissingLoras: true,
      startRedownloadFn: (opts) => {
        if (opts?.onlyFilename) requestedRedownloads.push(opts.onlyFilename);
        return { queuedCount: 1, jobs: [{ id: 1 }] };
      },
    });
    assert.equal(reactivated.character.isRetired, false);
    assert.equal(reactivated.character.retiredAt, null);
    assert.deepEqual(requestedRedownloads, ['aria_retire_test.safetensors']);
    assert.deepEqual(reactivated.queuedRedownloadFilenames, ['aria_retire_test.safetensors']);
    assert.deepEqual(reactivated.unavailableRedownloadFilenames, ['aria_manual_local_test.safetensors']);

    const restoredExclModel = ctx.db
      .prepare('SELECT is_hidden FROM models WHERE id = ?')
      .get(exclusiveModelId) as { is_hidden: number };
    assert.equal(restoredExclModel.is_hidden, 0);
  });

  it('refuses to delete model paths located outside configured model directories', () => {
    outsideTempFile = path.join(os.tmpdir(), `couchy-outside-${Date.now()}.safetensors`);
    fs.writeFileSync(outsideTempFile, Buffer.alloc(256, 9));

    const charId = Number(
      ctx.db.prepare(`INSERT INTO characters (name) VALUES ('OutsidePathChar')`).run().lastInsertRowid
    );
    const modelId = Number(
      ctx.db
        .prepare(
          `INSERT INTO models (name, filename, model_type, lora_category, file_path, is_installed, is_hidden)
           VALUES ('Outside', 'outside_model.safetensors', 'lora', 'character', ?, 1, 0)`
        )
        .run(outsideTempFile).lastInsertRowid
    );
    ctx.db
      .prepare(
        `INSERT INTO character_loras (character_id, model_id, lora_name, lora_category)
         VALUES (?, ?, 'outside_model.safetensors', 'character')`
      )
      .run(charId, modelId);

    const res = retireCharacter(charId, { deleteLoraFiles: true });
    assert.equal(res.deletedLoraFiles.length, 0);
    assert.equal(fs.existsSync(outsideTempFile), true);
  });
});
