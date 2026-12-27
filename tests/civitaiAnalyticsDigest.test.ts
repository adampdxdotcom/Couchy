import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let digestSvc: typeof import('../src/server/services/civitai/analytics/civitaiAnalyticsDigestService.ts');
let dbMod: typeof import('../src/server/db.ts');

before(async () => {
  ctx = await initTempDb('couchy-analytics-digest-test');
  digestSvc = await import('../src/server/services/civitai/analytics/civitaiAnalyticsDigestService.ts');
  dbMod = await import('../src/server/db.ts');
});

after(() => {
  ctx?.cleanup();
});

describe('Civitai deterministic analytics digest (Phase 2A)', () => {
  it('returns clean empty structure on a brand-new database without throwing', () => {
    const empty = digestSvc.buildCivitaiAnalyticsDigest({
      windowDays: 30,
      nowIso: '2026-12-13T12:00:00.000Z',
    });

    assert.equal(empty.windowDays, 30);
    assert.equal(empty.modelIdFilter, null);
    assert.equal(empty.dataCoverage.historyDays, 0);
    assert.equal(empty.dataCoverage.viewsActive, false);
    assert.equal(empty.portfolio.followers, null);
    assert.equal(empty.portfolio.buzzCompWindow, 0);
    assert.deepEqual(empty.models, []);
    assert.deepEqual(empty.topPosts, []);
    assert.deepEqual(empty.tagCorrelations, []);
    assert.equal(empty.postToDownloadLift.sampleCount, 0);
    assert.equal(empty.postToDownloadLift.avgLiftPercent, null);
  });

  it('computes portfolio deltas, model stickiness, tag correlations, view engagement, 48h download lift, and model scoping', () => {
    const { db } = dbMod;
    const nowIso = '2026-12-13T12:00:00.000Z';

    // 1. Creator profile, score, earn potential, and Buzz flow
    db.prepare(
      `INSERT INTO civitai_creator_metric_snapshots (captured_at, follower_count, download_count, generation_count, upload_count)
       VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)`
    ).run(
      '2026-11-10T12:00:00.000Z', 100, 1000, 4000, 2,
      '2026-12-13T10:00:00.000Z', 145, 1600, 6200, 2
    );

    db.prepare(
      `INSERT INTO civitai_creator_score_snapshots (captured_at, total_score, achieved_count)
       VALUES (?, ?, ?), (?, ?, ?)`
    ).run(
      '2026-11-10T12:00:00.000Z', 7000, 5,
      '2026-12-13T10:00:00.000Z', 8420, 7
    );

    db.prepare(
      `INSERT INTO civitai_earn_potential_snapshots (captured_at, users_30d, jobs_30d, avg_job_cost, creator_comp_30d, tips_30d, total_30d)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run('2026-12-13T10:00:00.000Z', 148, 2450, 6.543, 1200, 180, 1380);

    db.prepare(
      `INSERT INTO civitai_buzz_report_buckets (bucket_date, window_type, account_type, gained_buzz, spent_buzz)
       VALUES ('2026-12-10', 'day', 'yellow', 420, 50), ('2026-12-12', 'day', 'yellow', 380, 30)`
    ).run();

    // 2. Local model metadata + comments
    db.prepare(
      `INSERT INTO models (name, filename, model_type, civitai_id, civitai_version_id, civitai_comments_json)
       VALUES (?, ?, 'lora', ?, ?, ?), (?, ?, 'lora', ?, ?, ?)`
    ).run(
      'Donna Flux LoRA', 'donna_v1.safetensors', '9001', '90011',
      JSON.stringify([
        { username: 'fan_one', createdAt: '2026-12-12T18:00:00.000Z', content: '<p>Great likeness on <b>Flux</b>!</p>' },
      ]),
      'Nova Flux LoRA', 'nova_v1.safetensors', '9002', '90021',
      null
    );

    // 3. Model snapshots spanning before & 48h after a post on 2026-12-08T12:00:00Z
    // Pre-post baseline (Dec 4 -> Dec 8, 4 days): 100 -> 140 => 10 downloads/day
    // Post-48h window (Dec 8 -> Dec 10, 2 days): 140 -> 200 => 30 downloads/day (+200% lift!)
    // Latest (Dec 13): 250 downloads, 25 thumbsUp (10%), 50 collects (20%), 1000 gens (4.0x)
    const modelSnapStmt = db.prepare(
      `INSERT INTO civitai_model_metric_snapshots
         (civitai_model_id, captured_at, download_count, thumbs_up_count, collected_count, generation_count, tipped_amount_count, photo_reaction_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    modelSnapStmt.run('9001', '2026-11-10T12:00:00.000Z', 50, 5, 10, 150, 0, 10);
    modelSnapStmt.run('9001', '2026-12-04T12:00:00.000Z', 100, 10, 20, 400, 0, 20);
    modelSnapStmt.run('9001', '2026-12-08T12:00:00.000Z', 140, 14, 28, 560, 0, 28);
    modelSnapStmt.run('9001', '2026-12-10T12:00:00.000Z', 200, 20, 40, 800, 50, 55);
    modelSnapStmt.run('9001', '2026-12-13T10:00:00.000Z', 250, 25, 50, 1000, 100, 70);

    modelSnapStmt.run('9002', '2026-11-10T12:00:00.000Z', 80, 4, 8, 160, 0, 5);
    modelSnapStmt.run('9002', '2026-12-13T10:00:00.000Z', 120, 6, 12, 240, 0, 15);

    // Per-version snapshots + Buzz compensation
    db.prepare(
      `INSERT INTO civitai_model_version_metric_snapshots
         (civitai_model_id, civitai_version_id, version_name, base_model, captured_at, download_count, thumbs_up_count)
       VALUES
         ('9001', '90011', 'v1.0', 'Flux.1 D', '2026-11-10T12:00:00.000Z', 50, 5),
         ('9001', '90011', 'v1.0', 'Flux.1 D', '2026-12-13T10:00:00.000Z', 250, 25),
         ('9002', '90021', 'v1.0', 'Illustrious', '2026-12-13T10:00:00.000Z', 120, 6)`
    ).run();

    db.prepare(
      `INSERT INTO civitai_buzz_compensation_daily (comp_date, civitai_version_id, account_type, source, model_name, total_buzz)
       VALUES
         ('2026-12-11', '90011', 'yellow', 'compensation', 'Donna Flux LoRA', 350),
         ('2026-12-12', '90011', 'yellow', 'compensation', 'Donna Flux LoRA', 150),
         ('2026-12-12', '90021', 'yellow', 'compensation', 'Nova Flux LoRA', 100)`
    ).run();

    // 4. Local images, drafts, visual tags, published posts, and view engagement snapshots
    const imgStmt = db.prepare(
      `INSERT INTO images (content_hash, relative_path, filename, file_size, file_mtime)
       VALUES (?, ?, ?, 1024, '2026-12-08T10:00:00.000Z')`
    );
    const img1 = Number(imgStmt.run('hash_a', 'a.png', 'a.png').lastInsertRowid);
    const img2 = Number(imgStmt.run('hash_b', 'b.png', 'b.png').lastInsertRowid);
    const img3 = Number(imgStmt.run('hash_c', 'c.png', 'c.png').lastInsertRowid);

    const draftStmt = db.prepare(
      `INSERT INTO image_civitai_drafts (image_id, image_content_hash, civitai_post_id, draft_url, title, model_version_id, status)
       VALUES (?, ?, ?, ?, ?, ?, 'published')`
    );
    draftStmt.run(img1, 'hash_a', 5001, 'https://civitai.com/posts/5001', 'Donna Beach Set', 90011);
    draftStmt.run(img2, 'hash_b', 5002, 'https://civitai.com/posts/5002', 'Donna Evening Set', 90011);
    draftStmt.run(img3, 'hash_c', 5003, 'https://civitai.red/posts/5003', 'Nova Studio Portrait', 90021);

    const tagStmt = db.prepare(
      `INSERT INTO image_visual_tags (image_content_hash, image_id, tag, confidence)
       VALUES (?, ?, ?, ?)`
    );
    // 'outdoor' appears on post 5001 (60) and 5002 (40) => avg 50
    // 'portrait' appears on post 5002 (40) and 5003 (10) => avg 25
    // 'rare_tag' appears on only 1 post => filtered out (< 2 posts)
    tagStmt.run('hash_a', img1, 'outdoor', 0.92);
    tagStmt.run('hash_a', img1, 'rare_tag', 0.88);
    tagStmt.run('hash_b', img2, 'outdoor', 0.85);
    tagStmt.run('hash_b', img2, 'portrait', 0.81);
    tagStmt.run('hash_c', img3, 'portrait', 0.90);

    const postStmt = db.prepare(
      `INSERT INTO civitai_account_posts
         (civitai_post_id, username, domain, primary_image_id, published_url, image_count,
          reaction_count, heart_count, like_count, comment_count, model_version_ids_json, comments_json, post_created_at)
       VALUES (?, 'creator', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    postStmt.run(
      5001, 'civitai.com', 777001, 'https://civitai.com/posts/5001', 4,
      60, 40, 20, 5, JSON.stringify([90011]),
      JSON.stringify([{ username: 'viewer_x', createdAt: '2026-12-09T09:00:00.000Z', content: 'Love the lighting!' }]),
      '2026-12-08T12:00:00.000Z'
    );
    postStmt.run(
      5002, 'civitai.com', 777002, 'https://civitai.com/posts/5002', 1,
      40, 30, 10, 2, JSON.stringify([90011]), null,
      '2026-12-10T15:00:00.000Z'
    );
    postStmt.run(
      5003, 'civitai.red', 777003, 'https://civitai.red/posts/5003', 1,
      10, 7, 3, 1, JSON.stringify([90021]), null,
      '2026-12-11T15:00:00.000Z'
    );

    db.prepare(
      `INSERT INTO civitai_engagement_snapshots (entity_type, entity_id, captured_at, views_7d, views_30d, views_all, reactions_all)
       VALUES ('image', 777001, '2026-12-13T10:00:00.000Z', 400, 900, 1200, 60)`
    ).run();

    // Run full portfolio digest
    const digest = digestSvc.buildCivitaiAnalyticsDigest({ windowDays: 30, nowIso });

    // Portfolio assertions
    assert.equal(digest.dataCoverage.viewsActive, true);
    assert.equal(digest.portfolio.followers, 145);
    assert.equal(digest.portfolio.followersDelta, 45);
    assert.equal(digest.portfolio.downloads, 1600);
    assert.equal(digest.portfolio.downloadsDelta, 600);
    assert.equal(digest.portfolio.creatorScore, 8420);
    assert.equal(digest.portfolio.creatorScoreDelta, 1420);
    assert.equal(digest.portfolio.users30d, 148);
    assert.equal(digest.portfolio.jobs30d, 2450);
    assert.equal(digest.portfolio.avgJobCost, 6.54);
    assert.equal(digest.portfolio.buzzCompWindow, 600);
    assert.equal(digest.portfolio.buzzGainedWindow, 800);
    assert.equal(digest.portfolio.buzzSpentWindow, 80);

    // Model stickiness assertions
    assert.equal(digest.models.length, 2);
    const donna = digest.models[0];
    assert.equal(donna.civitaiModelId, '9001');
    assert.equal(donna.name, 'Donna Flux LoRA');
    assert.equal(donna.downloadsTotal, 250);
    assert.equal(donna.downloadsDelta, 200);
    assert.equal(donna.thumbsUpRate, 0.1);
    assert.equal(donna.collectRate, 0.2);
    assert.equal(donna.genPerDownload, 4);
    assert.equal(donna.buzzCompWindow, 500);
    assert.equal(donna.versions.length, 1);
    assert.equal(donna.versions[0].versionId, '90011');
    assert.equal(donna.versions[0].buzzCompWindow, 500);

    // Top posts & view engagement rate (60 / 1200 = 0.05) + per-image normalization (60 / 4 = 15)
    assert.equal(digest.topPosts.length, 3);
    assert.equal(digest.topPosts[0].postId, 5001);
    assert.equal(digest.topPosts[0].title, 'Donna Beach Set');
    assert.equal(digest.topPosts[0].reactionsPerImage, 15);
    assert.equal(digest.topPosts[0].viewsAll, 1200);
    assert.equal(digest.topPosts[0].engagementRate, 0.05);

    // Visual tag correlations normalized per-image ('outdoor' = avg(15, 40) = 27.5/img, 'portrait' = avg(40, 10) = 25/img)
    assert.deepEqual(
      digest.tagCorrelations.map((t) => t.tag),
      ['outdoor', 'portrait']
    );
    assert.equal(digest.tagCorrelations[0].avgReactions, 50);
    assert.equal(digest.tagCorrelations[0].avgReactionsPerImage, 27.5);
    assert.equal(digest.tagCorrelations[1].avgReactionsPerImage, 25);
    assert.ok(digest.tagCorrelations[0].baselineMultiple > digest.tagCorrelations[1].baselineMultiple);

    // Format breakdown (.com vs .red, multi vs single, normalized per-image)
    const comGroup = digest.formatBreakdown.byDomain.find((g) => g.key === 'civitai.com');
    const redGroup = digest.formatBreakdown.byDomain.find((g) => g.key === 'civitai.red');
    assert.equal(comGroup?.postCount, 2);
    assert.equal(comGroup?.avgReactions, 50);
    assert.equal(comGroup?.avgReactionsPerImage, 27.5);
    assert.equal(redGroup?.postCount, 1);
    assert.equal(redGroup?.avgReactionsPerImage, 10);

    const multiGroup = digest.formatBreakdown.byStackType.find((g) => g.key === 'multi');
    assert.equal(multiGroup?.postCount, 1);
    assert.equal(multiGroup?.avgReactions, 60);
    assert.equal(multiGroup?.avgReactionsPerImage, 15);

    // 48h Photo -> Model Download Lift (+200% lift on mature model 9001, 0 launch-decay exclusions)
    assert.equal(digest.postToDownloadLift.sampleCount, 1);
    assert.equal(digest.postToDownloadLift.excludedLaunchDecayCount, 0);
    assert.equal(digest.postToDownloadLift.avgLiftPercent, 200);
    assert.equal(digest.postToDownloadLift.events[0].postId, 5001);
    assert.equal(digest.postToDownloadLift.events[0].baselineDailyDownloads, 10);
    assert.equal(digest.postToDownloadLift.events[0].post48hDailyDownloads, 30);
    assert.equal(digest.postToDownloadLift.events[0].liftPercent, 200);

    // Launch-decay guard & local-only model (0 on-site gens -> genPerDownload = null)
    db.prepare(
      `INSERT INTO models (name, filename, model_type, base_model, civitai_id, civitai_version_id)
       VALUES ('Fresh Krea LoRA', 'fresh.safetensors', 'lora', 'Flux.2 Krea', '9003', '90031')`
    ).run();
    modelSnapStmt.run('9003', '2026-12-08T12:00:00.000Z', 5, 1, 1, 0, 0, 0);
    modelSnapStmt.run('9003', '2026-12-10T12:00:00.000Z', 85, 4, 8, 0, 0, 10); // 40/day launch spike
    modelSnapStmt.run('9003', '2026-12-12T12:00:00.000Z', 95, 5, 10, 0, 0, 15); // 5/day natural decay
    postStmt.run(
      5004, 'civitai.com', 777004, 'https://civitai.com/posts/5004', 6,
      30, 20, 10, 0, JSON.stringify([90031]), null,
      '2026-12-10T12:00:00.000Z'
    );

    const withFresh = digestSvc.buildCivitaiAnalyticsDigest({ windowDays: 30, nowIso });
    const freshModel = withFresh.models.find((m) => m.civitaiModelId === '9003');
    assert.equal(freshModel?.baseModel, 'Flux.2 Krea');
    assert.equal(freshModel?.genPerDownload, null);
    assert.equal(withFresh.dataCoverage.modelsWithOnSiteGens, 2);
    // Fresh launch post (day 2 of launch) is excluded rather than dragging avgLiftPercent negative
    assert.equal(withFresh.postToDownloadLift.excludedLaunchDecayCount, 1);
    assert.equal(withFresh.postToDownloadLift.avgLiftPercent, 200);
    // Showcase detection (not in image_civitai_drafts + multi-image + linked to model 9003)
    const showcasePost = withFresh.topPosts.find((p) => p.postId === 5004);
    assert.equal(showcasePost?.isModelShowcase, true);
    assert.equal(showcasePost?.reactionsPerImage, 5);

    // Recent comments (HTML stripped & newest first)
    assert.equal(digest.recentComments.length, 2);
    assert.equal(digest.recentComments[0].entityType, 'model');
    assert.equal(digest.recentComments[0].excerpt, 'Great likeness on Flux!');
    assert.equal(digest.recentComments[1].entityType, 'post');
    assert.equal(digest.recentComments[1].excerpt, 'Love the lighting!');

    // Scoped digest via modelIdFilter
    const scoped = digestSvc.buildCivitaiAnalyticsDigest({
      windowDays: 30,
      modelIdFilter: '9002',
      nowIso,
    });
    assert.equal(scoped.modelIdFilter, '9002');
    assert.equal(scoped.models.length, 1);
    assert.equal(scoped.models[0].civitaiModelId, '9002');
    assert.equal(scoped.topPosts.length, 1);
    assert.equal(scoped.topPosts[0].postId, 5003);

    // Unavailable 0/0 earnPotential alongside active Buzz comp normalizes to null (not misleading 0)
    db.prepare(
      `INSERT INTO civitai_earn_potential_snapshots (captured_at, users_30d, jobs_30d, avg_job_cost, creator_comp_30d, tips_30d, total_30d)
       VALUES (?, 0, 0, 0, 0, 0, 0)`
    ).run('2026-12-13T11:30:00.000Z');
    const withEmptyEarn = digestSvc.buildCivitaiAnalyticsDigest({ windowDays: 30, nowIso });
    assert.equal(withEmptyEarn.portfolio.buzzCompWindow, 600);
    assert.equal(withEmptyEarn.portfolio.users30d, null);
    assert.equal(withEmptyEarn.portfolio.jobs30d, null);
    assert.equal(withEmptyEarn.portfolio.avgJobCost, null);
  });
});
