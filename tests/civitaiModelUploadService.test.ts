import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let testOutputDir: string;
let modelsRootDir: string;
let outsideDir: string;
let validLoraPath: string;
let outsideLoraPath: string;
let sampleImageId: number;
let validLocalModelId: number;
let outsideLocalModelId: number;

let assertSafePresignedUploadUrl: typeof import('../src/server/services/civitai/core/civitaiTrpcClient.ts').assertSafePresignedUploadUrl;
let resolveConfinedLocalModelPath: typeof import('../src/server/services/civitai/upload/civitaiModelDraftsService.ts').resolveConfinedLocalModelPath;
let getCivitaiModelUploadContext: typeof import('../src/server/services/civitai/upload/civitaiModelDraftsService.ts').getCivitaiModelUploadContext;
let listCivitaiDraftAndScheduledModels: typeof import('../src/server/services/civitai/upload/civitaiModelDraftsService.ts').listCivitaiDraftAndScheduledModels;
let publishOrRescheduleCivitaiModel: typeof import('../src/server/services/civitai/upload/civitaiModelDraftsService.ts').publishOrRescheduleCivitaiModel;
let startCivitaiModelUploadJob: typeof import('../src/server/services/civitai/upload/civitaiModelUploadService.ts').startCivitaiModelUploadJob;
let retryCivitaiModelUploadJob: typeof import('../src/server/services/civitai/upload/civitaiModelUploadService.ts').retryCivitaiModelUploadJob;
let waitForCivitaiModelUploadJob: typeof import('../src/server/services/civitai/upload/civitaiModelUploadService.ts').waitForCivitaiModelUploadJob;
let clearCivitaiModelUploadJobs: typeof import('../src/server/services/civitai/upload/civitaiModelUploadService.ts').clearCivitaiModelUploadJobs;

// Minimal valid 1x1 PNG buffer for sample image uploads
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b0AAAAASUVORK5CYII=',
  'base64'
);

function jsonRes(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(headers || {}) },
  });
}

before(async () => {
  testOutputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'couchy-upload-output-'));
  process.env.COMFYUI_OUTPUT_DIR = testOutputDir;
  ctx = await initTempDb('couchy-civitai-model-upload-test');
  ({ assertSafePresignedUploadUrl } = await import(
    '../src/server/services/civitai/core/civitaiTrpcClient.ts'
  ));
  ({
    resolveConfinedLocalModelPath,
    getCivitaiModelUploadContext,
    listCivitaiDraftAndScheduledModels,
    publishOrRescheduleCivitaiModel,
  } = await import('../src/server/services/civitai/upload/civitaiModelDraftsService.ts'));
  ({
    startCivitaiModelUploadJob,
    retryCivitaiModelUploadJob,
    waitForCivitaiModelUploadJob,
    clearCivitaiModelUploadJobs,
  } = await import('../src/server/services/civitai/upload/civitaiModelUploadService.ts'));

  modelsRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'couchy-models-root-'));
  outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'couchy-outside-root-'));

  const lorasDir = path.join(modelsRootDir, 'loras');
  fs.mkdirSync(lorasDir, { recursive: true });
  validLoraPath = path.join(lorasDir, 'aria_krea2.safetensors');
  fs.writeFileSync(validLoraPath, Buffer.alloc(4096, 0x42));

  outsideLoraPath = path.join(outsideDir, 'escaped.safetensors');
  fs.writeFileSync(outsideLoraPath, Buffer.alloc(2048, 0x24));

  // Create sample gallery image inside COMFYUI_OUTPUT_DIR
  const sampleRel = 'aria_sample_01.png';
  fs.writeFileSync(path.join(testOutputDir, sampleRel), TINY_PNG);
  sampleImageId = Number(
    ctx.db
      .prepare(
        `INSERT INTO images
          (content_hash, relative_path, filename, file_size, width, height, format, file_mtime, is_missing, is_uploaded_reference)
         VALUES ('sample-hash-1', ?, ?, ?, 1024, 1536, 'png', '2026-12-01T00:00:00Z', 0, 0)`
      )
      .run(sampleRel, sampleRel, TINY_PNG.length).lastInsertRowid
  );

  // Seed character + linked local LoRA
  const charId = Number(
    ctx.db
      .prepare(
        `INSERT INTO characters (name, description, portrait_image_id, allow_civitai_share)
         VALUES ('Aria', 'Editorial sci-fi portrait character', ?, 1)`
      )
      .run(sampleImageId).lastInsertRowid
  );

  validLocalModelId = Number(
    ctx.db
      .prepare(
        `INSERT INTO models (name, filename, model_type, lora_category, file_path, file_size, base_model, trigger_word, is_installed)
         VALUES ('Aria Krea 2', 'aria_krea2.safetensors', 'lora', 'character', ?, 4096, 'Krea 2', 'aria_krea', 1)`
      )
      .run(validLoraPath).lastInsertRowid
  );

  outsideLocalModelId = Number(
    ctx.db
      .prepare(
        `INSERT INTO models (name, filename, model_type, lora_category, file_path, file_size, is_installed)
         VALUES ('Escaped File', 'escaped.safetensors', 'lora', 'character', ?, 2048, 1)`
      )
      .run(outsideLoraPath).lastInsertRowid
  );

  ctx.db
    .prepare(
      `INSERT INTO character_loras (character_id, model_id, lora_name, lora_category, trigger_word)
       VALUES (?, ?, 'aria_krea2.safetensors', 'character', 'aria_portrait')`
    )
    .run(charId, validLocalModelId);
});

after(() => {
  clearCivitaiModelUploadJobs();
  fs.rmSync(testOutputDir, { recursive: true, force: true });
  fs.rmSync(modelsRootDir, { recursive: true, force: true });
  fs.rmSync(outsideDir, { recursive: true, force: true });
  ctx.cleanup();
});

describe('Civitai model upload security & context helpers', () => {
  it('enforces local model path confinement and rejects unsafe presigned URLs', () => {
    const allowed = resolveConfinedLocalModelPath(validLoraPath, null, [modelsRootDir]);
    assert.ok(allowed);
    assert.equal(allowed.fileSize, 4096);

    const escaped = resolveConfinedLocalModelPath(outsideLoraPath, null, [modelsRootDir]);
    assert.equal(escaped, null);

    assert.throws(() => assertSafePresignedUploadUrl('http://s3.amazonaws.com/bucket/key'));
    assert.throws(() => assertSafePresignedUploadUrl('https://127.0.0.1/bucket/key'));
    assert.throws(() => assertSafePresignedUploadUrl('https://169.254.169.254/latest/meta-data'));
    assert.equal(
      assertSafePresignedUploadUrl('https://s3.us-west-004.backblazeb2.com/civitai-uploads/part1'),
      'https://s3.us-west-004.backblazeb2.com/civitai-uploads/part1'
    );
  });

  it('builds upload context with linked character portrait & triggers, and lists Drafts & Scheduled models', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/trpc/model.getMyDraftModels')) {
        return jsonRes({
          result: {
            data: {
              json: {
                items: [
                  {
                    id: 5001,
                    name: 'Aria Scheduled LoRA',
                    type: 'LORA',
                    status: 'Scheduled',
                    nsfw: false,
                    publishedAt: '2027-01-15T18:00:00.000Z',
                    modelVersions: [
                      {
                        id: 6001,
                        name: 'v1.0',
                        baseModel: 'Krea 2',
                        status: 'Scheduled',
                        publishedAt: '2027-01-15T18:00:00.000Z',
                        _count: { files: 1 },
                      },
                    ],
                  },
                ],
              },
            },
          },
        });
      }
      return jsonRes({}, 404);
    };

    // Insert a third-party Civitai LoRA (must be excluded) and an own Civitai LoRA (must be retained)
    const thirdPartyId = Number(
      ctx.db
        .prepare(
          `INSERT INTO models (name, filename, model_type, civitai_id, civitai_url, civitai_creator_username, is_own_civitai_upload)
           VALUES ('Third Party LoRA', 'third_party.safetensors', 'lora', '999001', 'https://civitai.com/models/999001', 'someone_else', 0)`
        )
        .run().lastInsertRowid
    );
    const ownUploadedId = Number(
      ctx.db
        .prepare(
          `INSERT INTO models (name, filename, model_type, civitai_id, civitai_url, is_own_civitai_upload)
           VALUES ('My Existing LoRA', 'my_existing.safetensors', 'lora', '888001', 'https://civitai.com/models/888001', 1)`
        )
        .run().lastInsertRowid
    );

    const uploadCtx = await getCivitaiModelUploadContext({
      apiKey: 'test-key',
      fetchFn: mockFetch,
      allowedModelRoots: [modelsRootDir],
      listExistingModelsFn: async () => [],
    });

    assert.ok(uploadCtx.modelTypes.includes('Checkpoint'));
    assert.ok(uploadCtx.modelTypes.includes('LORA'));
    assert.ok(uploadCtx.modelCategories.some((c) => c.name === 'character'));
    assert.ok(uploadCtx.baseModels.includes('Wan Video 2.2 T2V-A14B'));
    assert.deepEqual(uploadCtx.baseModelTypes, ['Standard', 'Inpainting', 'Refiner', 'Pix2Pix']);

    const aria = uploadCtx.localLoras.find((l) => l.modelId === validLocalModelId);
    assert.ok(aria);
    assert.equal(aria.hasLocalFile, true);
    assert.deepEqual(aria.triggerWords, ['aria_krea', 'aria_portrait']);
    assert.equal(aria.linkedCharacter?.name, 'Aria');
    assert.equal(aria.linkedCharacter?.portraitImageId, sampleImageId);

    const escaped = uploadCtx.localLoras.find((l) => l.modelId === outsideLocalModelId);
    assert.ok(escaped);
    assert.equal(escaped.hasLocalFile, false);

    assert.equal(
      uploadCtx.localLoras.some((l) => l.modelId === thirdPartyId),
      false,
      'Third-party Civitai LoRAs must be excluded'
    );
    assert.equal(
      uploadCtx.localLoras.some((l) => l.modelId === ownUploadedId),
      true,
      'Own Civitai-uploaded LoRAs should remain available for version context'
    );

    const drafts = await listCivitaiDraftAndScheduledModels({
      apiKey: 'test-key',
      fetchFn: mockFetch,
    });
    assert.equal(drafts.items.length, 1);
    assert.equal(drafts.items[0].status, 'Scheduled');
    assert.equal(drafts.items[0].versions[0].baseModel, 'Krea 2');
    assert.equal(drafts.items[0].wizardUrl, 'https://civitai.com/models/5001/wizard');
  });
});

describe('Civitai 5-step model & version upload job pipeline', () => {
  it('runs a full 5-step New Model upload with Scheduled release, image scan polling, and local DB linking', async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = [];
    let scanPollCount = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const parsedBody =
        typeof init?.body === 'string'
          ? (() => {
              try {
                return JSON.parse(init.body);
              } catch {
                return init.body;
              }
            })()
          : undefined;
      calls.push({ url, method, body: parsedBody });

      if (url.endsWith('/api/trpc/model.upsert')) {
        return jsonRes({ result: { data: { json: { id: 9100 } } } });
      }
      if (url.endsWith('/api/trpc/modelVersion.upsert')) {
        return jsonRes({ result: { data: { json: { id: 9200 } } } });
      }
      if (url === 'https://civitai.com/api/upload') {
        return jsonRes({
          bucket: 'civitai-b2',
          key: 'model/1/aria_krea2.safetensors',
          uploadId: 'up-123',
          backend: 'b2',
          chunkSize: 2048,
          urls: [
            {
              partNumber: 1,
              url: 'https://s3.us-west-004.backblazeb2.com/civitai-b2/model/1/aria_krea2.safetensors?partNumber=1&X-Amz-Signature=sig1',
            },
            {
              partNumber: 2,
              url: 'https://s3.us-west-004.backblazeb2.com/civitai-b2/model/1/aria_krea2.safetensors?partNumber=2&X-Amz-Signature=sig2',
            },
          ],
        });
      }
      if (url.startsWith('https://s3.us-west-004.backblazeb2.com/')) {
        const partNum = url.includes('partNumber=1') ? '1' : '2';
        return new Response('', { status: 200, headers: { ETag: `"etag-${partNum}"` } });
      }
      if (url === 'https://civitai.com/api/upload/complete') {
        // Simulate Backblaze B2 returning a protocol-less Location string
        return jsonRes('civitai-b2/model/1/aria_krea2.safetensors');
      }
      if (url.endsWith('/api/trpc/modelFile.create')) {
        return jsonRes({ result: { data: { json: { id: 9300 } } } });
      }
      if (url.includes('mcp.civitai.com') || url.includes('/api/mcp')) {
        const rpcId = parsedBody?.id ?? 1;
        if (parsedBody?.method === 'initialize') {
          return jsonRes({ jsonrpc: '2.0', id: rpcId, result: { protocolVersion: '2025-03-26' } });
        }
        if (parsedBody?.method === 'tools/call') {
          const tool = parsedBody?.params?.name;
          if (tool === 'whoami') {
            return jsonRes({
              jsonrpc: '2.0',
              id: rpcId,
              result: {
                structuredContent: { userId: 7793894, username: 'maxBedroom', isOnboarded: true, muted: false },
              },
            });
          }
          if (tool === 'upload_image') {
            return jsonRes({
              jsonrpc: '2.0',
              id: rpcId,
              result: { structuredContent: { uuid: 'img-uuid-1', width: 1024, height: 1536 } },
            });
          }
          if (tool === 'create_post') {
            return jsonRes({
              jsonrpc: '2.0',
              id: rpcId,
              result: { structuredContent: { id: 9400, processingImageIds: [881] } },
            });
          }
        }
        return jsonRes({ jsonrpc: '2.0', id: rpcId, result: {} });
      }
      if (url.includes('/api/trpc/post.getEdit')) {
        scanPollCount += 1;
        return jsonRes({
          result: {
            data: {
              json: {
                id: 9400,
                images: [{ id: 881, ingestion: scanPollCount >= 2 ? 'Scanned' : 'Pending' }],
              },
            },
          },
        });
      }
      if (url.endsWith('/api/trpc/model.publish')) {
        return jsonRes({ result: { data: { json: { id: 9100, status: 'Scheduled' } } } });
      }
      return jsonRes({ error: `Unexpected URL ${url}` }, 404);
    };

    const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const initialJob = startCivitaiModelUploadJob(
      {
        mode: 'new_model',
        localModelId: validLocalModelId,
        modelName: 'Aria — Krea 2 Character',
        modelType: 'LORA',
        primaryCategory: 'character',
        availability: 'Public',
        modelDescription: 'High fidelity character LoRA.',
        tags: ['character', 'krea2'],
        versionName: 'v1.0',
        baseModel: 'Krea 2',
        baseModelType: 'Standard',
        trainedWords: ['aria_krea'],
        epochs: 12,
        steps: 2400,
        clipSkip: 2,
        strengthSettings: { strength: 0.9, minStrength: 0.5, maxStrength: 1.2 },
        usageControl: 'Download',
        requireAuth: false,
        earlyAccess: {
          enabled: true,
          timeframeDays: 5,
          downloadPrice: 300,
          generationMode: 'free',
          acceptsBlueBuzz: true,
          rightsAffirmed: true,
        },
        sampleImageIds: [sampleImageId],
        publishMode: 'schedule',
        scheduledAt: futureIso,
      },
      {
        apiKey: 'test-key',
        fetchFn: mockFetch,
        allowedModelRoots: [modelsRootDir],
        scanPollIntervalMs: 0,
        scanMaxAttempts: 5,
      }
    );

    const finalJob = await waitForCivitaiModelUploadJob(initialJob.id);
    assert.ok(finalJob);
    assert.equal(finalJob.status, 'completed', finalJob.error || undefined);
    assert.equal(finalJob.completedSteps, 5);
    assert.equal(finalJob.scanStatus, 'scanned');
    assert.equal(finalJob.result?.finalStatus, 'Scheduled');
    assert.equal(finalJob.result?.civitaiModelId, 9100);
    assert.equal(finalJob.result?.civitaiVersionId, 9200);
    assert.equal(finalJob.result?.civitaiPostId, 9400);

    // Verify model.upsert received category tag (deduplicated against tags) and availability
    const modelCall = calls.find((c) => c.url.endsWith('/api/trpc/model.upsert'));
    assert.ok(modelCall);
    assert.equal(modelCall.body.json.availability, 'Public');
    assert.deepEqual(modelCall.body.json.tagsOnModels, [
      { name: 'character', isCategory: true },
      { name: 'krea2' },
    ]);

    // Verify modelVersion.upsert received epochs, baseModelType, strength settings, usage controls & early access
    const versionCall = calls.find((c) => c.url.endsWith('/api/trpc/modelVersion.upsert'));
    assert.ok(versionCall);
    assert.equal(versionCall.body.json.epochs, 12);
    assert.equal(versionCall.body.json.steps, 2400);
    assert.equal(versionCall.body.json.clipSkip, 2);
    assert.equal(versionCall.body.json.baseModelType, 'Standard');
    assert.deepEqual(versionCall.body.json.settings, {
      strength: 0.9,
      minStrength: 0.5,
      maxStrength: 1.2,
    });
    assert.equal(versionCall.body.json.usageControl, 'Download');
    assert.equal(versionCall.body.json.requireAuth, false);
    assert.deepEqual(versionCall.body.json.paidAccess, {
      timeframeDays: 5,
      terms: {
        download: { price: 300 },
        generation: { free: true },
        acceptsBlueBuzz: true,
      },
    });
    assert.equal(versionCall.body.json.rightsAffirmed, true);

    // Verify modelFile.create received a valid HTTPS URL (falling back from B2's protocol-less Location)
    const fileCreateCall = calls.find((c) => c.url.endsWith('/api/trpc/modelFile.create'));
    assert.ok(fileCreateCall);
    assert.equal(
      fileCreateCall.body.json.url,
      'https://s3.us-west-004.backblazeb2.com/civitai-b2/model/1/aria_krea2.safetensors'
    );

    // Verify SuperJSON Date metadata was sent on model.publish for scheduled release
    const publishCall = calls.find((c) => c.url.endsWith('/api/trpc/model.publish'));
    assert.ok(publishCall);
    assert.deepEqual(publishCall.body.meta, { values: { publishedAt: ['Date'] } });
    assert.equal(publishCall.body.json.publishedAt, futureIso);

    // Verify local SQLite model row was linked automatically
    const updatedModel = ctx.db
      .prepare(`SELECT civitai_id, civitai_version_id, is_own_civitai_upload FROM models WHERE id = ?`)
      .get(validLocalModelId) as { civitai_id: string; civitai_version_id: string; is_own_civitai_upload: number };
    assert.equal(updatedModel.civitai_id, '9100');
    assert.equal(updatedModel.civitai_version_id, '9200');
    assert.equal(updatedModel.is_own_civitai_upload, 1);
  });

  it('supports New Version mode and resumable retry without duplicating remote model/version', async () => {
    let versionUpsertCalls = 0;
    let failFileUploadOnce = true;
    let versionPublishCalled = false;

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/trpc/model.upsert')) {
        throw new Error('model.upsert must not be called in new_version mode');
      }
      if (url.endsWith('/api/trpc/modelVersion.upsert')) {
        versionUpsertCalls += 1;
        return jsonRes({ result: { data: { json: { id: 7777 } } } });
      }
      if (url === 'https://civitai.com/api/upload') {
        if (failFileUploadOnce) {
          failFileUploadOnce = false;
          return jsonRes({ error: 'Temporary storage timeout' }, 503);
        }
        return jsonRes({
          bucket: 'civitai-b2',
          key: 'model/1/v2.safetensors',
          uploadId: 'up-v2',
          backend: 'b2',
          chunkSize: 8192,
          urls: [{ partNumber: 1, url: 'https://s3.us-west-004.backblazeb2.com/civitai-b2/v2-p1' }],
        });
      }
      if (url.startsWith('https://s3.us-west-004.backblazeb2.com/')) {
        return new Response('', { status: 200, headers: { ETag: '"etag-v2"' } });
      }
      if (url === 'https://civitai.com/api/upload/complete') {
        return jsonRes('https://s3.us-west-004.backblazeb2.com/civitai-b2/model/1/v2.safetensors');
      }
      if (url.endsWith('/api/trpc/modelFile.create')) {
        return jsonRes({ result: { data: { json: { id: 7778 } } } });
      }
      if (url.endsWith('/api/trpc/modelVersion.publish')) {
        versionPublishCalled = true;
        return jsonRes({ result: { data: { json: { id: 7777, status: 'Published' } } } });
      }
      return jsonRes({}, 404);
    };

    const job = startCivitaiModelUploadJob(
      {
        mode: 'new_version',
        localModelId: validLocalModelId,
        existingCivitaiModelId: 9100,
        versionName: 'v2.0',
        baseModel: 'Krea 2',
        trainedWords: ['aria_krea'],
        sampleImageIds: [],
        publishMode: 'publish',
      },
      {
        apiKey: 'test-key',
        fetchFn: mockFetch,
        allowedModelRoots: [modelsRootDir],
      }
    );

    const failed = await waitForCivitaiModelUploadJob(job.id);
    assert.ok(failed);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.canRetry, true);
    assert.equal(failed.createdVersionId, 7777);
    assert.equal(versionUpsertCalls, 1);

    // Retry must reuse version #7777 instead of calling modelVersion.upsert again
    retryCivitaiModelUploadJob(job.id);
    const recovered = await waitForCivitaiModelUploadJob(job.id);
    assert.ok(recovered);
    assert.equal(recovered.status, 'completed', recovered.error || undefined);
    assert.equal(versionUpsertCalls, 1);
    assert.equal(versionPublishCalled, true);
    assert.equal(recovered.result?.finalStatus, 'Published');
  });

  it('halts before publish when Civitai blocks a sample image during scanning', async () => {
    let publishCalled = false;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const parsedBody =
        typeof init?.body === 'string'
          ? (() => {
              try {
                return JSON.parse(init.body);
              } catch {
                return undefined;
              }
            })()
          : undefined;

      if (url.endsWith('/api/trpc/model.upsert')) return jsonRes({ result: { data: { json: { id: 8100 } } } });
      if (url.endsWith('/api/trpc/modelVersion.upsert')) return jsonRes({ result: { data: { json: { id: 8200 } } } });
      if (url === 'https://civitai.com/api/upload') {
        return jsonRes({
          bucket: 'civitai-b2',
          key: 'model/1/blocked.safetensors',
          uploadId: 'up-blk',
          chunkSize: 8192,
          urls: [{ partNumber: 1, url: 'https://s3.us-west-004.backblazeb2.com/civitai-b2/blk-1' }],
        });
      }
      if (url.startsWith('https://s3.us-west-004.backblazeb2.com/')) {
        return new Response('', { status: 200, headers: { ETag: '"etag-blk"' } });
      }
      if (url === 'https://civitai.com/api/upload/complete') {
        return jsonRes('https://s3.us-west-004.backblazeb2.com/civitai-b2/model/1/blocked.safetensors');
      }
      if (url.endsWith('/api/trpc/modelFile.create')) return jsonRes({ result: { data: { json: { id: 8300 } } } });
      if (url.includes('mcp.civitai.com') || url.includes('/api/mcp')) {
        const rpcId = parsedBody?.id ?? 1;
        if (parsedBody?.method === 'initialize') return jsonRes({ jsonrpc: '2.0', id: rpcId, result: {} });
        const tool = parsedBody?.params?.name;
        if (tool === 'whoami') {
          return jsonRes({ jsonrpc: '2.0', id: rpcId, result: { structuredContent: { userId: 1, username: 'u', isOnboarded: true } } });
        }
        if (tool === 'upload_image') {
          return jsonRes({ jsonrpc: '2.0', id: rpcId, result: { structuredContent: { uuid: 'blk-uuid', width: 1024, height: 1536 } } });
        }
        if (tool === 'create_post') {
          return jsonRes({ jsonrpc: '2.0', id: rpcId, result: { structuredContent: { id: 8400, processingImageIds: [999] } } });
        }
        return jsonRes({ jsonrpc: '2.0', id: rpcId, result: {} });
      }
      if (url.includes('/api/trpc/post.getEdit')) {
        return jsonRes({
          result: {
            data: {
              json: { id: 8400, images: [{ id: 999, ingestion: 'Blocked', blockedFor: 'moderation' }] },
            },
          },
        });
      }
      if (url.endsWith('/api/trpc/model.publish')) {
        publishCalled = true;
        return jsonRes({ result: { data: { json: { id: 8100 } } } });
      }
      return jsonRes({}, 404);
    };

    const job = startCivitaiModelUploadJob(
      {
        mode: 'new_model',
        localModelId: validLocalModelId,
        modelName: 'Blocked Scan Test',
        versionName: 'v1.0',
        baseModel: 'Krea 2',
        sampleImageIds: [sampleImageId],
        publishMode: 'publish',
      },
      {
        apiKey: 'test-key',
        fetchFn: mockFetch,
        allowedModelRoots: [modelsRootDir],
        scanPollIntervalMs: 0,
        scanMaxAttempts: 3,
      }
    );

    const finished = await waitForCivitaiModelUploadJob(job.id);
    assert.ok(finished);
    assert.equal(finished.status, 'failed');
    assert.equal(finished.scanStatus, 'blocked');
    assert.equal(publishCalled, false);
    assert.equal(finished.createdModelId, 8100);
    assert.equal(finished.createdPostId, 8400);
  });

  it('validates MiniMax H3 attestation, past schedule dates, and out-of-root files', async () => {
    assert.throws(
      () =>
        startCivitaiModelUploadJob(
          {
            mode: 'new_model',
            localModelId: validLocalModelId,
            modelName: 'Attest Test',
            versionName: 'v1.0',
            baseModel: 'MiniMax H3',
            publishMode: 'draft',
          },
          { apiKey: 'test-key', allowedModelRoots: [modelsRootDir] }
        ),
      /training and sharing rights/i
    );

    assert.throws(
      () =>
        startCivitaiModelUploadJob(
          {
            mode: 'new_model',
            localModelId: validLocalModelId,
            modelName: 'Past Schedule Test',
            versionName: 'v1.0',
            baseModel: 'Krea 2',
            publishMode: 'schedule',
            scheduledAt: '2020-01-01T00:00:00.000Z',
          },
          { apiKey: 'test-key', allowedModelRoots: [modelsRootDir] }
        ),
      /future/i
    );

    assert.throws(
      () =>
        startCivitaiModelUploadJob(
          {
            mode: 'new_model',
            localModelId: outsideLocalModelId,
            modelName: 'Outside File Test',
            versionName: 'v1.0',
            baseModel: 'Krea 2',
            publishMode: 'draft',
          },
          { apiKey: 'test-key', allowedModelRoots: [modelsRootDir] }
        ),
      /configured model folders/i
    );

    assert.throws(
      () =>
        startCivitaiModelUploadJob(
          {
            mode: 'new_model',
            localModelId: validLocalModelId,
            modelName: 'Invalid Strength Range',
            versionName: 'v1.0',
            baseModel: 'Krea 2',
            strengthSettings: { minStrength: 1.5, maxStrength: 0.5 },
            publishMode: 'draft',
          },
          { apiKey: 'test-key', allowedModelRoots: [modelsRootDir] }
        ),
      /Min recommended strength/i
    );

    await assert.rejects(
      () =>
        publishOrRescheduleCivitaiModel(
          {
            targetType: 'model',
            modelId: 5001,
            action: 'schedule',
            scheduledAt: '2020-01-01T00:00:00.000Z',
          },
          { apiKey: 'test-key' }
        ),
      /future/i
    );
  });
});
