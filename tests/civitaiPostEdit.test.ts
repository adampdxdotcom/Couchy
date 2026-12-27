import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let tempImagesDir = '';

let appConfig: typeof import('../src/server/config.ts').appConfig;
let getCivitaiPostEditDetails: typeof import('../src/server/services/civitai/sharing/civitaiPostEditService.ts').getCivitaiPostEditDetails;
let updateCivitaiPostEdit: typeof import('../src/server/services/civitai/sharing/civitaiPostEditService.ts').updateCivitaiPostEdit;
let CivitaiPostEditValidationError: typeof import('../src/server/services/civitai/sharing/civitaiPostEditService.ts').CivitaiPostEditValidationError;
let configureScheduledBackups: typeof import('../src/server/services/backupService.ts').configureScheduledBackups;

const origConfig = { comfyuiOutputDir: '', civitaiApiKey: '' };

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildPngWithTextChunks(basePng: Buffer, chunks: Record<string, string>): Buffer {
  const iendOffset = basePng.lastIndexOf(Buffer.from('IEND'));
  const head = basePng.subarray(0, iendOffset - 4);
  const tail = basePng.subarray(iendOffset - 4);
  const inserted: Buffer[] = [];
  for (const [key, value] of Object.entries(chunks)) {
    const data = Buffer.concat([Buffer.from(key, 'latin1'), Buffer.from([0]), Buffer.from(value, 'latin1')]);
    const typeAndData = Buffer.concat([Buffer.from('tEXt', 'ascii'), data]);
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(typeAndData), 0);
    inserted.push(lenBuf, typeAndData, crcBuf);
  }
  return Buffer.concat([head, ...inserted, tail]);
}

async function writeTestPng(filename: string, textChunks?: Record<string, string>): Promise<string> {
  const basePng = await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 30, g: 40, b: 60 } },
  })
    .png()
    .toBuffer();
  const outBuf = textChunks ? buildPngWithTextChunks(basePng, textChunks) : basePng;
  const fullPath = path.join(tempImagesDir, filename);
  fs.writeFileSync(fullPath, outBuf);
  return fullPath;
}

function insertGenImage(filename: string, contentHash: string, prompt: string): number {
  const info = ctx.db
    .prepare(
      `INSERT INTO images
        (relative_path, filename, content_hash, file_size, file_mtime, width, height, format, is_missing, is_uploaded_reference)
       VALUES (?, ?, ?, 4096, datetime('now'), 64, 64, 'png', 0, 0)`
    )
    .run(filename, filename, contentHash);
  const imageId = Number(info.lastInsertRowid);
  ctx.db
    .prepare(
      `INSERT INTO image_metadata
        (image_id, positive_prompt, negative_prompt, seed, steps, cfg, sampler, scheduler, checkpoint_name)
       VALUES (?, ?, 'blurry', '100', 8, 1.0, 'euler', 'simple', 'krea2.safetensors')`
    )
    .run(imageId, prompt);
  return imageId;
}

before(async () => {
  ctx = await initTempDb('couchy-civitai-post-edit-test');
  tempImagesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'couchy-civitai-post-edit-imgs-'));

  ({ appConfig } = await import('../src/server/config.ts'));
  ({ getCivitaiPostEditDetails, updateCivitaiPostEdit, CivitaiPostEditValidationError } =
    await import('../src/server/services/civitai/sharing/civitaiPostEditService.ts'));
  ({ configureScheduledBackups } = await import('../src/server/services/backupService.ts'));

  const { setBoolSetting } = await import('../src/server/services/settingsService.ts');
  origConfig.comfyuiOutputDir = appConfig.comfyuiOutputDir;
  origConfig.civitaiApiKey = appConfig.civitaiApiKey;

  appConfig.comfyuiOutputDir = tempImagesDir;
  appConfig.civitaiApiKey = 'test-civitai-api-key';
  setBoolSetting('allow_civitai_share_uncharacterized', true, 'true_false');
});

after(() => {
  configureScheduledBackups(0);
  if (appConfig) {
    appConfig.comfyuiOutputDir = origConfig.comfyuiOutputDir;
    appConfig.civitaiApiKey = origConfig.civitaiApiKey;
  }
  if (tempImagesDir) {
    fs.rmSync(tempImagesDir, { recursive: true, force: true });
  }
  ctx?.cleanup();
});

describe('Civitai Post Edit Service', () => {
  it('loads scheduled post details, appends/removes/reorders photos, updates tags & text without touching publishedAt, and syncs SQLite', async () => {
    const genGraph = JSON.stringify({
      '10': { class_type: 'UNETLoader', inputs: { unet_name: 'krea2.safetensors' } },
      '20': { class_type: 'KSampler', inputs: { seed: 42, steps: 8, cfg: 1.0 } },
    });
    const upscaleGraph = JSON.stringify({
      '1': { class_type: 'LoadImage', inputs: { image: 'orig1.png' } },
      '2': { class_type: 'UpscaleModelLoader', inputs: { model_name: '4x-ESRGAN.pth' } },
      '3': { class_type: 'ImageUpscaleWithModel', inputs: {} },
    });

    await writeTestPng('orig1.png', { prompt: genGraph });
    await writeTestPng('orig2.png', { prompt: genGraph });
    await writeTestPng('added3.png', { prompt: genGraph });
    await writeTestPng('bad_upscale.png', { prompt: upscaleGraph });

    const orig1Id = insertGenImage('orig1.png', 'pe_orig1', 'orig 1');
    const orig2Id = insertGenImage('orig2.png', 'pe_orig2', 'orig 2');
    const added3Id = insertGenImage('added3.png', 'pe_added3', 'added 3');
    const badUpscaleId = insertGenImage('bad_upscale.png', 'pe_bad', 'upscale only');

    const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const postId = 777123;

    ctx.db
      .prepare(
        `INSERT INTO image_civitai_drafts
          (image_id, image_content_hash, civitai_post_id, civitai_image_id, draft_url, title, upload_mode, status, scheduled_at)
         VALUES (?, 'pe_orig1', ?, 1001, 'https://civitai.com/posts/777123/edit', 'Old Title', 'original_png', 'scheduled', ?),
                (?, 'pe_orig2', ?, 1002, 'https://civitai.com/posts/777123/edit', 'Old Title', 'original_png', 'scheduled', ?)`
      )
      .run(orig1Id, postId, futureIso, orig2Id, postId, futureIso);

    const trpcCalls: Array<{ proc: string; payload: any }> = [];
    let remoteState = {
      id: postId,
      title: 'Old Title',
      detail: 'Old Description',
      publishedAt: futureIso,
      modelVersionId: 555,
      tags: [
        { id: 10, name: 'portrait' },
        { id: 11, name: 'old-tag' },
      ],
      images: [
        { id: 1001, url: 'uuid-1001', name: 'orig1.png', width: 64, height: 64, index: 0 },
        { id: 1002, url: 'uuid-1002', name: 'orig2.png', width: 64, height: 64, index: 1 },
      ],
    };

    const mockFetch: typeof fetch = async (url, init) => {
      const urlStr = String(url);

      // MCP endpoint
      if (urlStr.includes('/api/mcp') || !urlStr.includes('/api/trpc/')) {
        const body = JSON.parse(String(init?.body || '{}'));
        const toolName = body?.params?.name;
        if (body.method === 'initialize') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {} }), {
            status: 200,
            headers: { 'mcp-session-id': 'edit-sid' },
          });
        }
        if (body.method === 'notifications/initialized') {
          return new Response('', { status: 202 });
        }
        if (toolName === 'whoami') {
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { structuredContent: { id: 1, isOnboarded: true } } }),
            { status: 200 }
          );
        }
        if (toolName === 'upload_image') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: { structuredContent: { uuid: 'uuid-1003', width: 64, height: 64 } },
            }),
            { status: 200 }
          );
        }
      }

      // tRPC endpoints
      const proc = urlStr.split('/api/trpc/')[1]?.split('?')[0] || '';
      if (proc === 'post.getEdit') {
        return new Response(JSON.stringify({ result: { data: { json: remoteState } } }), { status: 200 });
      }

      const body = JSON.parse(String(init?.body || '{}'));
      const json = body?.json ?? {};
      trpcCalls.push({ proc, payload: json });

      if (proc === 'post.update') {
        remoteState = { ...remoteState, title: json.title, detail: json.detail };
        return new Response(JSON.stringify({ result: { data: { json: { id: postId } } } }), { status: 200 });
      }
      if (proc === 'post.addImage') {
        const added = { id: 1003, url: json.url, name: json.name, width: json.width, height: json.height, index: json.index };
        remoteState = { ...remoteState, images: [...remoteState.images, added] };
        return new Response(JSON.stringify({ result: { data: { json: added } } }), { status: 200 });
      }
      if (proc === 'image.delete') {
        remoteState = { ...remoteState, images: remoteState.images.filter((i) => i.id !== json.id) };
        return new Response(JSON.stringify({ result: { data: { json: { id: json.id } } } }), { status: 200 });
      }
      if (proc === 'post.reorderImages') {
        const byId = new Map(remoteState.images.map((i) => [i.id, i]));
        remoteState = {
          ...remoteState,
          images: (json.imageIds as number[]).map((id, idx) => ({ ...byId.get(id)!, index: idx })),
        };
        return new Response(JSON.stringify({ result: { data: { json: { ok: true } } } }), { status: 200 });
      }
      if (proc === 'post.removeTag') {
        remoteState = { ...remoteState, tags: remoteState.tags.filter((t) => t.id !== json.tagId) };
        return new Response(JSON.stringify({ result: { data: { json: { ok: true } } } }), { status: 200 });
      }
      if (proc === 'post.addTag') {
        remoteState = { ...remoteState, tags: [...remoteState.tags, { id: 12, name: json.name }] };
        return new Response(JSON.stringify({ result: { data: { json: { id: 12, name: json.name } } } }), { status: 200 });
      }
      throw new Error(`Unexpected tRPC procedure: ${proc}`);
    };

    // 1. Load live details
    const loaded = await getCivitaiPostEditDetails(postId, { fetchFn: mockFetch });
    assert.equal(loaded.status, 'scheduled');
    assert.equal(loaded.title, 'Old Title');
    assert.equal(loaded.images.length, 2);
    assert.equal(loaded.images[0].localImageId, orig1Id);
    assert.equal(loaded.tags.length, 2);

    // 2. Reject removing all photos
    await assert.rejects(
      () =>
        updateCivitaiPostEdit(
          postId,
          { removeRemoteImageIds: [1001, 1002], addLocalImageIds: [] },
          { fetchFn: mockFetch }
        ),
      (err: unknown) => err instanceof CivitaiPostEditValidationError
    );

    // 3. Reject adding an ineligible standalone upscale
    await assert.rejects(
      () =>
        updateCivitaiPostEdit(
          postId,
          { addLocalImageIds: [badUpscaleId] },
          { fetchFn: mockFetch }
        ),
      (err: unknown) => err instanceof CivitaiPostEditValidationError
    );

    // 4. Full edit: update text, add added3Id as #1 Cover, remove remote 1001, swap tags
    const saved = await updateCivitaiPostEdit(
      postId,
      {
        title: 'Updated Title',
        detail: 'Updated Detail',
        addLocalImageIds: [added3Id],
        removeRemoteImageIds: [1001],
        finalImageOrder: [
          { kind: 'local', localImageId: added3Id },
          { kind: 'remote', remoteImageId: 1002 },
        ],
        removeTagIds: [11],
        addTags: ['outdoor'],
      },
      { fetchFn: mockFetch }
    );

    assert.equal(saved.ok, true);
    assert.equal(saved.addedCount, 1);
    assert.equal(saved.removedCount, 1);
    assert.equal(saved.reordered, true);
    assert.equal(saved.tagsAdded, 1);
    assert.equal(saved.tagsRemoved, 1);
    assert.equal(saved.post.title, 'Updated Title');
    assert.deepEqual(
      saved.post.images.map((i) => i.id),
      [1003, 1002],
      'Newly added photo 1003 should be reordered to #1 Cover before 1002'
    );
    assert.deepEqual(
      saved.post.tags.map((t) => t.name),
      ['portrait', 'outdoor']
    );

    // Verify post.update omitted publishedAt so scheduled time stays intact
    const updateCall = trpcCalls.find((c) => c.proc === 'post.update');
    assert.ok(updateCall);
    assert.equal('publishedAt' in updateCall.payload, false);

    // Verify SQLite pruned removed orig1 and inserted scheduled row for added3 with updated title
    const draftRows = ctx.db
      .prepare(
        `SELECT image_id, civitai_image_id, title, status, scheduled_at
         FROM image_civitai_drafts WHERE civitai_post_id = ? ORDER BY image_id ASC`
      )
      .all(postId) as Array<{
      image_id: number;
      civitai_image_id: number;
      title: string;
      status: string;
      scheduled_at: string;
    }>;
    assert.deepEqual(draftRows, [
      {
        image_id: orig2Id,
        civitai_image_id: 1002,
        title: 'Updated Title',
        status: 'scheduled',
        scheduled_at: futureIso,
      },
      {
        image_id: added3Id,
        civitai_image_id: 1003,
        title: 'Updated Title',
        status: 'scheduled',
        scheduled_at: futureIso,
      },
    ]);
  });

  it('fetches and reorders all 5 frames of a mixed SFW/NSFW post via civitai.red instead of SFW-filtered civitai.com', async () => {
    const postId = 33157941;
    const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const sfwImages = [
      { id: 152330101, url: 'uuid-1', name: null, width: 1536, height: 2048, index: 0 },
      { id: 152330105, url: 'uuid-2', name: null, width: 1536, height: 2048, index: 1 },
      { id: 152330109, url: 'uuid-3', name: null, width: 1536, height: 2048, index: 2 },
    ];
    const allFiveImages = [
      ...sfwImages,
      { id: 152330113, url: 'uuid-4', name: null, width: 1536, height: 2048, index: 3 },
      { id: 152330117, url: 'uuid-5', name: null, width: 1536, height: 2048, index: 4 },
    ];

    let redImages = [...allFiveImages];
    const requestedUrls: string[] = [];

    const mockFetch: typeof fetch = async (url, init) => {
      const urlStr = String(url);
      requestedUrls.push(urlStr);
      const isRed = urlStr.startsWith('https://civitai.red/');
      const proc = urlStr.split('/api/trpc/')[1]?.split('?')[0] || '';

      if (proc === 'post.getEdit') {
        const images = isRed ? redImages : sfwImages;
        return new Response(
          JSON.stringify({
            result: {
              data: {
                json: {
                  id: postId,
                  title: 'Holiday Set',
                  detail: 'Mixed ratings',
                  publishedAt: futureIso,
                  tags: [],
                  images,
                },
              },
            },
          }),
          { status: 200 }
        );
      }

      if (proc === 'post.reorderImages') {
        assert.equal(isRed, true, 'Reorder mutation must target civitai.red');
        const body = JSON.parse(String(init?.body || '{}'));
        const byId = new Map(redImages.map((img) => [img.id, img]));
        redImages = (body.json.imageIds as number[]).map((id, idx) => ({ ...byId.get(id)!, index: idx }));
        return new Response(JSON.stringify({ result: { data: { json: { ok: true } } } }), { status: 200 });
      }

      throw new Error(`Unexpected tRPC call: ${urlStr}`);
    };

    const loaded = await getCivitaiPostEditDetails(postId, { fetchFn: mockFetch });
    assert.equal(loaded.images.length, 5);
    assert.deepEqual(
      loaded.images.map((i) => i.id),
      [152330101, 152330105, 152330109, 152330113, 152330117]
    );
    assert.ok(requestedUrls[0].startsWith('https://civitai.red/api/trpc/post.getEdit'));

    const saved = await updateCivitaiPostEdit(
      postId,
      {
        finalImageOrder: [
          { kind: 'remote', remoteImageId: 152330117 },
          { kind: 'remote', remoteImageId: 152330101 },
          { kind: 'remote', remoteImageId: 152330105 },
          { kind: 'remote', remoteImageId: 152330109 },
          { kind: 'remote', remoteImageId: 152330113 },
        ],
      },
      { fetchFn: mockFetch }
    );
    assert.equal(saved.reordered, true);
    assert.deepEqual(
      saved.post.images.map((i) => i.id),
      [152330117, 152330101, 152330105, 152330109, 152330113]
    );
  });

  it('merges partial image sets across civitai.red and civitai.com and falls back to civitai.com if .red fails', async () => {
    const postId = 888444;
    const imgA = insertGenImage('merge_a.png', 'pe_merge_a', 'merge a');
    const imgB = insertGenImage('merge_b.png', 'pe_merge_b', 'merge b');
    ctx.db
      .prepare(
        `INSERT INTO image_civitai_drafts
          (image_id, image_content_hash, civitai_post_id, draft_url, title, upload_mode, status)
         VALUES (?, 'pe_merge_a', ?, 'https://civitai.red/posts/888444/edit', 'Merge Test', 'original_png', 'draft'),
                (?, 'pe_merge_b', ?, 'https://civitai.red/posts/888444/edit', 'Merge Test', 'original_png', 'draft')`
      )
      .run(imgA, postId, imgB, postId);

    // 1. Partial split: .red returns only mature #202, .com returns SFW #201 -> merged cleanly
    const splitFetch: typeof fetch = async (url) => {
      const urlStr = String(url);
      const isRed = urlStr.startsWith('https://civitai.red/');
      const images = isRed
        ? [{ id: 202, url: 'uuid-202', name: 'merge_b.png', width: 64, height: 64, index: 1 }]
        : [{ id: 201, url: 'uuid-201', name: 'merge_a.png', width: 64, height: 64, index: 0 }];
      return new Response(
        JSON.stringify({
          result: { data: { json: { id: postId, title: 'Merge Test', detail: '', publishedAt: null, tags: [], images } } },
        }),
        { status: 200 }
      );
    };

    const merged = await getCivitaiPostEditDetails(postId, { fetchFn: splitFetch });
    assert.deepEqual(
      merged.images.map((i) => i.id),
      [201, 202]
    );

    // 2. Fallback: .red returns HTTP 503 -> falls back cleanly to .com
    const fallbackFetch: typeof fetch = async (url) => {
      const urlStr = String(url);
      if (urlStr.startsWith('https://civitai.red/')) {
        return new Response(JSON.stringify({ error: { message: 'Temporary outage' } }), { status: 503 });
      }
      return new Response(
        JSON.stringify({
          result: {
            data: {
              json: {
                id: postId,
                title: 'Fallback Post',
                detail: '',
                publishedAt: null,
                tags: [],
                images: [{ id: 201, url: 'uuid-201', name: 'merge_a.png', width: 64, height: 64, index: 0 }],
              },
            },
          },
        }),
        { status: 200 }
      );
    };

    const fallbackLoaded = await getCivitaiPostEditDetails(postId, { fetchFn: fallbackFetch });
    assert.equal(fallbackLoaded.title, 'Fallback Post');
    assert.deepEqual(
      fallbackLoaded.images.map((i) => i.id),
      [201]
    );
  });

  it('merges split .com and .red images even when no local draft rows exist for the post', async () => {
    const untrackedPostId = 999111;
    const splitFetch: typeof fetch = async (url) => {
      const isRed = String(url).startsWith('https://civitai.red/');
      const images = isRed
        ? [
            { id: 301, url: 'uuid-301', name: 'img1.png', width: 64, height: 64, index: 0 },
            { id: 303, url: 'uuid-303', name: 'img3.png', width: 64, height: 64, index: 2 },
          ]
        : [
            { id: 301, url: 'uuid-301', name: 'img1.png', width: 64, height: 64, index: 0 },
            { id: 302, url: 'uuid-302', name: 'img2.png', width: 64, height: 64, index: 1 },
          ];
      return new Response(
        JSON.stringify({
          result: {
            data: {
              json: { id: untrackedPostId, title: 'Untracked Mixed Post', detail: '', publishedAt: null, tags: [], images },
            },
          },
        }),
        { status: 200 }
      );
    };

    const loaded = await getCivitaiPostEditDetails(untrackedPostId, { fetchFn: splitFetch });
    assert.deepEqual(
      loaded.images.map((i) => i.id),
      [301, 302, 303]
    );
  });
});


