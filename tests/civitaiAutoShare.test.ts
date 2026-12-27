import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'http';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let server: http.Server;
let baseUrl = '';
let db: typeof import('../src/server/db.ts').db;
let applyCivitaiEnrichmentToModel: typeof import('../src/server/services/civitai/models/civitaiModelEnrichmentService.ts').applyCivitaiEnrichmentToModel;
let recordCivitaiModelStatusChange: typeof import('../src/server/services/civitai/sharing/civitaiAutoShareService.ts').recordCivitaiModelStatusChange;
let resolveCivitaiModelLiveStatus: typeof import('../src/server/services/civitai/sharing/civitaiAutoShareService.ts').resolveCivitaiModelLiveStatus;

before(async () => {
  ctx = await initTempDb('couchy-auto-share-test');
  ({ db } = await import('../src/server/db.ts'));
  ({ applyCivitaiEnrichmentToModel } = await import(
    '../src/server/services/civitai/models/civitaiModelEnrichmentService.ts'
  ));
  ({ recordCivitaiModelStatusChange, resolveCivitaiModelLiveStatus } = await import(
    '../src/server/services/civitai/sharing/civitaiAutoShareService.ts'
  ));
  const { charactersRouter } = await import('../src/server/routes/charactersRoutes.ts');

  const app = express();
  app.use(express.json());
  app.use('/api/characters', charactersRouter);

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
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  ctx?.cleanup();
});

describe('Civitai auto-share eligibility rules', () => {
  it('resolves Published, Scheduled (including future publishedAt), and Draft statuses accurately', () => {
    assert.equal(resolveCivitaiModelLiveStatus({ id: 1, status: 'Published' }, { id: 10 }), 'Published');
    assert.equal(resolveCivitaiModelLiveStatus({ id: 1, status: 'Draft' }, { id: 10 }), 'Draft');
    assert.equal(resolveCivitaiModelLiveStatus({ id: 1, status: 'Scheduled' }, { id: 10 }), 'Scheduled');
    const futureIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    assert.equal(
      resolveCivitaiModelLiveStatus({ id: 1, status: 'Published' }, { id: 10, publishedAt: futureIso }),
      'Scheduled'
    );
  });

  it('auto-enables sharing when linking a live Civitai LoRA (including other creators), but not for Draft/Scheduled LoRAs', async () => {
    // Seed a third-party live Civitai LoRA and a local Draft upload LoRA
    db.prepare(
      `INSERT INTO models (name, filename, model_type, lora_category, civitai_id, civitai_version_id, civitai_url, civitai_model_status, civitai_creator_username, is_own_civitai_upload)
       VALUES ('Creator Live LoRA', 'creator_live.safetensors', 'lora', 'character', '1001', '2001', 'https://civitai.com/models/1001?modelVersionId=2001', 'Published', 'someone_else', 0)`
    ).run();

    db.prepare(
      `INSERT INTO models (name, filename, model_type, lora_category, civitai_id, civitai_version_id, civitai_url, civitai_model_status, is_own_civitai_upload)
       VALUES ('Own Scheduled LoRA', 'own_scheduled.safetensors', 'lora', 'character', '1002', '2002', 'https://civitai.com/models/1002?modelVersionId=2002', 'Scheduled', 1)`
    ).run();

    // Create Character A and link the already-live third-party LoRA -> auto-enabled immediately
    const charARes = await fetch(`${baseUrl}/api/characters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Alice Live' }),
    });
    const charA = (await charARes.json()).character;
    assert.equal(charA.allowCivitaiShare, false);

    const linkARes = await fetch(`${baseUrl}/api/characters/${charA.id}/loras`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loraName: 'creator_live.safetensors' }),
    });
    const updatedA = (await linkARes.json()).character;
    assert.equal(updatedA.allowCivitaiShare, true);

    // Create Character B and link the Scheduled LoRA -> stays OFF until it goes Published
    const charBRes = await fetch(`${baseUrl}/api/characters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Bob Scheduled' }),
    });
    const charB = (await charBRes.json()).character;

    const linkBRes = await fetch(`${baseUrl}/api/characters/${charB.id}/loras`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loraName: 'own_scheduled.safetensors' }),
    });
    const updatedB = (await linkBRes.json()).character;
    assert.equal(updatedB.allowCivitaiShare, false);

    // Scheduled model goes live -> Character B automatically flips ON
    const autoEnabled = recordCivitaiModelStatusChange({
      civitaiModelId: '1002',
      civitaiVersionId: '2002',
      nextStatus: 'Published',
      onlyOnTransitionFromNonPublished: true,
      reason: 'test-went-live',
    });
    assert.deepEqual(autoEnabled, [charB.id]);

    const afterLiveB = (await (await fetch(`${baseUrl}/api/characters/${charB.id}`)).json()).character;
    assert.equal(afterLiveB.allowCivitaiShare, true);
  });

  it('respects manual Off toggle and never runs a one-time pass on legacy already-linked characters', async () => {
    // 1. Character with manual Off toggle
    db.prepare(
      `INSERT INTO models (name, filename, model_type, lora_category, civitai_id, civitai_version_id, civitai_url, civitai_model_status)
       VALUES ('Draft To Live', 'draft_optout.safetensors', 'lora', 'character', '3001', '4001', 'https://civitai.com/models/3001?modelVersionId=4001', 'Draft')`
    ).run();

    const charRes = await fetch(`${baseUrl}/api/characters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Opt Out Character' }),
    });
    const char = (await charRes.json()).character;

    await fetch(`${baseUrl}/api/characters/${char.id}/loras`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loraName: 'draft_optout.safetensors' }),
    });

    // User manually toggles Share on CivitAI OFF
    const patchOff = await fetch(`${baseUrl}/api/characters/${char.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowCivitaiShare: false }),
    });
    assert.equal(patchOff.status, 200);

    // Even when the model goes Published OR another live LoRA is linked, it stays OFF
    const enabledOnPublish = recordCivitaiModelStatusChange({
      civitaiModelId: '3001',
      civitaiVersionId: '4001',
      nextStatus: 'Published',
      reason: 'test-optout-publish',
    });
    assert.deepEqual(enabledOnPublish, []);

    const linkLive = await fetch(`${baseUrl}/api/characters/${char.id}/loras`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loraName: 'creator_live.safetensors' }),
    });
    assert.equal((await linkLive.json()).character.allowCivitaiShare, false);

    // 2. Legacy already-linked character/model (civitai_model_status NULL before upgrade)
    const legacyModelInfo = db
      .prepare(
        `INSERT INTO models (name, filename, model_type, lora_category, civitai_id, civitai_version_id, civitai_url, civitai_model_status)
         VALUES ('Legacy Linked LoRA', 'legacy_linked.safetensors', 'lora', 'character', '5001', '6001', 'https://civitai.com/models/5001', NULL)`
      )
      .run();
    const legacyModelId = Number(legacyModelInfo.lastInsertRowid);

    const legacyCharInfo = db
      .prepare(`INSERT INTO characters (name, allow_civitai_share) VALUES ('Legacy Char', 0)`)
      .run();
    const legacyCharId = Number(legacyCharInfo.lastInsertRowid);
    db.prepare(
      `INSERT INTO character_loras (character_id, model_id, lora_name, lora_category)
       VALUES (?, ?, 'legacy_linked.safetensors', 'character')`
    ).run(legacyCharId, legacyModelId);

    // Re-enriching an already-linked legacy model must NOT perform a one-time pass on Legacy Char
    applyCivitaiEnrichmentToModel(
      legacyModelId,
      {
        civitaiId: '5001',
        civitaiVersionId: '6001',
        civitaiUrl: 'https://civitai.com/models/5001?modelVersionId=6001',
        baseModel: 'Krea 2',
        trainedWords: [],
        recommendedWeight: null,
        civitaiDescription: null,
        previewImages: [],
      },
      [],
      { civitaiModelStatus: 'Published' }
    );

    const legacyAfter = db
      .prepare('SELECT allow_civitai_share FROM characters WHERE id = ?')
      .get(legacyCharId) as { allow_civitai_share: number };
    assert.equal(legacyAfter.allow_civitai_share, 0);
  });
});
