import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';
import type { ImageCivitaiDraftRow } from '../src/server/services/civitai/sync/civitaiDraftStatsMapper.ts';

let ctx: TempDbContext;
let tempImagesDir = '';

let appConfig: typeof import('../src/server/config.ts').appConfig;
let shareImageAsCivitaiDraft: typeof import('../src/server/services/civitai/sharing/civitaiDraftShareService.ts').shareImageAsCivitaiDraft;
let CivitaiShareValidationError: typeof import('../src/server/services/civitai/sharing/civitaiDraftShareService.ts').CivitaiShareValidationError;
let validatePostScheduleTimestamp: typeof import('../src/server/services/civitai/sharing/civitaiPostPublishService.ts').validatePostScheduleTimestamp;
let CivitaiPostPublishValidationError: typeof import('../src/server/services/civitai/sharing/civitaiPostPublishService.ts').CivitaiPostPublishValidationError;
let publishOrScheduleCivitaiPost: typeof import('../src/server/services/civitai/sharing/civitaiPostPublishService.ts').publishOrScheduleCivitaiPost;
let summarizeCivitaiDraftRows: typeof import('../src/server/services/civitai/sync/civitaiActivitySyncService.ts').summarizeCivitaiDraftRows;
let queryGalleryImages: typeof import('../src/server/services/galleryQueryService.ts').queryGalleryImages;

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

function buildPngWithPromptChunk(basePng: Buffer): Buffer {
  const iendOffset = basePng.lastIndexOf(Buffer.from('IEND'));
  const head = basePng.subarray(0, iendOffset - 4);
  const tail = basePng.subarray(iendOffset - 4);
  const key = 'prompt';
  const val = JSON.stringify({
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'base.safetensors' } },
  });
  const data = Buffer.concat([
    Buffer.from(key, 'latin1'),
    Buffer.from([0]),
    Buffer.from(val, 'latin1'),
  ]);
  const typeAndData = Buffer.concat([Buffer.from('tEXt', 'ascii'), data]);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([head, lenBuf, typeAndData, crcBuf, tail]);
}

async function createEligibleImage(
  filename: string,
  contentHash: string,
  characterId: number
): Promise<number> {
  const basePng = await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 50, b: 90 } },
  })
    .png()
    .toBuffer();
  fs.writeFileSync(path.join(tempImagesDir, filename), buildPngWithPromptChunk(basePng));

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
       VALUES (?, 'editorial portrait', 'blurry', '100', 20, 4.0, 'euler', 'simple', 'base.safetensors')`
    )
    .run(imageId);

  ctx.db
    .prepare(
      `INSERT INTO image_characters (image_id, image_content_hash, character_id, status, source, confidence)
       VALUES (?, ?, ?, 'confirmed', 'manual', 1.0)`
    )
    .run(imageId, contentHash, characterId);

  return imageId;
}

/** Builds a mock fetch handling Civitai MCP JSON-RPC calls + tRPC `post.getEdit` & `post.update`. */
function createMockCivitaiFetch(options: {
  postId: number;
  scanSequence: Array<{ ingestion: string; blockedFor?: string | null }>;
  failPostUpdate?: boolean;
}) {
  const calls: Array<{ url: string; method: string; body?: any }> = [];
  let getEditIndex = 0;

  const fetchFn: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    const parsedBody =
      typeof init?.body === 'string' && init.body.trim() ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body: parsedBody });

    // MCP JSON-RPC calls
    if (url.includes('mcp.civitai.com')) {
      const rpcMethod = parsedBody?.method;
      if (rpcMethod === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: parsedBody.id, result: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'mcp-session-id': 'sess-1' },
        });
      }
      if (rpcMethod === 'notifications/initialized') {
        return new Response('', { status: 202 });
      }
      if (rpcMethod === 'tools/call') {
        const toolName = parsedBody?.params?.name;
        if (toolName === 'whoami') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: parsedBody.id,
              result: {
                content: [{ type: 'text', text: JSON.stringify({ id: 1, username: 'tester' }) }],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (toolName === 'upload_image') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: parsedBody.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({ uuid: 'img-uuid-1', width: 64, height: 64 }),
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (toolName === 'create_post') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: parsedBody.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({ postId: options.postId, processingImageIds: [999] }),
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
      }
    }

    // tRPC post.getEdit
    if (url.includes('/api/trpc/post.getEdit')) {
      const step =
        options.scanSequence[Math.min(getEditIndex, options.scanSequence.length - 1)] || {
          ingestion: 'Scanned',
        };
      getEditIndex += 1;
      return new Response(
        JSON.stringify({
          result: {
            data: {
              json: {
                id: options.postId,
                images: [{ id: 999, ingestion: step.ingestion, blockedFor: step.blockedFor ?? null }],
              },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // tRPC post.update
    if (url.includes('/api/trpc/post.update')) {
      if (options.failPostUpdate) {
        return new Response(JSON.stringify({ error: { message: 'Civitai temporary error' } }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          result: { data: { json: { id: options.postId } } },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  return { fetchFn, calls };
}

let shareCharacterId = 0;

before(async () => {
  ctx = await initTempDb('couchy-civitai-post-publish-test');
  tempImagesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'couchy-civitai-pub-imgs-'));

  ({ appConfig } = await import('../src/server/config.ts'));
  ({ shareImageAsCivitaiDraft, CivitaiShareValidationError } = await import(
    '../src/server/services/civitai/sharing/civitaiDraftShareService.ts'
  ));
  ({
    validatePostScheduleTimestamp,
    CivitaiPostPublishValidationError,
    publishOrScheduleCivitaiPost,
  } = await import('../src/server/services/civitai/sharing/civitaiPostPublishService.ts'));
  ({ summarizeCivitaiDraftRows } = await import(
    '../src/server/services/civitai/sync/civitaiActivitySyncService.ts'
  ));
  ({ queryGalleryImages } = await import('../src/server/services/galleryQueryService.ts'));

  origConfig.comfyuiOutputDir = appConfig.comfyuiOutputDir;
  origConfig.civitaiApiKey = appConfig.civitaiApiKey;
  appConfig.comfyuiOutputDir = tempImagesDir;
  appConfig.civitaiApiKey = 'test-civitai-key';

  const charInfo = ctx.db
    .prepare(
      `INSERT INTO characters (name, allow_civitai_share)
       VALUES ('Aria', 1)`
    )
    .run();
  shareCharacterId = Number(charInfo.lastInsertRowid);
});

after(() => {
  if (appConfig) {
    appConfig.comfyuiOutputDir = origConfig.comfyuiOutputDir;
    appConfig.civitaiApiKey = origConfig.civitaiApiKey;
  }
  ctx.cleanup();
  fs.rmSync(tempImagesDir, { recursive: true, force: true });
});

describe('Civitai direct publish and scheduling for image posts', () => {
  it('validates schedule timestamps with a 10-minute minimum lead time', () => {
    assert.throws(() => validatePostScheduleTimestamp(''), CivitaiPostPublishValidationError);
    assert.throws(() => validatePostScheduleTimestamp('not-a-date'), CivitaiPostPublishValidationError);
    const fiveMinAhead = new Date(Date.now() + 5 * 60_000).toISOString();
    assert.throws(
      () => validatePostScheduleTimestamp(fiveMinAhead),
      CivitaiPostPublishValidationError
    );

    const twentyMinAhead = new Date(Date.now() + 20 * 60_000).toISOString();
    const iso = validatePostScheduleTimestamp(twentyMinAhead);
    assert.equal(iso, twentyMinAhead);
  });

  it('directly publishes after polling scan and sends only { id, publishedAt } to post.update', async () => {
    const imageId = await createEligibleImage('direct_pub.png', 'hash-direct-pub', shareCharacterId);
    const mock = createMockCivitaiFetch({
      postId: 5001,
      scanSequence: [{ ingestion: 'Pending' }, { ingestion: 'Scanned' }],
    });

    const res = await shareImageAsCivitaiDraft(
      imageId,
      {
        title: 'Direct Publish Test',
        detail: 'Prompt details',
        tags: ['portrait'],
        publishMode: 'publish',
      },
      { fetchFn: mock.fetchFn, scanPollAttempts: 3, scanPollDelayMs: 0 }
    );

    assert.equal(res.publishMode, 'publish');
    assert.equal(res.publishFailed, undefined);
    assert.equal(res.publishedUrl, 'https://civitai.com/posts/5001');
    assert.equal(res.scheduledAt, null);
    assert.equal(res.draft.status, 'published');

    // Verify MCP create_post always used publish: false
    const createCall = mock.calls.find(
      (c) => c.url.includes('mcp.civitai.com') && c.body?.params?.name === 'create_post'
    );
    assert.equal(createCall?.body?.params?.arguments?.publish, false);

    // Verify post.update payload ONLY sets { id, publishedAt } + superjson Date meta
    const updateCall = mock.calls.find((c) => c.url.includes('/api/trpc/post.update'));
    assert.ok(updateCall, 'Expected post.update tRPC mutation');
    assert.deepEqual(Object.keys(updateCall.body.json).sort(), ['id', 'publishedAt']);
    assert.equal(updateCall.body.json.id, 5001);
    assert.deepEqual(updateCall.body.meta, { values: { publishedAt: ['Date'] } });
  });

  it('rejects invalid schedule before upload and schedules valid future posts cleanly', async () => {
    const imageId = await createEligibleImage('sched_pub.png', 'hash-sched-pub', shareCharacterId);
    const mock = createMockCivitaiFetch({
      postId: 5002,
      scanSequence: [{ ingestion: 'Scanned' }],
    });

    // Past timestamp must fail upfront without any network calls
    await assert.rejects(
      () =>
        shareImageAsCivitaiDraft(
          imageId,
          { publishMode: 'schedule', scheduledAt: new Date(Date.now() - 60_000).toISOString() },
          { fetchFn: mock.fetchFn, scanPollDelayMs: 0 }
        ),
      CivitaiShareValidationError
    );
    assert.equal(mock.calls.length, 0, 'Should not call Civitai APIs when schedule is invalid');

    const futureIso = new Date(Date.now() + 90 * 60_000).toISOString();
    const res = await shareImageAsCivitaiDraft(
      imageId,
      { title: 'Scheduled Post', publishMode: 'schedule', scheduledAt: futureIso },
      { fetchFn: mock.fetchFn, scanPollDelayMs: 0 }
    );

    assert.equal(res.publishMode, 'schedule');
    assert.equal(res.scheduledAt, futureIso);
    assert.equal(res.publishedUrl, null);
    assert.equal(res.draft.status, 'scheduled');
    assert.equal(res.draft.scheduledAt, futureIso);

    const rows = ctx.db
      .prepare('SELECT * FROM image_civitai_drafts WHERE image_id = ?')
      .all(imageId) as ImageCivitaiDraftRow[];
    const summary = summarizeCivitaiDraftRows(rows);
    assert.equal(summary?.status, 'scheduled');
    assert.equal(summary?.scheduledAt, futureIso);

    // Gallery filter 'scheduled' should include this image
    const scheduledGallery = queryGalleryImages({ civitaiShareMode: 'scheduled' });
    assert.ok(scheduledGallery.some((img) => img.id === imageId));
  });

  it('keeps saved draft on Blocked scan without throwing and allows zero-duplicate retry', async () => {
    const imageId = await createEligibleImage(
      'blocked_fallback.png',
      'hash-blocked-fallback',
      shareCharacterId
    );
    const blockedMock = createMockCivitaiFetch({
      postId: 5003,
      scanSequence: [{ ingestion: 'Blocked', blockedFor: 'Moderated' }],
    });

    const res = await shareImageAsCivitaiDraft(
      imageId,
      { title: 'Blocked Fallback', publishMode: 'publish' },
      { fetchFn: blockedMock.fetchFn, scanPollAttempts: 2, scanPollDelayMs: 0 }
    );

    assert.equal(res.publishFailed, true);
    assert.equal(res.publishMode, 'draft');
    assert.equal(res.draft.status, 'draft');
    assert.ok(res.publishWarning?.includes('Moderated'));
    assert.equal(
      blockedMock.calls.some((c) => c.url.includes('/api/trpc/post.update')),
      false,
      'Should not call post.update when image is flagged/blocked'
    );

    // Retry publish directly on existing postId once ready — must update existing row in place
    const retryMock = createMockCivitaiFetch({
      postId: 5003,
      scanSequence: [{ ingestion: 'Scanned' }],
    });
    const retryRes = await publishOrScheduleCivitaiPost({
      postId: 5003,
      action: 'publish',
      deps: { fetchFn: retryMock.fetchFn, scanPollDelayMs: 0 },
    });

    assert.equal(retryRes.status, 'published');
    assert.equal(retryRes.publishedUrl, 'https://civitai.com/posts/5003');

    const rows = ctx.db
      .prepare('SELECT * FROM image_civitai_drafts WHERE civitai_post_id = 5003')
      .all() as any[];
    assert.equal(rows.length, 1, 'Retry must not create duplicate draft rows');
    assert.equal(rows[0].status, 'published');
  });
});
