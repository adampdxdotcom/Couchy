import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let testOutputDir: string;
let sampleImageId: number;

let sanitizePostHtml: typeof import('../src/server/services/civitai/upload/civitaiModelEditService.ts').sanitizePostHtml;
let getCivitaiModelEditDetails: typeof import('../src/server/services/civitai/upload/civitaiModelEditService.ts').getCivitaiModelEditDetails;
let updateCivitaiExistingModel: typeof import('../src/server/services/civitai/upload/civitaiModelEditService.ts').updateCivitaiExistingModel;

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b0AAAAASUVORK5CYII=',
  'base64'
);

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

before(async () => {
  testOutputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'couchy-edit-output-'));
  process.env.COMFYUI_OUTPUT_DIR = testOutputDir;
  ctx = await initTempDb('couchy-civitai-model-edit-test');

  const pngPath = path.join(testOutputDir, 'sample1.png');
  fs.writeFileSync(pngPath, TINY_PNG);

  sampleImageId = Number(
    ctx.db
      .prepare(
        `INSERT INTO images (filename, relative_path, content_hash, file_size, width, height, file_mtime)
         VALUES ('sample1.png', 'sample1.png', 'hash-edit-1', ?, 512, 512, '2026-12-01T00:00:00.000Z')`
      )
      .run(TINY_PNG.length).lastInsertRowid
  );

  const charId = Number(
    ctx.db
      .prepare(`INSERT INTO characters (name, portrait_image_id) VALUES ('Nova', ?)`)
      .run(sampleImageId).lastInsertRowid
  );
  const localModelId = Number(
    ctx.db
      .prepare(
        `INSERT INTO models (name, filename, model_type, civitai_id, civitai_version_id)
         VALUES ('Nova LoRA', 'nova.safetensors', 'lora', '4100', '5100')`
      )
      .run().lastInsertRowid
  );
  ctx.db
    .prepare(
      `INSERT INTO character_loras (character_id, model_id, lora_name) VALUES (?, ?, 'nova.safetensors')`
    )
    .run(charId, localModelId);

  ({ sanitizePostHtml, getCivitaiModelEditDetails, updateCivitaiExistingModel } = await import(
    '../src/server/services/civitai/upload/civitaiModelEditService.ts'
  ));
});

after(() => {
  ctx.cleanup();
  fs.rmSync(testOutputDir, { recursive: true, force: true });
});

describe('civitaiModelEditService', () => {
  it('sanitizes unsafe HTML tags and handlers while keeping TipTap formatting', () => {
    const dirty =
      '<h2>Notes</h2><p><strong>Bold</strong> <a href="javascript:alert(1)" onclick="evil()">bad</a></p><script>alert(1)</script><iframe src="https://evil.test"></iframe>';
    const clean = sanitizePostHtml(dirty);
    assert.ok(clean.includes('<h2>Notes</h2>'));
    assert.ok(clean.includes('<strong>Bold</strong>'));
    assert.ok(!clean.includes('<script'));
    assert.ok(!clean.includes('<iframe'));
    assert.ok(!clean.includes('onclick='));
    assert.ok(!clean.includes('javascript:'));
  });

  it('fetches live model, version, attached post details, and linked local character', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/trpc/model.getById')) {
        return jsonRes({
          result: {
            data: {
              json: {
                id: 4100,
                name: 'Nova Draft',
                type: 'LORA',
                status: 'Draft',
                description: 'Draft description',
                tagsOnModels: [
                  { tag: { name: 'character', isCategory: true } },
                  { tag: { name: 'portrait' } },
                ],
                availability: 'Public',
                nsfw: false,
                sfwOnly: true,
                poi: false,
                minor: false,
                allowNoCredit: true,
                allowCommercialUse: ['Image', 'RentCivit'],
                allowDerivatives: true,
                allowDifferentLicense: false,
                modelVersions: [
                  {
                    id: 5100,
                    name: 'v1.0',
                    baseModel: 'Krea 2',
                    baseModelType: 'Standard',
                    description: 'Initial version',
                    trainedWords: ['nova_char'],
                    epochs: 15,
                    steps: 1800,
                    clipSkip: 2,
                    settings: { strength: 0.85, minStrength: 0.4, maxStrength: 1.1, turbo: { steps: { min: 4, max: 8, default: 6 } } },
                    usageControl: 'Generation',
                    requireAuth: false,
                    status: 'Draft',
                    posts: [{ id: 8800 }],
                  },
                ],
              },
            },
          },
        });
      }
      if (url.includes('/api/trpc/post.getEdit')) {
        return jsonRes({
          result: {
            data: {
              json: {
                id: 8800,
                title: 'Nova Showcase',
                detail: '<p>Sample notes</p>',
                publishedAt: null,
                images: [{ id: 901, url: 'uuid-existing-1', width: 512, height: 768 }],
              },
            },
          },
        });
      }
      return jsonRes({ error: { message: `Unexpected URL ${url}` } }, 404);
    };

    const details = await getCivitaiModelEditDetails(4100, null, {
      apiKey: 'test-key',
      fetchFn: mockFetch,
    });

    assert.equal(details.civitaiModelId, 4100);
    assert.equal(details.name, 'Nova Draft');
    assert.equal(details.status, 'Draft');
    assert.equal(details.primaryCategory, 'character');
    assert.deepEqual(details.tags, ['portrait']);
    assert.equal(details.availability, 'Public');
    assert.equal(details.selectedVersionId, 5100);
    assert.equal(details.versions[0].epochs, 15);
    assert.equal(details.versions[0].baseModelType, 'Standard');
    assert.deepEqual(details.versions[0].strengthSettings, {
      strength: 0.85,
      minStrength: 0.4,
      maxStrength: 1.1,
    });
    assert.equal(details.versions[0].usageControl, 'Generation');
    assert.equal(details.versions[0].requireAuth, false);
    assert.equal(details.post?.id, 8800);
    assert.equal(details.post?.title, 'Nova Showcase');
    assert.equal(details.post?.detail, '<p>Sample notes</p>');
    assert.equal(details.post?.images.length, 1);
    assert.equal(details.linkedCharacter?.name, 'Nova');
  });

  it('updates model, version, post content, and appends new gallery sample images', async () => {
    const calls: Array<{ procedure: string; body: any }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);

      // MCP calls for uploading the new sample image
      if (url.includes('mcp.civitai.com')) {
        const rpc = JSON.parse(String(init?.body || '{}'));
        if (rpc.method === 'initialize') {
          return jsonRes({ id: rpc.id, result: { protocolVersion: '2025-03-26' } });
        }
        if (rpc.method === 'tools/call' && rpc.params?.name === 'whoami') {
          return jsonRes({
            id: rpc.id,
            result: { structuredContent: { username: 'creator1', muted: false, isOnboarded: true } },
          });
        }
        if (rpc.method === 'tools/call' && rpc.params?.name === 'upload_image') {
          return jsonRes({
            id: rpc.id,
            result: { structuredContent: { uuid: 'uuid-new-sample', width: 512, height: 512 } },
          });
        }
        return jsonRes({ id: rpc.id, result: {} });
      }

      // tRPC queries & mutations
      if (url.includes('/api/trpc/post.getEdit')) {
        return jsonRes({
          result: { data: { json: { id: 8800, images: [{ id: 901 }, { id: 902 }] } } },
        });
      }

      const procMatch = url.match(/\/api\/trpc\/([^?]+)/);
      const procedure = procMatch ? procMatch[1] : url;
      const body = init?.body ? JSON.parse(String(init.body)).json : null;
      calls.push({ procedure, body });
      return jsonRes({ result: { data: { json: { id: body?.id ?? 1 } } } });
    };

    const res = await updateCivitaiExistingModel(
      {
        civitaiModelId: 4100,
        civitaiVersionId: 5100,
        civitaiPostId: 8800,
        modelName: 'Nova Updated',
        modelType: 'Checkpoint',
        checkpointType: 'Trained',
        primaryCategory: 'style',
        availability: 'Private',
        modelDescription: 'Updated overview',
        tags: ['sci-fi'],
        versionName: 'v1.1',
        baseModel: 'Krea 2',
        baseModelType: 'Refiner',
        versionDescription: 'Refined notes',
        trainedWords: ['nova_char', 'nova_v2'],
        epochs: 20,
        steps: 2000,
        clipSkip: 2,
        strengthSettings: { strength: 1.0, minStrength: 0.6, maxStrength: 1.3 },
        rawSettings: { turbo: { enabled: true } },
        usageControl: 'Generation',
        requireAuth: false,
        samplePostTitle: 'Updated Showcase',
        samplePostDetail: '<p>Hello <strong>world</strong></p><script>bad()</script>',
        addSampleImageIds: [sampleImageId],
        sampleImageUploadMode: 'original_png',
      },
      { apiKey: 'test-key', fetchFn: mockFetch }
    );

    assert.equal(res.ok, true);
    assert.equal(res.addedImageCount, 1);
    assert.equal(res.civitaiPostId, 8800);

    const modelCall = calls.find((c) => c.procedure === 'model.upsert');
    const verCall = calls.find((c) => c.procedure === 'modelVersion.upsert');
    const postCall = calls.find((c) => c.procedure === 'post.update');
    const addImgCall = calls.find((c) => c.procedure === 'post.addImage');

    assert.equal(modelCall?.body.id, 4100);
    assert.equal(modelCall?.body.name, 'Nova Updated');
    assert.equal(modelCall?.body.type, 'Checkpoint');
    assert.equal(modelCall?.body.checkpointType, 'Trained');
    assert.equal(modelCall?.body.availability, 'Private');
    assert.equal(modelCall?.body.sfwOnly, true);
    assert.deepEqual(modelCall?.body.tagsOnModels, [
      { name: 'style', isCategory: true },
      { name: 'sci-fi' },
    ]);
    assert.equal(verCall?.body.id, 5100);
    assert.equal(verCall?.body.name, 'v1.1');
    assert.equal(verCall?.body.baseModelType, 'Refiner');
    assert.equal(verCall?.body.epochs, 20);
    assert.equal(verCall?.body.usageControl, 'Generation');
    assert.equal(verCall?.body.requireAuth, false);
    assert.deepEqual(verCall?.body.settings, {
      turbo: { enabled: true },
      strength: 1.0,
      minStrength: 0.6,
      maxStrength: 1.3,
    });
    assert.equal(postCall?.body.id, 8800);
    assert.equal(postCall?.body.title, 'Updated Showcase');
    assert.equal(postCall?.body.detail, '<p>Hello <strong>world</strong></p>');
    assert.equal(addImgCall?.body.postId, 8800);
    assert.equal(addImgCall?.body.url, 'uuid-new-sample');
    assert.equal(addImgCall?.body.index, 2); // Appended after 2 existing images
  });

  it('round-trips rich-text model descriptions with preserved blocks and leaves omitted post detail untouched', async () => {
    const calls: Array<{ procedure: string; body: any }> = [];
    const richRemoteDesc =
      '<h2>Model Post</h2><p><strong>Usage</strong> tips</p><div data-type="strawpoll"><iframe src="https://strawpoll.com/embed/abc"></iframe></div>';

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/api/trpc/model.getById')) {
        return jsonRes({
          result: {
            data: {
              json: {
                id: 4100,
                name: 'Nova Draft',
                type: 'LORA',
                status: 'Draft',
                description: richRemoteDesc,
                tagsOnModels: [],
                modelVersions: [
                  {
                    id: 5100,
                    name: 'v1.0',
                    baseModel: 'Krea 2',
                    posts: [{ id: 8800 }],
                  },
                ],
              },
            },
          },
        });
      }
      if (url.includes('/api/trpc/post.getEdit')) {
        return jsonRes({
          result: { data: { json: { id: 8800, title: 'Old Title', detail: '<p>Keep me</p>', images: [] } } },
        });
      }
      const procMatch = url.match(/\/api\/trpc\/([^?]+)/);
      const procedure = procMatch ? procMatch[1] : url;
      const body = init?.body ? JSON.parse(String(init.body)).json : null;
      calls.push({ procedure, body });
      return jsonRes({ result: { data: { json: { id: body?.id ?? 1 } } } });
    };

    const details = await getCivitaiModelEditDetails(4100, 5100, {
      apiKey: 'test-key',
      fetchFn: mockFetch,
    });

    assert.ok(details.description.includes('<h2>Model Post</h2>'));
    assert.ok(Object.keys(details.descriptionPreservedBlocks ?? {}).length === 1);

    await updateCivitaiExistingModel(
      {
        civitaiModelId: 4100,
        civitaiVersionId: 5100,
        civitaiPostId: 8800,
        modelName: 'Nova Draft',
        modelType: 'LORA',
        modelStatus: details.status,
        modelDescription: `${details.description}<script>evil()</script>`,
        descriptionPreservedBlocks: details.descriptionPreservedBlocks,
        tags: [],
        versionName: 'v1.0',
        versionStatus: 'Draft',
        baseModel: 'Krea 2',
        samplePostTitle: 'Renamed Showcase',
        // samplePostDetail intentionally omitted
      },
      { apiKey: 'test-key', fetchFn: mockFetch }
    );

    const modelCall = calls.find((c) => c.procedure === 'model.upsert');
    const verCall = calls.find((c) => c.procedure === 'modelVersion.upsert');
    const postCall = calls.find((c) => c.procedure === 'post.update');

    assert.equal(modelCall?.body.uploadType, 'Created');
    assert.equal(modelCall?.body.status, 'Draft');
    assert.equal(verCall?.body.status, 'Draft');
    assert.ok(modelCall?.body.description.includes('<h2>Model Post</h2>'));
    assert.ok(modelCall?.body.description.includes('https://strawpoll.com/embed/abc'));
    assert.ok(!modelCall?.body.description.includes('<script'));
    assert.equal(postCall?.body.title, 'Renamed Showcase');
    assert.equal('detail' in (postCall?.body ?? {}), false);

    // When neither samplePostTitle nor samplePostDetail is sent, post.update should not run at all,
    // and omitted modelStatus falls back to live model.getById status.
    calls.length = 0;
    await updateCivitaiExistingModel(
      {
        civitaiModelId: 4100,
        civitaiVersionId: 5100,
        civitaiPostId: 8800,
        modelName: 'Nova Draft',
        modelType: 'LORA',
        modelDescription: '<p>Updated only model</p>',
        tags: [],
        versionName: 'v1.0',
        baseModel: 'Krea 2',
      },
      { apiKey: 'test-key', fetchFn: mockFetch }
    );
    const fallbackModelCall = calls.find((c) => c.procedure === 'model.upsert');
    assert.equal(fallbackModelCall?.body.status, 'Draft');
    assert.equal(calls.some((c) => c.procedure === 'post.update'), false);
  });

  it('merges all model post images across civitai.com and civitai.red without domain filtering', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/trpc/model.getById')) {
        return jsonRes({
          result: {
            data: {
              json: {
                id: 4100,
                name: 'Nova Mixed',
                type: 'LORA',
                status: 'Scheduled',
                description: '',
                tagsOnModels: [],
                modelVersions: [
                  { id: 5100, name: 'v1.0', baseModel: 'Krea 2', status: 'Scheduled', posts: [{ id: 8801 }] },
                ],
              },
            },
          },
        });
      }
      if (url.includes('/api/trpc/post.getEdit')) {
        const isRed = url.startsWith('https://civitai.red/');
        const images = isRed
          ? [
              { id: 901, url: 'uuid-1', width: 512, height: 768, index: 0 },
              { id: 903, url: 'uuid-3', width: 512, height: 768, index: 2 },
            ]
          : [
              { id: 901, url: 'uuid-1', width: 512, height: 768, index: 0 },
              { id: 902, url: 'uuid-2', width: 512, height: 768, index: 1 },
            ];
        return jsonRes({
          result: {
            data: {
              json: { id: 8801, title: 'Mixed Samples', detail: '', publishedAt: null, images },
            },
          },
        });
      }
      return jsonRes({ error: { message: `Unexpected URL ${url}` } }, 404);
    };

    const details = await getCivitaiModelEditDetails(4100, 5100, {
      apiKey: 'test-key',
      fetchFn: mockFetch,
    });

    assert.deepEqual(
      details.post?.images.map((img) => img.id),
      [901, 902, 903]
    );
  });
});


