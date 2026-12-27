import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let CIVITAI_STATS_REFRESH_INTERVAL_MS: number;
let DEFAULT_POST_STATS_MIN_INTERVAL_MS: number;
let syncAllCivitaiShareActivity: typeof import('../src/server/services/civitai/sync/civitaiActivitySyncService.ts').syncAllCivitaiShareActivity;
let listUnseenCivitaiActivity: typeof import('../src/server/services/civitai/sync/civitaiActivitySyncService.ts').listUnseenCivitaiActivity;
let markCivitaiActivitySeenForImage: typeof import('../src/server/services/civitai/sync/civitaiActivitySyncService.ts').markCivitaiActivitySeenForImage;
let markCivitaiAccountPostSeen: typeof import('../src/server/services/civitai/sync/civitaiActivitySyncService.ts').markCivitaiAccountPostSeen;
let markAllCivitaiActivitySeen: typeof import('../src/server/services/civitai/sync/civitaiActivitySyncService.ts').markAllCivitaiActivitySeen;
let stopCivitaiActivityScheduler: typeof import('../src/server/services/civitai/sync/civitaiActivitySyncService.ts').stopCivitaiActivityScheduler;
let CivitaiMcpClient: typeof import('../src/server/services/civitai/core/civitaiMcpClient.ts').CivitaiMcpClient;
let syncDailyCivitaiProfileIfDue: typeof import('../src/server/services/civitai/profile/civitaiUserProfileService.ts').syncDailyCivitaiProfileIfDue;
let clearCivitaiUserProfileCache: typeof import('../src/server/services/civitai/profile/civitaiUserProfileService.ts').clearCivitaiUserProfileCache;
let getCivitaiUploadedModelsPerformance: typeof import('../src/server/services/civitai/models/civitaiModelPerformanceService.ts').getCivitaiUploadedModelsPerformance;
let readEligibleCharacterCivitaiStats: typeof import('../src/server/services/civitai/profile/civitaiEligibleCharacterStats.ts').readEligibleCharacterCivitaiStats;

function insertTestImage(filename: string, hash: string): number {
  const res = ctx.db
    .prepare(
      `INSERT INTO images (filename, relative_path, content_hash, width, height, file_size, file_mtime, format, is_missing)
       VALUES (?, ?, ?, 1024, 1024, 100000, ?, 'png', 0)`
    )
    .run(filename, filename, hash, Date.now());
  return Number(res.lastInsertRowid);
}

describe('Civitai Notifications Sync & 1-Minute Stats Cadence', () => {
  before(async () => {
    ctx = await initTempDb('civitai-notifications-sync');
    ({
      CIVITAI_STATS_REFRESH_INTERVAL_MS,
      DEFAULT_POST_STATS_MIN_INTERVAL_MS,
      syncAllCivitaiShareActivity,
      listUnseenCivitaiActivity,
      markCivitaiActivitySeenForImage,
      markCivitaiAccountPostSeen,
      markAllCivitaiActivitySeen,
      stopCivitaiActivityScheduler,
    } = await import('../src/server/services/civitai/sync/civitaiActivitySyncService.ts'));
    ({ CivitaiMcpClient } = await import('../src/server/services/civitai/core/civitaiMcpClient.ts'));
    ({ syncDailyCivitaiProfileIfDue, clearCivitaiUserProfileCache } = await import(
      '../src/server/services/civitai/profile/civitaiUserProfileService.ts'
    ));
    ({ getCivitaiUploadedModelsPerformance } = await import(
      '../src/server/services/civitai/models/civitaiModelPerformanceService.ts'
    ));
    ({ readEligibleCharacterCivitaiStats } = await import(
      '../src/server/services/civitai/profile/civitaiEligibleCharacterStats.ts'
    ));
  });

  after(() => {
    stopCivitaiActivityScheduler();
    ctx.cleanup();
  });

  it('uses a 1-minute scheduler interval with a shorter per-post cooldown to prevent alternating tick skips', () => {
    assert.equal(CIVITAI_STATS_REFRESH_INTERVAL_MS, 60_000);
    assert.ok(
      DEFAULT_POST_STATS_MIN_INTERVAL_MS < CIVITAI_STATS_REFRESH_INTERVAL_MS,
      'Per-post cooldown must be strictly less than 60s scheduler interval'
    );
  });

  it('aborts hung Civitai MCP requests cleanly on timeout', async () => {
    const hangingFetch: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });

    const client = new CivitaiMcpClient('test-key', {
      fetchFn: hangingFetch,
      timeoutMs: 40,
    });

    await assert.rejects(
      () => client.initialize(),
      /timed out/i
    );
  });

  it('checks civitai.red for incomplete multi-image posts, skips redundant MCP comment calls when count is unchanged, and marks sibling stack rows seen together', async () => {
    const img1 = insertTestImage('stack_a.png', 'hash_stack_a');
    const img2 = insertTestImage('stack_b.png', 'hash_stack_b');

    ctx.db
      .prepare(
        `INSERT INTO image_civitai_drafts
          (image_id, image_content_hash, civitai_post_id, draft_url, title, upload_mode)
         VALUES
          (?, 'hash_stack_a', 990101, 'https://civitai.com/posts/990101/edit', 'Stack Post', 'original_png'),
          (?, 'hash_stack_b', 990101, 'https://civitai.com/posts/990101/edit', 'Stack Post', 'original_png')`
      )
      .run(img1, img2);

    let commentCalls = 0;
    let currentComments = 1;
    let currentLikes = 3;

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      // civitai.com only returns 1 SFW frame while civitai.red has both frames with full stats
      if (url.includes('civitai.com/api/v1/images?postId=990101')) {
        return new Response(
          JSON.stringify({
            items: [{ id: 1001, index: 0, stats: { likeCount: 1, heartCount: 0, commentCount: 0 } }],
          }),
          { status: 200 }
        );
      }
      if (url.includes('civitai.red/api/v1/images?postId=990101')) {
        return new Response(
          JSON.stringify({
            items: [
              { id: 1001, index: 0, stats: { likeCount: currentLikes, heartCount: 1, commentCount: currentComments } },
              { id: 1002, index: 1, stats: { likeCount: 2, heartCount: 0, commentCount: 0 } },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    };

    const mockListComments = async () => {
      commentCalls += 1;
      return [
        {
          id: 500 + commentCalls,
          authorUsername: 'reviewer',
          authorAvatarUrl: null,
          content: 'Nice render!',
          createdAt: '2026-12-04T12:00:00Z',
          reactionCount: 1,
          heartCount: 1,
          parentCommentId: null,
          depth: 0,
          isPinned: false,
        },
      ];
    };

    // First sync discovers both frames on civitai.red and syncs initial comment thread
    const firstSync = await syncAllCivitaiShareActivity({
      minIntervalMs: 0,
      deps: { fetchFn: mockFetch, listCommentsFn: mockListComments },
    });
    assert.equal(firstSync.changedPosts, 1);
    assert.ok(commentCalls > 0);
    const callsAfterFirst = commentCalls;

    // Both stack images have unseen activity initially
    let unseen = listUnseenCivitaiActivity();
    assert.equal(unseen.length, 2);
    assert.equal(unseen[0].reactionCount, 6);

    // Second sync with only a new like (comment count unchanged) should NOT call MCP listComments again
    currentLikes = 4;
    const secondSync = await syncAllCivitaiShareActivity({
      minIntervalMs: 0,
      deps: { fetchFn: mockFetch, listCommentsFn: mockListComments },
    });
    assert.equal(secondSync.changedPosts, 1);
    assert.equal(commentCalls, callsAfterFirst, 'Unchanged commentCount must skip MCP comment fetch');

    // Third sync with a new comment DOES re-fetch MCP comments
    currentComments = 2;
    const thirdSync = await syncAllCivitaiShareActivity({
      minIntervalMs: 0,
      deps: { fetchFn: mockFetch, listCommentsFn: mockListComments },
    });
    assert.equal(thirdSync.changedPosts, 1);
    assert.ok(commentCalls > callsAfterFirst, 'Increased commentCount must re-fetch MCP comments');

    // Marking one image in the shared stack as seen clears unseen state for sibling rows of the same post
    const marked = markCivitaiActivitySeenForImage(img1);
    assert.equal(marked, true);
    unseen = listUnseenCivitaiActivity();
    assert.equal(unseen.length, 0);
  });

  it('tracks account-wide Civitai posts & updates matching local drafts via account feed only (zero ?postId calls)', async () => {
    let showcaseLikes = 6;
    let localPostLikes = 6;
    let postLevelComments = 0;
    const requestedUrls: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('username=maxBedroom') && url.includes('civitai.com')) {
        return new Response(
          JSON.stringify({
            items: [
              // Model upload showcase post (NOT in image_civitai_drafts)
              {
                id: 150483569,
                postId: 32735624,
                url: 'https://image.civitai.com/test/thumb.jpeg',
                createdAt: '2026-12-04T13:19:45.325Z',
                index: 0,
                stats: { likeCount: showcaseLikes, heartCount: 0, laughCount: 0, cryCount: 0, commentCount: 0 },
              },
              // Post already tracked in image_civitai_drafts (from earlier test, previously seen at R=7, C=2)
              {
                id: 1001,
                postId: 990101,
                url: 'https://image.civitai.com/test/local.jpeg',
                createdAt: '2026-12-04T12:00:00.000Z',
                index: 0,
                stats: { likeCount: localPostLikes, heartCount: 1, laughCount: 0, cryCount: 0, commentCount: 2 },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('username=maxBedroom') && url.includes('civitai.red')) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    };

    const mockListComments = async () =>
      Array.from({ length: postLevelComments }, (_, i) => ({
        id: 700 + i,
        authorUsername: 'fan',
        authorAvatarUrl: null,
        content: `Post comment ${i + 1}`,
        createdAt: '2026-12-04T13:30:00Z',
        reactionCount: 0,
        heartCount: 0,
        parentCommentId: null,
        depth: 0,
        isPinned: false,
      }));

    const deps = {
      fetchFn: mockFetch,
      listCommentsFn: mockListComments,
      whoAmIFn: async () => ({ username: 'maxBedroom' }),
    };

    // Initial baseline sync seeds existing historical posts as already seen (no flood) and makes 0 ?postId= calls
    const first = await syncAllCivitaiShareActivity({
      minIntervalMs: 0,
      includeAccountPosts: true,
      deps,
    });
    assert.equal(first.checkedAccountPosts, 2);
    assert.equal(first.checkedPosts, 1, 'Matching local draft must be updated from the account feed');
    assert.equal(
      requestedUrls.some((u) => u.includes('postId=')),
      false,
      '1-minute poll must not make per-draft ?postId= HTTP requests when account feed runs'
    );
    assert.equal(listUnseenCivitaiActivity().length, 0);

    // Liking the Model Upload showcase photo triggers an account_post notification (and does NOT duplicate 990101)
    showcaseLikes = 7;
    const second = await syncAllCivitaiShareActivity({
      minIntervalMs: 0,
      includeAccountPosts: true,
      deps,
    });
    assert.equal(second.changedAccountPosts, 1);

    let unseen = listUnseenCivitaiActivity();
    assert.equal(unseen.length, 1);
    assert.equal(unseen[0].source, 'account_post');
    assert.equal(unseen[0].imageId, null);
    assert.equal(unseen[0].civitaiPostId, 32735624);
    assert.equal(unseen[0].reactionCount, 7);
    assert.equal(unseen[0].newReactionCount, 1);

    // Marking the account post seen clears it
    assert.equal(markCivitaiAccountPostSeen(32735624), true);
    assert.equal(listUnseenCivitaiActivity().length, 0);

    // Liking the locally-shared draft post (990101) updates image_civitai_drafts directly via account feed
    localPostLikes = 7; // total reactions 7 -> 8
    const localLikeSync = await syncAllCivitaiShareActivity({
      minIntervalMs: 0,
      includeAccountPosts: true,
      deps,
    });
    assert.equal(localLikeSync.changedPosts, 1);
    unseen = listUnseenCivitaiActivity();
    assert.equal(unseen.length, 2, 'Both stack images for local post 990101 should show unseen');
    assert.ok(unseen.every((u) => u.source === 'local_share' && u.reactionCount === 8));
    assert.ok(markAllCivitaiActivitySeen() >= 1);
    assert.equal(listUnseenCivitaiActivity().length, 0);

    // Unlike (7 -> 6) clamps seen_reaction_count down without false alert, then re-like (6 -> 7) notifies again
    showcaseLikes = 6;
    await syncAllCivitaiShareActivity({ minIntervalMs: 0, includeAccountPosts: true, deps });
    assert.equal(listUnseenCivitaiActivity().length, 0);

    showcaseLikes = 7;
    await syncAllCivitaiShareActivity({ minIntervalMs: 0, includeAccountPosts: true, deps });
    unseen = listUnseenCivitaiActivity();
    assert.equal(unseen.length, 1);
    assert.equal(unseen[0].civitaiPostId, 32735624);

    // Mark-all clears account posts as well
    assert.ok(markAllCivitaiActivitySeen() >= 1);
    assert.equal(listUnseenCivitaiActivity().length, 0);

    // Simulate >5m elapsed since comments_synced_at and a new post-level comment (REST commentCount still 0)
    ctx.db
      .prepare(`UPDATE civitai_account_posts SET comments_synced_at = datetime('now', '-10 minutes') WHERE civitai_post_id = 32735624`)
      .run();
    postLevelComments = 1;

    await syncAllCivitaiShareActivity({ minIntervalMs: 0, includeAccountPosts: true, deps });
    unseen = listUnseenCivitaiActivity();
    assert.equal(unseen.length, 1);
    assert.equal(unseen[0].commentCount, 1);
    assert.equal(unseen[0].newCommentCount, 1);
  });

  it('refreshes creator profile/badges/leaderboards once daily at 5:45 PM PT and serves cache otherwise', async () => {
    clearCivitaiUserProfileCache();
    let profileFetchCalls = 0;

    const mockProfileDeps = {
      apiKey: 'daily-test-key-1234',
      whoamiFn: async () => {
        profileFetchCalls += 1;
        return { userId: 42, username: 'maxBedroom', tier: 'pro' };
      },
      fetchFn: (async () =>
        new Response(JSON.stringify({ result: { data: { json: {} } } }), { status: 200 })) as typeof fetch,
    };

    // 1. Morning initial seed (10:00 AM PST = 18:00 UTC on Dec 4) runs once to populate cache
    const morning = new Date('2026-12-04T18:00:00Z');
    const r1 = await syncDailyCivitaiProfileIfDue({ now: morning, deps: mockProfileDeps });
    assert.equal(r1.ran, true);
    assert.equal(r1.reason, 'initial');
    assert.equal(profileFetchCalls, 1);

    // 2. 5:40 PM PST (01:40 UTC Dec 5) is before 5:45 PM PT -> served from cache (0 fetches)
    const beforeSlot = new Date('2026-12-05T01:40:00Z');
    const r2 = await syncDailyCivitaiProfileIfDue({ now: beforeSlot, deps: mockProfileDeps });
    assert.equal(r2.ran, false);
    assert.equal(r2.reason, 'cached');
    assert.equal(profileFetchCalls, 1);

    // 3. 5:45 PM PST (01:45 UTC Dec 5) triggers the scheduled daily refresh
    const atSlot = new Date('2026-12-05T01:45:00Z');
    const r3 = await syncDailyCivitaiProfileIfDue({ now: atSlot, deps: mockProfileDeps });
    assert.equal(r3.ran, true);
    assert.equal(r3.reason, 'daily_1745_pt');
    assert.equal(profileFetchCalls, 2);

    // 4. 5:50 PM PST same day -> already ran today, served from cache
    const afterSlot = new Date('2026-12-05T01:50:00Z');
    const r4 = await syncDailyCivitaiProfileIfDue({ now: afterSlot, deps: mockProfileDeps });
    assert.equal(r4.ran, false);
    assert.equal(r4.reason, 'cached');
    assert.equal(profileFetchCalls, 2);

    // 5. Next day 5:45 PM PST (01:45 UTC Dec 6) runs again
    const nextDaySlot = new Date('2026-12-06T01:45:00Z');
    const r5 = await syncDailyCivitaiProfileIfDue({ now: nextDaySlot, deps: mockProfileDeps });
    assert.equal(r5.ran, true);
    assert.equal(r5.reason, 'daily_1745_pt');
    assert.equal(profileFetchCalls, 3);
  });

  it('links initial model showcase photo reactions via modelVersionIds into Model Stats and Character Stats', async () => {
    // Seed an eligible character linked to Clara LoRA version 3493185
    const charId = Number(
      ctx.db
        .prepare(`INSERT INTO characters (name, allow_civitai_share) VALUES ('Clara', 1)`)
        .run().lastInsertRowid
    );
    const modelId = Number(
      ctx.db
        .prepare(
          `INSERT INTO models (name, filename, model_type, lora_category, civitai_id, civitai_version_id, is_own_civitai_upload)
           VALUES ('Clara LoRA', 'clara.safetensors', 'lora', 'character', '3067604', '3493185', 1)`
        )
        .run().lastInsertRowid
    );
    ctx.db
      .prepare(
        `INSERT INTO character_loras (character_id, model_id, lora_name, lora_category)
         VALUES (?, ?, 'clara.safetensors', 'character')`
      )
      .run(charId, modelId);

    // Account feed returns Clara's initial showcase post #32735624 tagged with modelVersionIds [3493185]
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('api/v1/images') && url.includes('civitai.com')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 150483569,
                postId: 32735624,
                url: 'https://image.civitai.com/test/clara_1.jpeg',
                createdAt: '2026-12-04T13:19:45.325Z',
                index: 0,
                baseModel: 'Flux.2 Klein',
                modelVersionIds: [3112728, 3493185],
                stats: { likeCount: 4, heartCount: 2, laughCount: 0, cryCount: 0, commentCount: 1 },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('api/v1/models') && url.includes('civitai.com')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 3067604,
                name: 'Clara - Character LoRA for Krea2',
                type: 'LORA',
                stats: { downloadCount: 12, thumbsUpCount: 0, collectedCount: 0, commentCount: 0, tippedAmountCount: 0 },
                modelVersions: [
                  {
                    id: 3493185,
                    name: 'v1.0',
                    baseModel: 'Flux.2 Klein',
                    stats: { downloadCount: 12, thumbsUpCount: 0 },
                    files: [{ name: 'clara.safetensors', hashes: {} }],
                    images: [{ url: 'https://image.civitai.com/test/clara_1.jpeg' }],
                  },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    };

    await syncAllCivitaiShareActivity({
      minIntervalMs: 0,
      includeAccountPosts: true,
      deps: {
        fetchFn: mockFetch,
        listCommentsFn: async () => [],
        whoAmIFn: async () => ({ username: 'maxBedroom' }),
      },
    });

    // Verify modelVersionIds & baseModel were persisted on civitai_account_posts
    const savedAcct = ctx.db
      .prepare(`SELECT model_version_ids_json, base_model FROM civitai_account_posts WHERE civitai_post_id = 32735624`)
      .get() as { model_version_ids_json: string; base_model: string };
    assert.deepEqual(JSON.parse(savedAcct.model_version_ids_json), [3112728, 3493185]);
    assert.equal(savedAcct.base_model, 'Flux.2 Klein');

    // Verify Model Stats picks up the 6 showcase photo reactions + 1 comment + 1 post
    const perf = await getCivitaiUploadedModelsPerformance({
      forceRefresh: true,
      deps: {
        apiKey: 'test-key',
        fetchFn: mockFetch,
        whoAmIFn: async () => ({ username: 'maxBedroom' }),
        listCommentsFn: async () => [],
      },
    });
    const claraPerf = perf.items.find((m) => m.civitaiId === '3067604');
    assert.ok(claraPerf, 'Clara model performance item should be present');
    assert.equal(claraPerf.stats.photoReactionCount, 6);
    assert.equal(claraPerf.stats.photoCommentCount, 1);
    assert.equal(claraPerf.stats.publishedPostCount, 1);

    // Verify Eligible Character Stats picks up the same showcase reactions via version 3493185
    const charStats = readEligibleCharacterCivitaiStats();
    const claraChar = charStats.find((c) => c.characterId === charId);
    assert.ok(claraChar);
    assert.equal(claraChar.photoReactionCount, 6);
    assert.equal(claraChar.photoCommentCount, 1);
    assert.equal(claraChar.publishedPostCount, 1);
  });
});
