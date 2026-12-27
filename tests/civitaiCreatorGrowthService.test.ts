import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';
import type { CivitaiUploadedModelPerformanceItem } from '../src/shared/civitaiPerformanceTypes.ts';

let ctx: TempDbContext;
let growthService: typeof import('../src/server/services/civitai/profile/civitaiCreatorGrowthService.ts');
let perfService: typeof import('../src/server/services/civitai/models/civitaiModelPerformanceService.ts');

before(async () => {
  ctx = await initTempDb('couchy-creator-growth-test');
  growthService = await import('../src/server/services/civitai/profile/civitaiCreatorGrowthService.ts');
  perfService = await import('../src/server/services/civitai/models/civitaiModelPerformanceService.ts');
});

after(() => {
  ctx?.cleanup();
});

function makeProfileSnapshot(overrides: {
  followers: number;
  downloads: number;
  generations: number;
  uploads: number;
  comRanks?: Array<{ leaderboardId: string; title: string; position: number; score?: number | null }>;
  redRanks?: Array<{ leaderboardId: string; title: string; position: number; score?: number | null }>;
}) {
  const toRank = (domain: 'civitai.com' | 'civitai.red') => (r: {
    leaderboardId: string;
    title: string;
    position: number;
    score?: number | null;
  }) => ({
    leaderboardId: r.leaderboardId,
    title: r.title,
    description: null,
    position: r.position,
    score: r.score ?? null,
    isFeatured: false,
    url: `https://${domain}/leaderboard/${r.leaderboardId}#${r.position}`,
  });

  const com = (overrides.comRanks ?? []).map(toRank('civitai.com'));
  const red = (overrides.redRanks ?? []).map(toRank('civitai.red'));

  return {
    connected: true,
    stats: {
      uploadCount: overrides.uploads,
      followerCount: overrides.followers,
      followingCount: 10,
      downloadCount: overrides.downloads,
      thumbsUpCount: 50,
      generationCount: overrides.generations,
      tippedAmountCount: 1000,
      leaderboardPosition: com[0]?.position ?? null,
      leaderboardId: com[0]?.leaderboardId ?? null,
    },
    leaderboardRanks: com,
    leaderboardRanksByDomain: {
      'civitai.com': com,
      'civitai.red': red,
    },
  };
}

function makeModelItem(
  civitaiId: string,
  name: string,
  publishedAt: string | null,
  downloadCount: number
): CivitaiUploadedModelPerformanceItem {
  return {
    civitaiId,
    name,
    type: 'LORA',
    civitaiUrl: `https://civitai.com/models/${civitaiId}`,
    previewUrl: null,
    publishedAt,
    linkedCharacter: null,
    localModelIds: [],
    stats: {
      downloadCount,
      thumbsUpCount: 10,
      thumbsDownCount: 0,
      collectedCount: 5,
      commentCount: 1,
      tippedAmountCount: 0,
      generationCount: 100,
      photoReactionCount: 3,
      photoCommentCount: 0,
      publishedPostCount: 1,
    },
    versions: [],
    firstTrackedAt: null,
    lastCapturedAt: null,
    snapshotCount: 1,
  };
}

describe('civitaiCreatorGrowthService', () => {
  it('deduplicates creator and dual-domain leaderboard snapshots and tracks heartbeats', () => {
    const t1 = '2026-12-01T18:00:00.000Z';
    const r1 = growthService.recordCivitaiCreatorProfileSnapshots(
      makeProfileSnapshot({
        followers: 100,
        downloads: 1000,
        generations: 5000,
        uploads: 5,
        comRanks: [{ leaderboardId: 'overall', title: 'Overall', position: 42, score: 1200 }],
        redRanks: [{ leaderboardId: 'character-red', title: 'Character', position: 15, score: 800 }],
      }),
      t1
    );
    assert.equal(r1.creatorInserted, true);
    assert.equal(r1.leaderboardInsertedCount, 2);

    // Same values 1 hour later should be deduplicated
    const t2 = '2026-12-01T19:00:00.000Z';
    const r2 = growthService.recordCivitaiCreatorProfileSnapshots(
      makeProfileSnapshot({
        followers: 100,
        downloads: 1000,
        generations: 5000,
        uploads: 5,
        comRanks: [{ leaderboardId: 'overall', title: 'Overall', position: 42, score: 1200 }],
        redRanks: [{ leaderboardId: 'character-red', title: 'Character', position: 15, score: 800 }],
      }),
      t2
    );
    assert.equal(r2.creatorInserted, false);
    assert.equal(r2.leaderboardInsertedCount, 0);

    // Rank improved + metrics grew on Dec 3 (leaving Dec 2 unranked gap test later)
    const t3 = '2026-12-03T18:00:00.000Z';
    const r3 = growthService.recordCivitaiCreatorProfileSnapshots(
      makeProfileSnapshot({
        followers: 118,
        downloads: 1450,
        generations: 6800,
        uploads: 6,
        comRanks: [{ leaderboardId: 'overall', title: 'Overall', position: 29, score: 1500 }],
      }),
      t3
    );
    assert.equal(r3.creatorInserted, true);
    assert.equal(r3.leaderboardInsertedCount, 1);

    const boards = growthService.listTrackedCivitaiLeaderboards();
    assert.equal(boards.length, 2);
    assert.equal(boards[0].key, 'civitai.com:overall');
    assert.equal(boards[0].latestPosition, 29);
    assert.equal(boards[0].bestPosition, 29);
    assert.equal(boards[1].key, 'civitai.red:character-red');
  });

  it('aggregates aligned growth buckets, inverted rank deltas, release drop markers, and caps model download overlays at 3', () => {
    // Add an intermediate Dec 2 creator snapshot with NO leaderboard snapshot (tests unranked gap)
    growthService.recordCivitaiCreatorProfileSnapshots(
      makeProfileSnapshot({
        followers: 105,
        downloads: 1120,
        generations: 5400,
        uploads: 5,
        comRanks: [],
      }),
      '2026-12-02T18:00:00.000Z'
    );

    // Record model download snapshots for 4 models (requesting all 4 should cap at 3)
    const modelIds = ['101', '102', '103', '104'];
    for (const [idx, id] of modelIds.entries()) {
      perfService.recordCivitaiModelMetricSnapshots(
        [
          {
            civitaiId: id,
            stats: {
              downloadCount: 100 + idx * 10,
              thumbsUpCount: 5,
              thumbsDownCount: 0,
              collectedCount: 2,
              commentCount: 0,
              tippedAmountCount: 0,
              generationCount: 0,
              photoReactionCount: 0,
              photoCommentCount: 0,
              publishedPostCount: 0,
            },
          },
        ],
        '2026-12-01T18:00:00.000Z'
      );
      perfService.recordCivitaiModelMetricSnapshots(
        [
          {
            civitaiId: id,
            stats: {
              downloadCount: 250 + idx * 20,
              thumbsUpCount: 10,
              thumbsDownCount: 0,
              collectedCount: 4,
              commentCount: 0,
              tippedAmountCount: 0,
              generationCount: 0,
              photoReactionCount: 0,
              photoCommentCount: 0,
              publishedPostCount: 0,
            },
          },
        ],
        '2026-12-03T18:00:00.000Z'
      );
    }

    const models: CivitaiUploadedModelPerformanceItem[] = [
      makeModelItem('101', 'Alpha LoRA', '2026-12-02T12:00:00.000Z', 250),
      makeModelItem('102', 'Beta LoRA', '2026-12-03T09:00:00.000Z', 270),
      makeModelItem('103', 'Gamma LoRA', '2026-01-01T00:00:00.000Z', 290), // Outside 30d window
      makeModelItem('104', 'Delta LoRA', '2026-12-03T11:00:00.000Z', 310),
    ];

    const history = growthService.getCivitaiCreatorGrowthHistory({
      hasCivitaiKey: true,
      username: 'creator_one',
      period: 'month',
      leaderboardKey: 'civitai.com:overall',
      overlayModelIds: ['101', '102', '103', '104'],
      models,
      nowMs: Date.parse('2026-12-04T00:00:00.000Z'),
    });

    // Strict 3-model overlay cap
    assert.equal(history.modelOverlays.length, growthService.MAX_GROWTH_OVERLAY_MODELS);
    assert.deepEqual(
      history.modelOverlays.map((o) => o.civitaiId),
      ['101', '102', '103']
    );

    // Only models published inside the 30-day window produce release drop markers
    assert.deepEqual(
      history.releaseMarkers.map((m) => m.civitaiId),
      ['101', '102', '104']
    );

    // Check 3 daily buckets (Dec 1, Dec 2, Dec 3)
    assert.equal(history.buckets.length, 3);
    assert.equal(history.buckets[0].leaderboardPosition, 42);
    // Dec 2 had no leaderboard snapshot -> must remain null (gap) rather than 0
    assert.equal(history.buckets[1].leaderboardPosition, null);
    assert.equal(history.buckets[2].leaderboardPosition, 29);
    // Rank improved from #42 -> #29 => +13 spots improved
    assert.equal(history.buckets[2].leaderboardDelta, 13);

    // Check creator summary period deltas
    assert.equal(history.summary.followers, 118);
    assert.equal(history.summary.followersPeriodDelta, 18);
    assert.equal(history.summary.downloads, 1450);
    assert.equal(history.summary.downloadsPeriodDelta, 450);
    assert.equal(history.summary.generations, 6800);
    assert.equal(history.summary.generationsPeriodDelta, 1800);
    assert.equal(history.summary.totalModels, 6);
    assert.equal(history.summary.totalModelsPeriodDelta, 1);
    assert.equal(history.summary.leaderboardPosition, 29);
    assert.equal(history.summary.leaderboardPeriodDelta, 13);

    // Verify model overlay download points align with unified timeline
    const alphaOverlay = history.modelOverlays[0];
    assert.equal(alphaOverlay.points.length, 3);
    assert.equal(alphaOverlay.points[0].downloadsTotal, 100);
    assert.equal(alphaOverlay.points[2].downloadsTotal, 250);
    assert.equal(alphaOverlay.points[2].downloadsDelta, 150);
  });
});
