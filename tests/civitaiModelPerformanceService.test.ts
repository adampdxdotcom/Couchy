import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let recordCivitaiModelMetricSnapshots: typeof import('../src/server/services/civitai/models/civitaiModelPerformanceService.ts').recordCivitaiModelMetricSnapshots;
let getCivitaiUploadedModelsPerformance: typeof import('../src/server/services/civitai/models/civitaiModelPerformanceService.ts').getCivitaiUploadedModelsPerformance;
let getCivitaiModelPerformanceHistory: typeof import('../src/server/services/civitai/models/civitaiModelPerformanceService.ts').getCivitaiModelPerformanceHistory;

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

before(async () => {
  ctx = await initTempDb('couchy-civitai-model-perf-test');
  ({
    recordCivitaiModelMetricSnapshots,
    getCivitaiUploadedModelsPerformance,
    getCivitaiModelPerformanceHistory,
  } = await import('../src/server/services/civitai/models/civitaiModelPerformanceService.ts'));
});

after(() => {
  ctx.cleanup();
});

describe('civitaiModelPerformanceService', () => {
  it('deduplicates snapshots within 6h unless metrics change, and inserts heartbeat after 6h', () => {
    ctx.db.prepare('DELETE FROM civitai_model_metric_snapshots').run();

    const baseStats = {
      downloadCount: 100,
      thumbsUpCount: 20,
      thumbsDownCount: 1,
      collectedCount: 15,
      commentCount: 4,
      tippedAmountCount: 250,
      generationCount: 40,
      photoReactionCount: 12,
      photoCommentCount: 3,
      publishedPostCount: 2,
    };

    // Initial baseline inserts
    const r1 = recordCivitaiModelMetricSnapshots(
      [{ civitaiId: '9001', stats: baseStats }],
      '2026-11-01T00:00:00.000Z'
    );
    assert.equal(r1.insertedCount, 1);

    // Identical stats 1 hour later -> skipped
    const r2 = recordCivitaiModelMetricSnapshots(
      [{ civitaiId: '9001', stats: baseStats }],
      '2026-11-01T01:00:00.000Z'
    );
    assert.equal(r2.insertedCount, 0);

    // Changed metric 2 hours later -> inserted immediately
    const r3 = recordCivitaiModelMetricSnapshots(
      [{ civitaiId: '9001', stats: { ...baseStats, downloadCount: 108 } }],
      '2026-11-01T02:00:00.000Z'
    );
    assert.equal(r3.insertedCount, 1);

    // Same metrics 6 hours later -> heartbeat inserted
    const r4 = recordCivitaiModelMetricSnapshots(
      [{ civitaiId: '9001', stats: { ...baseStats, downloadCount: 108 } }],
      '2026-11-01T08:00:00.000Z'
    );
    assert.equal(r4.insertedCount, 1);

    const countRow = ctx.db
      .prepare('SELECT COUNT(*) AS cnt FROM civitai_model_metric_snapshots WHERE civitai_model_id = ?')
      .get('9001') as { cnt: number };
    assert.equal(countRow.cnt, 3);
  });

  it('returns ALL uploaded models (character-linked and unlinked) with separated model vs photo reactions', async () => {
    ctx.db.prepare('DELETE FROM civitai_model_metric_snapshots').run();
    ctx.db.prepare('DELETE FROM civitai_buzz_compensation_daily').run();
    ctx.db.prepare('DELETE FROM image_civitai_drafts').run();
    ctx.db.prepare('DELETE FROM image_characters').run();
    ctx.db.prepare('DELETE FROM character_loras').run();
    ctx.db.prepare('DELETE FROM characters').run();
    ctx.db.prepare('DELETE FROM models').run();
    ctx.db.prepare('DELETE FROM images').run();

    // Seed banked Buzz (23 compensation + 24 generation tips = 47; cash_cents excluded) for version 6002
    ctx.db
      .prepare(
        `INSERT INTO civitai_buzz_compensation_daily (
          comp_date, civitai_version_id, account_type, source, model_name, version_name, total_buzz
        ) VALUES
          ('2026-12-01', '6002', 'yellow', 'compensation', 'Neon Lighting Style', 'v1.0', 23),
          ('2026-12-01', '6002', 'yellow', 'tip', 'Neon Lighting Style', 'v1.0', 24),
          ('2026-12-01', '6002', 'cash_cents', 'licenseFee', 'Neon Lighting Style', 'v1.0', 999)`
      )
      .run();

    const imgId = Number(
      ctx.db
        .prepare(
          `INSERT INTO images (filename, relative_path, content_hash, file_size, width, height, file_mtime)
           VALUES ('aria.png', 'aria.png', 'hash-aria-1', 1024, 512, 512, '2026-12-01T00:00:00.000Z')`
        )
        .run().lastInsertRowid
    );
    const charId = Number(
      ctx.db
        .prepare(`INSERT INTO characters (name, portrait_image_id) VALUES ('Aria', ?)`)
        .run(imgId).lastInsertRowid
    );
    const localModelId = Number(
      ctx.db
        .prepare(
          `INSERT INTO models (name, filename, model_type, civitai_id, civitai_version_id)
           VALUES ('Aria LoRA', 'aria.safetensors', 'lora', '5001', '6001')`
        )
        .run().lastInsertRowid
    );
    ctx.db
      .prepare(
        `INSERT INTO character_loras (character_id, model_id, lora_name) VALUES (?, ?, 'aria.safetensors')`
      )
      .run(charId, localModelId);
    ctx.db
      .prepare(
        `INSERT INTO image_characters (image_id, image_content_hash, character_id, status)
         VALUES (?, 'hash-aria-1', ?, 'confirmed')`
      )
      .run(imgId, charId);

    // Two published posts (one matched via versionId, one duplicate row for same postId to verify dedup)
    ctx.db
      .prepare(
        `INSERT INTO image_civitai_drafts (
          image_id, image_content_hash, civitai_post_id, draft_url, model_version_id,
          status, reaction_count, comment_count
        ) VALUES
          (?, 'hash-aria-1', 7701, 'https://civitai.com/posts/7701', 6001, 'published', 35, 4),
          (?, 'hash-aria-1', 7701, 'https://civitai.com/posts/7701', 6001, 'published', 35, 4),
          (?, 'hash-aria-1', 7702, 'https://civitai.com/posts/7702', NULL, 'published', 15, 2)`
      )
      .run(imgId, imgId, imgId);

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('civitai.red')) {
        return jsonRes({ items: [], metadata: {} });
      }
      return jsonRes({
        items: [
          {
            id: 5001,
            name: 'Aria Character LoRA',
            type: 'LORA',
            creator: { username: 'creator1' },
            stats: {
              downloadCount: 820,
              thumbsUpCount: 95,
              thumbsDownCount: 2,
              commentCount: 11,
              collectedCount: 140,
              tippedAmountCount: 500,
              generationCount: 310,
            },
            modelVersions: [
              {
                id: 6001,
                name: 'v1.0',
                baseModel: 'Flux.1 D',
                stats: { downloadCount: 820, thumbsUpCount: 95, thumbsDownCount: 2 },
                images: [{ url: 'https://image.civitai.com/aria.jpg', type: 'image' }],
                files: [],
              },
            ],
          },
          {
            id: 5002,
            name: 'Neon Lighting Style',
            type: 'LORA',
            creator: { username: 'creator1' },
            stats: {
              downloadCount: 240,
              thumbsUpCount: 31,
              thumbsDownCount: 0,
              commentCount: 3,
              collectedCount: 44,
              tippedAmountCount: 0,
              generationCount: 0,
            },
            modelVersions: [
              {
                id: 6002,
                name: 'v1.0',
                baseModel: 'SDXL 1.0',
                stats: { downloadCount: 240, thumbsUpCount: 31, thumbsDownCount: 0 },
                images: [{ url: 'https://image.civitai.com/neon.jpg', type: 'image' }],
                files: [],
              },
            ],
          },
        ],
        metadata: {},
      });
    };

    const res = await getCivitaiUploadedModelsPerformance({
      forceRefresh: true,
      nowIso: '2026-12-01T12:00:00.000Z',
      deps: {
        apiKey: 'test-key',
        whoAmIFn: async () => ({ username: 'creator1' }),
        fetchFn: mockFetch,
      },
    });

    assert.equal(res.items.length, 2);

    const aria = res.items.find((i) => i.civitaiId === '5001');
    const neon = res.items.find((i) => i.civitaiId === '5002');
    assert.ok(aria);
    assert.ok(neon);

    // Character-linked model preserves separated Model Thumbs Up vs Photo Reactions
    assert.equal(aria.linkedCharacter?.name, 'Aria');
    assert.equal(aria.linkedCharacter?.portraitThumbnailUrl, `/api/images/${imgId}/thumbnail`);
    assert.equal(aria.stats.downloadCount, 820);
    assert.equal(aria.stats.thumbsUpCount, 95);
    assert.equal(aria.stats.photoReactionCount, 50); // 35 + 15, deduplicated post 7701
    assert.equal(aria.stats.photoCommentCount, 6);
    assert.equal(aria.stats.publishedPostCount, 2);
    assert.equal(aria.stats.collectedCount, 140);
    assert.equal(aria.stats.generationCount, 310);
    assert.equal(aria.snapshotCount, 1);

    // Non-character uploaded model is still included and rolls up banked Comp + Gen Tips Buzz
    assert.equal(neon.linkedCharacter, null);
    assert.equal(neon.stats.downloadCount, 240);
    assert.equal(neon.stats.thumbsUpCount, 31);
    assert.equal(neon.stats.tippedAmountCount, 47);
    assert.equal(neon.stats.photoReactionCount, 0);
  });

  it('computes accurate D/W/M/Y historical buckets and growth deltas', () => {
    ctx.db.prepare('DELETE FROM civitai_model_metric_snapshots').run();

    const insert = ctx.db.prepare(`
      INSERT INTO civitai_model_metric_snapshots (
        civitai_model_id, captured_at, download_count, thumbs_up_count, photo_reaction_count
      ) VALUES (?, ?, ?, ?, ?)
    `);

    // Baseline before 7-day window + multiple points across days & hours
    insert.run('7777', '2026-10-15T10:00:00.000Z', 100, 10, 5);
    insert.run('7777', '2026-11-28T09:00:00.000Z', 140, 15, 9);
    insert.run('7777', '2026-11-30T10:00:00.000Z', 175, 22, 14);
    insert.run('7777', '2026-12-01T08:00:00.000Z', 190, 25, 16);
    insert.run('7777', '2026-12-01T11:00:00.000Z', 210, 29, 21);

    const nowMs = Date.parse('2026-12-01T12:00:00.000Z');

    // Day (24h): baseline is Nov 30 (175/22/14); two hourly buckets on Dec 1
    const dayHist = getCivitaiModelPerformanceHistory('7777', 'day', nowMs);
    assert.equal(dayHist.buckets.length, 2);
    assert.equal(dayHist.buckets[0].downloadsTotal, 190);
    assert.equal(dayHist.buckets[0].downloadsDelta, 15);
    assert.equal(dayHist.buckets[1].downloadsTotal, 210);
    assert.equal(dayHist.buckets[1].downloadsDelta, 20);
    assert.equal(dayHist.buckets[1].thumbsUpDelta, 4);
    assert.equal(dayHist.buckets[1].photoReactionsDelta, 5);

    // Week (7d): baseline is Oct 15 (100/10/5); 3 daily buckets (Nov 28, Nov 30, Dec 1)
    const weekHist = getCivitaiModelPerformanceHistory('7777', 'week', nowMs);
    assert.equal(weekHist.buckets.length, 3);
    assert.equal(weekHist.buckets[0].downloadsDelta, 40);
    assert.equal(weekHist.buckets[1].downloadsDelta, 35);
    assert.equal(weekHist.buckets[2].downloadsTotal, 210);
    assert.equal(weekHist.buckets[2].downloadsDelta, 35); // 210 - 175

    // Year (365d): 3 monthly buckets (2026-10, 2026-11, 2026-12)
    const yearHist = getCivitaiModelPerformanceHistory('7777', 'year', nowMs);
    assert.equal(yearHist.buckets.length, 3);
    assert.equal(yearHist.buckets[0].bucketKey, '2026-10');
    assert.equal(yearHist.buckets[1].bucketKey, '2026-11');
    assert.equal(yearHist.buckets[1].downloadsDelta, 75); // 175 - 100
    assert.equal(yearHist.buckets[2].bucketKey, '2026-12');
    assert.equal(yearHist.buckets[2].downloadsDelta, 35); // 210 - 175
  });

  it('includes deduplicated linked photo post markers within the period window and positions them on a true time scale', async () => {
    ctx.db.prepare('DELETE FROM civitai_model_metric_snapshots').run();
    ctx.db.prepare('DELETE FROM civitai_model_version_metric_snapshots').run();
    ctx.db.prepare('DELETE FROM civitai_account_posts').run();
    ctx.db.prepare('DELETE FROM image_civitai_drafts').run();
    ctx.db.prepare('DELETE FROM image_characters').run();
    ctx.db.prepare('DELETE FROM character_loras').run();
    ctx.db.prepare('DELETE FROM characters').run();
    ctx.db.prepare('DELETE FROM models').run();
    ctx.db.prepare('DELETE FROM images').run();

    // Create a character + local model + version snapshot for model 8888 (version 88881)
    const imgId = Number(
      ctx.db
        .prepare(
          `INSERT INTO images (filename, relative_path, content_hash, file_size, width, height, file_mtime)
           VALUES ('julie.png', 'julie.png', 'hash-julie-1', 1024, 512, 512, '2026-12-10T00:00:00.000Z')`
        )
        .run().lastInsertRowid
    );
    const charId = Number(
      ctx.db
        .prepare(`INSERT INTO characters (name, portrait_image_id) VALUES ('Julie', ?)`)
        .run(imgId).lastInsertRowid
    );
    const localModelId = Number(
      ctx.db
        .prepare(
          `INSERT INTO models (name, filename, model_type, civitai_id, civitai_version_id)
           VALUES ('Julie LoRA', 'julie.safetensors', 'lora', '8888', '88881')`
        )
        .run().lastInsertRowid
    );
    ctx.db
      .prepare(`INSERT INTO character_loras (character_id, model_id, lora_name) VALUES (?, ?, 'julie.safetensors')`)
      .run(charId, localModelId);
    ctx.db
      .prepare(
        `INSERT INTO image_characters (image_id, image_content_hash, character_id, status)
         VALUES (?, 'hash-julie-1', ?, 'confirmed')`
      )
      .run(imgId, charId);

    // Snapshots with an offline gap between Dec 20 and Dec 23
    const snapInsert = ctx.db.prepare(`
      INSERT INTO civitai_model_metric_snapshots (
        civitai_model_id, captured_at, download_count, thumbs_up_count, photo_reaction_count
      ) VALUES (?, ?, ?, ?, ?)
    `);
    snapInsert.run('8888', '2026-12-19T12:00:00.000Z', 100, 4, 40);
    snapInsert.run('8888', '2026-12-20T12:00:00.000Z', 105, 4, 42);
    snapInsert.run('8888', '2026-12-23T12:00:00.000Z', 120, 4, 50);
    snapInsert.run('8888', '2026-12-24T12:00:00.000Z', 127, 4, 52);

    // Post 9001: in BOTH account_posts and drafts (deduped, merges title + local thumb + authoritative time) on gap day Dec 21
    ctx.db
      .prepare(
        `INSERT INTO civitai_account_posts (
          civitai_post_id, username, published_url, thumbnail_url, image_count,
          reaction_count, comment_count, post_created_at, model_version_ids_json
        ) VALUES
          (9001, 'creator1', 'https://civitai.com/posts/9001', 'https://img/9001.jpg', 3, 18, 2, '2026-12-21T12:00:00.000Z', '["88881"]'),
          (9002, 'creator1', 'https://civitai.com/posts/9002', 'https://img/9002.jpg', 1, 9, 0, '2026-12-01T12:00:00.000Z', '["88881"]')`
      )
      .run();
    ctx.db
      .prepare(
        `INSERT INTO image_civitai_drafts (
          image_id, image_content_hash, civitai_post_id, draft_url, title,
          model_version_id, status, reaction_count, created_at
        ) VALUES
          (?, 'hash-julie-1', 9001, 'https://civitai.com/posts/9001', 'Winter Cafe Set', 88881, 'published', 18, '2026-12-21T10:00:00.000Z'),
          (?, 'hash-julie-1', 9003, 'https://civitai.com/posts/9003', 'Portrait Study', NULL, 'published', 7, '2026-12-21T14:00:00.000Z')`
      )
      .run(imgId, imgId);

    const nowMs = Date.parse('2026-12-24T18:00:00.000Z');
    const weekHist = getCivitaiModelPerformanceHistory('8888', 'week', nowMs);

    // Week window includes Dec 21 posts (9001 + character-matched 9003), excludes Dec 1 post (9002)
    assert.equal(weekHist.postMarkers.length, 2);
    assert.equal(weekHist.postMarkers[0].postId, 9001);
    assert.equal(weekHist.postMarkers[0].title, 'Winter Cafe Set');
    assert.equal(weekHist.postMarkers[0].thumbnailUrl, `/api/images/${imgId}/thumbnail`);
    assert.equal(weekHist.postMarkers[0].imageCount, 3);
    assert.equal(weekHist.postMarkers[1].postId, 9003);

    // Month window includes all 3 posts sorted chronologically
    const monthHist = getCivitaiModelPerformanceHistory('8888', 'month', nowMs);
    assert.equal(monthHist.postMarkers.length, 3);
    assert.deepEqual(
      monthHist.postMarkers.map((p) => p.postId),
      [9002, 9001, 9003]
    );

    // Verify true time-scaled layout: Dec 20 -> Dec 23 gap is 3x Dec 19 -> Dec 20, and close Dec 21 posts cluster
    const { buildTimeScaledChartLayout } = await import(
      '../src/components/civitai/analytics/civitaiModelChartScale.ts'
    );
    const layout = buildTimeScaledChartLayout({
      buckets: weekHist.buckets,
      postMarkers: weekHist.postMarkers,
      period: 'week',
      padLeft: 46,
      plotW: 500,
    });
    const [pt19, pt20, pt23] = layout.bucketPoints;
    const step1Day = pt20.x - pt19.x;
    const gap3Days = pt23.x - pt20.x;
    assert.ok(Math.abs(gap3Days / step1Day - 3) < 0.05);
    assert.equal(layout.postClusters.length, 1);
    assert.equal(layout.postClusters[0].posts.length, 2);
    assert.ok(layout.postClusters[0].x > pt20.x && layout.postClusters[0].x < pt23.x);
  });
});
