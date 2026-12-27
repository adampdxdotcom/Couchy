import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';
import {
  getCivitaiNsfwRatingLabel,
  maxCivitaiNsfwLevel,
  normalizeCivitaiNsfwLevel,
} from '../src/shared/civitaiNsfwRating.ts';
import type { ImageCivitaiDraftRow } from '../src/server/services/civitai/sync/civitaiDraftStatsMapper.ts';

let ctx: TempDbContext;
let appConfig: typeof import('../src/server/config.ts').appConfig;
let getCivitaiPostEditDetails: typeof import('../src/server/services/civitai/sharing/civitaiPostEditService.ts').getCivitaiPostEditDetails;
let syncCivitaiActivityForImage: typeof import('../src/server/services/civitai/sync/civitaiPostStatsSyncService.ts').syncCivitaiActivityForImage;
let mapDraftRowToRecord: typeof import('../src/server/services/civitai/sync/civitaiDraftStatsMapper.ts').mapDraftRowToRecord;
let configureScheduledBackups: typeof import('../src/server/services/backupService.ts').configureScheduledBackups;

let origApiKey = '';

function insertImage(filename: string, hash: string): number {
  const info = ctx.db
    .prepare(
      `INSERT INTO images
        (relative_path, filename, content_hash, file_size, file_mtime, width, height, format, is_missing, is_uploaded_reference)
       VALUES (?, ?, ?, 1024, datetime('now'), 64, 64, 'png', 0, 0)`
    )
    .run(filename, filename, hash);
  return Number(info.lastInsertRowid);
}

before(async () => {
  ctx = await initTempDb('couchy-civitai-nsfw-rating-test');
  ({ appConfig } = await import('../src/server/config.ts'));
  ({ getCivitaiPostEditDetails } = await import('../src/server/services/civitai/sharing/civitaiPostEditService.ts'));
  ({ syncCivitaiActivityForImage } = await import('../src/server/services/civitai/sync/civitaiPostStatsSyncService.ts'));
  ({ mapDraftRowToRecord } = await import('../src/server/services/civitai/sync/civitaiDraftStatsMapper.ts'));
  ({ configureScheduledBackups } = await import('../src/server/services/backupService.ts'));

  origApiKey = appConfig.civitaiApiKey;
  appConfig.civitaiApiKey = 'test-civitai-api-key';
});

after(() => {
  configureScheduledBackups(0);
  if (appConfig) appConfig.civitaiApiKey = origApiKey;
  ctx?.cleanup();
});

describe('Civitai PG – XXX Rating Normalization & Persistence', () => {
  it('maps Civitai numeric bitmasks and REST strings cleanly onto the PG – XXX scale', () => {
    assert.equal(getCivitaiNsfwRatingLabel(1), 'PG');
    assert.equal(getCivitaiNsfwRatingLabel(2), 'PG-13');
    assert.equal(getCivitaiNsfwRatingLabel(4), 'R');
    assert.equal(getCivitaiNsfwRatingLabel(8), 'X');
    assert.equal(getCivitaiNsfwRatingLabel(16), 'XXX');
    assert.equal(getCivitaiNsfwRatingLabel(6), 'R'); // composite bitmask -> highest tier
    assert.equal(getCivitaiNsfwRatingLabel('PG13'), 'PG-13');
    assert.equal(getCivitaiNsfwRatingLabel('Soft'), 'PG-13');
    assert.equal(getCivitaiNsfwRatingLabel('Mature'), 'R');
    assert.equal(getCivitaiNsfwRatingLabel('None'), 'PG');
    assert.equal(normalizeCivitaiNsfwLevel(0), null);
    assert.equal(maxCivitaiNsfwLevel([1, 2, 8, null]), 8);
  });

  it('extracts per-photo ratings in Edit Post and backfills SQLite rows for Inspector display', async () => {
    const img1 = insertImage('rate_pg.png', 'rate_hash_1');
    const img2 = insertImage('rate_r.png', 'rate_hash_2');
    const postId = 661100;
    const futureIso = new Date(Date.now() + 3600_000).toISOString();

    ctx.db
      .prepare(
        `INSERT INTO image_civitai_drafts
          (image_id, image_content_hash, civitai_post_id, draft_url, title, upload_mode, status, scheduled_at)
         VALUES (?, 'rate_hash_1', ?, 'https://civitai.red/posts/661100/edit', 'Rated Post', 'original_png', 'scheduled', ?),
                (?, 'rate_hash_2', ?, 'https://civitai.red/posts/661100/edit', 'Rated Post', 'original_png', 'scheduled', ?)`
      )
      .run(img1, postId, futureIso, img2, postId, futureIso);

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          result: {
            data: {
              json: {
                id: postId,
                title: 'Rated Post',
                detail: '',
                publishedAt: futureIso,
                tags: [],
                images: [
                  { id: 9001, url: 'u1', name: 'rate_pg.png', width: 64, height: 64, index: 0, nsfwLevel: 1 },
                  { id: 9002, url: 'u2', name: 'rate_r.png', width: 64, height: 64, index: 1, nsfwLevel: 4 },
                ],
              },
            },
          },
        }),
        { status: 200 }
      );

    const details = await getCivitaiPostEditDetails(postId, { fetchFn: mockFetch });
    assert.equal(details.nsfwLevel, 4);
    assert.deepEqual(
      details.images.map((i) => ({ id: i.id, nsfwLevel: i.nsfwLevel })),
      [
        { id: 9001, nsfwLevel: 1 },
        { id: 9002, nsfwLevel: 4 },
      ]
    );

    const rows = (
      ctx.db
        .prepare(`SELECT * FROM image_civitai_drafts WHERE civitai_post_id = ? ORDER BY image_id ASC`)
        .all(postId) as ImageCivitaiDraftRow[]
    ).map(mapDraftRowToRecord);
    assert.equal(rows[0].nsfwLevel, 1);
    assert.equal(rows[1].nsfwLevel, 4);
  });

  it('backfills scheduled post ratings via post.getEdit during Inspector sync and published ratings via REST', async () => {
    const imgSched = insertImage('sched_x.png', 'sched_x_hash');
    const schedPostId = 661200;
    ctx.db
      .prepare(
        `INSERT INTO image_civitai_drafts
          (image_id, image_content_hash, civitai_post_id, draft_url, title, upload_mode, status)
         VALUES (?, 'sched_x_hash', ?, 'https://civitai.red/posts/661200/edit', 'Sched X', 'original_png', 'scheduled')`
      )
      .run(imgSched, schedPostId);

    const syncRes = await syncCivitaiActivityForImage(imgSched, {
      minIntervalMs: 0,
      syncComments: false,
      deps: {
        fetchFn: async (url) => {
          const urlStr = String(url);
          if (urlStr.includes('/api/v1/images')) {
            return new Response(JSON.stringify({ items: [] }), { status: 200 });
          }
          return new Response(
            JSON.stringify({
              result: {
                data: {
                  json: {
                    id: schedPostId,
                    images: [{ id: 9100, index: 0, nsfwLevel: 8 }],
                  },
                },
              },
            }),
            { status: 200 }
          );
        },
      },
    });
    assert.equal(syncRes.changed, true);

    const schedRow = ctx.db
      .prepare(`SELECT * FROM image_civitai_drafts WHERE civitai_post_id = ?`)
      .get(schedPostId) as ImageCivitaiDraftRow;
    assert.equal(mapDraftRowToRecord(schedRow).nsfwLevel, 8);
  });
});
