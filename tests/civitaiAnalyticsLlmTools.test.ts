import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let toolsSvc: typeof import('../src/server/services/civitai/analytics/civitaiAnalyticsLlmTools.ts');
let timeSvc: typeof import('../src/server/services/civitai/analytics/civitaiAnalyticsTimeContext.ts');
let briefSvc: typeof import('../src/server/services/civitai/analytics/civitaiAnalyticsBriefService.ts');

before(async () => {
  ctx = await initTempDb('couchy-analytics-llm-tools-test');
  toolsSvc = await import('../src/server/services/civitai/analytics/civitaiAnalyticsLlmTools.ts');
  timeSvc = await import('../src/server/services/civitai/analytics/civitaiAnalyticsTimeContext.ts');
  briefSvc = await import('../src/server/services/civitai/analytics/civitaiAnalyticsBriefService.ts');

  const db = ctx.db;

  // Seed characters, images, metadata, visual tags, and models
  const miraCharId = Number(
    db.prepare(`INSERT INTO characters (name, notes) VALUES ('Mira', 'Test char')`).run().lastInsertRowid
  );
  const claraCharId = Number(
    db.prepare(`INSERT INTO characters (name, notes) VALUES ('Clara', 'Other char')`).run().lastInsertRowid
  );

  const miraImgId = Number(
    db
      .prepare(
        `INSERT INTO images (content_hash, relative_path, filename, file_size, file_mtime)
         VALUES ('hash_mira_1', 'mira/01.png', '01.png', 1000, '2026-12-17 16:00:00')`
      )
      .run().lastInsertRowid
  );
  db.prepare(
    `INSERT INTO image_metadata (image_id, positive_prompt)
     VALUES (?, 'candid coffee shop portrait of Mira in warm morning light')`
  ).run(miraImgId);
  db.prepare(
    `INSERT INTO image_characters (image_id, image_content_hash, character_id, status)
     VALUES (?, 'hash_mira_1', ?, 'confirmed')`
  ).run(miraImgId, miraCharId);
  db.prepare(
    `INSERT INTO image_visual_tags (image_content_hash, tag, confidence)
     VALUES ('hash_mira_1', '1girl', 0.95), ('hash_mira_1', 'cafe', 0.82)`
  ).run();

  const claraModelId = Number(
    db
      .prepare(
        `INSERT INTO models (name, filename, model_type, civitai_id, civitai_version_id, base_model)
         VALUES ('Clara Flux LoRA', 'clara_flux.safetensors', 'lora', '55001', '66001', 'Flux.1 D')`
      )
      .run().lastInsertRowid
  );
  db.prepare(
    `INSERT INTO character_loras (character_id, model_id, lora_name)
     VALUES (?, ?, 'clara_flux.safetensors')`
  ).run(claraCharId, claraModelId);

  // Older Clara showcase post in civitai_account_posts
  db.prepare(
    `INSERT INTO civitai_account_posts
       (civitai_post_id, username, domain, primary_image_id, published_url, image_count,
        reaction_count, heart_count, like_count, comment_count, comments_json,
        model_version_ids_json, post_created_at, stats_synced_at)
     VALUES (100001, 'creator', 'civitai.com', 9001, 'https://civitai.com/posts/100001', 4,
             40, 25, 15, 2, '[{"username":"fan1","content":"Great lighting!","createdAt":"2026-12-10T18:00:00Z"}]',
             '["66001"]', '2026-12-10T17:00:00Z', '2026-12-17T18:00:00Z')`
  ).run();
  db.prepare(
    `INSERT INTO civitai_post_metric_snapshots
       (civitai_post_id, captured_at, domain, image_count, reaction_count, comment_count)
     VALUES (100001, '2026-12-11T12:00:00Z', 'civitai.com', 4, 20, 1),
            (100001, '2026-12-17T12:00:00Z', 'civitai.com', 4, 40, 2)`
  ).run();

  // Brand-new 5-image Mira post published THIS MORNING (2026-12-17 09:00 PST = 17:00 UTC)
  // present in image_civitai_drafts but NOT YET synced into civitai_account_posts
  db.prepare(
    `INSERT INTO image_civitai_drafts
       (image_id, image_content_hash, civitai_post_id, draft_url, published_url, title,
        status, post_images_json, reaction_count, created_at)
     VALUES (?, 'hash_mira_1', 200002, 'https://civitai.com/posts/200002/edit',
             'https://civitai.com/posts/200002', 'Mira Morning Coffee Set',
             'published', '[1,2,3,4,5]', 0, '2026-12-17 17:00:00')`
  ).run(miraImgId);

  // Model & portfolio telemetry snapshots
  db.prepare(
    `INSERT INTO civitai_model_metric_snapshots
       (civitai_model_id, captured_at, download_count, thumbs_up_count, collected_count, generation_count)
     VALUES ('55001', '2026-12-01T12:00:00Z', 100, 5, 10, 20),
            ('55001', '2026-12-17T12:00:00Z', 240, 14, 30, 85)`
  ).run();
  db.prepare(
    `INSERT INTO civitai_model_version_metric_snapshots
       (civitai_model_id, civitai_version_id, version_name, base_model, captured_at, download_count, thumbs_up_count)
     VALUES ('55001', '66001', 'v1.0', 'Flux.1 D', '2026-12-17T12:00:00Z', 240, 14)`
  ).run();
  db.prepare(
    `INSERT INTO civitai_buzz_compensation_daily (comp_date, civitai_version_id, model_name, version_name, total_buzz)
     VALUES ('2026-12-15', '66001', 'Clara Flux LoRA', 'v1.0', 75)`
  ).run();
  db.prepare(
    `INSERT INTO civitai_creator_metric_snapshots (captured_at, follower_count, download_count, generation_count, thumbs_up_count)
     VALUES ('2026-12-10T18:00:00Z', 50, 500, 100, 30),
            ('2026-12-17T18:00:00Z', 62, 640, 165, 39)`
  ).run();
  db.prepare(
    `INSERT INTO civitai_buzz_report_buckets (bucket_date, window_type, account_type, gained_buzz, spent_buzz)
     VALUES ('2026-12-15', 'day', 'yellow', 120, 20)`
  ).run();
});

after(() => {
  ctx?.cleanup();
});

describe('Civitai Insights DB lookup tools & time context', () => {
  it('anchors local date accurately across UTC midnight boundaries', () => {
    // 2026-12-18T00:56:00Z is still Thursday 2026-12-17 16:56 in America/Los_Angeles
    const anchor = timeSvc.buildTimeContextAnchor('2026-12-18T00:56:00Z', 'America/Los_Angeles');
    assert.equal(anchor.localDateYmd, '2026-12-17');
    assert.equal(anchor.yesterdayDateYmd, '2026-12-16');
    assert.ok(anchor.anchorLine.includes('2026-12-17'));
    assert.ok(anchor.anchorLine.includes('America/Los_Angeles'));
  });

  it('search_posts finds freshly published local drafts by character and today date', () => {
    const res = toolsSvc.executeInsightsLlmTool(
      'search_posts',
      JSON.stringify({
        character: 'Mira',
        dateFrom: '2026-12-17',
        dateTo: '2026-12-17',
        minImages: 5,
      }),
      { nowIso: '2026-12-18T00:56:00Z', timeZone: 'America/Los_Angeles' }
    ) as any;

    assert.equal(res.totalMatching, 1);
    assert.equal(res.posts[0].postId, 200002);
    assert.equal(res.posts[0].title, 'Mira Morning Coffee Set');
    assert.equal(res.posts[0].imageCount, 5);
    assert.equal(res.posts[0].source, 'local_published_draft');
    assert.equal(res.posts[0].statsSyncedAt, null);
    assert.deepEqual(res.posts[0].characterNames, ['Mira']);
  });

  it('get_post_details returns tags, prompt snippets, comments, and snapshots', () => {
    const miraDetails = toolsSvc.executeInsightsLlmTool(
      'get_post_details',
      JSON.stringify({ postId: 200002 }),
      { nowIso: '2026-12-18T00:56:00Z', timeZone: 'America/Los_Angeles' }
    ) as any;
    assert.equal(miraDetails.postId, 200002);
    assert.ok(miraDetails.visualTags.includes('cafe'));
    assert.ok(miraDetails.promptSnippets[0].includes('coffee shop portrait'));

    const claraDetails = toolsSvc.executeInsightsLlmTool(
      'get_post_details',
      JSON.stringify({ postId: 100001 }),
      { nowIso: '2026-12-18T00:56:00Z', timeZone: 'America/Los_Angeles' }
    ) as any;
    assert.equal(claraDetails.reactions.total, 40);
    assert.equal(claraDetails.comments.length, 1);
    assert.equal(claraDetails.metricSnapshots.length, 2);
    assert.deepEqual(claraDetails.characterNames, ['Clara']);
  });

  it('get_model_history and get_portfolio_period return grounded deltas', () => {
    const modelRes = toolsSvc.executeInsightsLlmTool(
      'get_model_history',
      JSON.stringify({ modelQuery: 'Clara', days: 30 }),
      { nowIso: '2026-12-18T00:56:00Z', timeZone: 'America/Los_Angeles' }
    ) as any;
    assert.equal(modelRes.civitaiModelId, '55001');
    assert.equal(modelRes.totals.downloads, 240);
    assert.equal(modelRes.windowDeltas.downloadsDelta, 140);
    assert.equal(modelRes.windowDeltas.buzzCompEarnedBuzz, 75);

    const periodRes = toolsSvc.executeInsightsLlmTool(
      'get_portfolio_period',
      JSON.stringify({ dateFrom: '2026-12-10', dateTo: '2026-12-17' }),
      { nowIso: '2026-12-18T00:56:00Z', timeZone: 'America/Los_Angeles' }
    ) as any;
    assert.equal(periodRes.postsSummary.postCount, 2);
    assert.equal(periodRes.creatorDeltas.followersDelta, 12);
    assert.equal(periodRes.buzz.buzzCompEarnedBuzz, 75);
    assert.equal(periodRes.buzz.buzzGainedBuzz, 120);
  });

  it('runs multi-round tool calls in askCivitaiAnalyticsBriefFollowup and falls back on HTTP 400', async () => {
    const onlineStatus = async () => ({
      online: true,
      selectedModel: 'qwen3.6-35b-a3b',
      baseUrl: 'http://127.0.0.1:1234',
      error: null,
    });

    const created = await briefSvc.generateCivitaiAnalyticsBrief({
      windowDays: 30,
      timeZone: 'America/Los_Angeles',
      deps: {
        statusFn: onlineStatus,
        nowIso: '2026-12-18T00:56:00Z',
        chatCompletionFn: async () => ({
          modelUsed: 'qwen3.6-35b-a3b',
          content: JSON.stringify({
            headline: 'Clara LoRA leads downloads',
            summary: 'Solid steady performance.',
            findings: [],
            recommendations: [],
            caveats: [],
          }),
        }),
      },
    });

    // 1. Multi-turn tool calling: LLM asks for search_posts -> receives Mira post -> answers
    let callCount = 0;
    const afterToolAnswer = await briefSvc.askCivitaiAnalyticsBriefFollowup({
      briefId: created.id,
      question: 'Look at the photo set I posted for Mira today — why did it get 0 reactions?',
      timeZone: 'America/Los_Angeles',
      deps: {
        statusFn: onlineStatus,
        nowIso: '2026-12-18T00:56:00Z',
        chatWithToolsFn: async (req) => {
          callCount += 1;
          if (callCount === 1) {
            assert.ok(Array.isArray(req.tools) && req.tools.length === 5);
            assert.ok(String(req.messages[0].content).includes('2026-12-17'));
            return {
              modelUsed: 'qwen3.6-35b-a3b',
              content: '',
              toolCalls: [
                {
                  id: 'tc_1',
                  name: 'search_posts',
                  argumentsJson: JSON.stringify({
                    character: 'Mira',
                    dateFrom: '2026-12-17',
                    dateTo: '2026-12-17',
                  }),
                },
              ],
            };
          }
          const toolMsg = req.messages.find((m) => m.role === 'tool');
          assert.ok(toolMsg);
          const payload = JSON.parse(String(toolMsg.content));
          assert.equal(payload.posts[0].postId, 200002);
          return {
            modelUsed: 'qwen3.6-35b-a3b',
            content:
              'Your 5-image "Mira Morning Coffee Set" (Post #200002) was published today and its Civitai stats have not synced yet.',
            toolCalls: [],
          };
        },
      },
    });

    assert.equal(callCount, 2);
    assert.ok(afterToolAnswer.followups[0].answer.includes('200002'));

    // 2. Fallback when a local model rejects tools with HTTP 400
    let fallbackCalls = 0;
    const afterFallback = await briefSvc.askCivitaiAnalyticsBriefFollowup({
      briefId: created.id,
      question: 'Quick summary of followers?',
      timeZone: 'America/Los_Angeles',
      deps: {
        statusFn: onlineStatus,
        nowIso: '2026-12-18T00:56:00Z',
        chatWithToolsFn: async (req) => {
          fallbackCalls += 1;
          if (req.tools && req.tools.length > 0) {
            const err: any = new Error('Local LLM returned HTTP 400: tools unsupported');
            err.httpStatus = 400;
            throw err;
          }
          return {
            modelUsed: 'legacy-local-model',
            content: 'Followers rose cleanly in this digest.',
            toolCalls: [],
          };
        },
      },
    });

    assert.equal(fallbackCalls, 2);
    assert.equal(afterFallback.followups[1].answer, 'Followers rose cleanly in this digest.');
  });
});
