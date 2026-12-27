import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let snapshotsSvc: typeof import('../src/server/services/civitai/sync/civitaiTelemetrySnapshotsService.ts');
let collectorSvc: typeof import('../src/server/services/civitai/sync/civitaiTelemetryCollectorService.ts');
let statusSvc: typeof import('../src/server/services/civitai/sync/civitaiTelemetryStatusService.ts');

before(async () => {
  ctx = await initTempDb('couchy-civitai-telemetry-test');
  snapshotsSvc = await import('../src/server/services/civitai/sync/civitaiTelemetrySnapshotsService.ts');
  collectorSvc = await import('../src/server/services/civitai/sync/civitaiTelemetryCollectorService.ts');
  statusSvc = await import('../src/server/services/civitai/sync/civitaiTelemetryStatusService.ts');
});

after(() => {
  ctx?.cleanup();
});

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Civitai background telemetry collection (Phase 1)', () => {
  it('deduplicates per-post and per-version snapshots on unchanged ticks and writes on change or 6h heartbeat', () => {
    const t0 = '2026-12-01T10:00:00.000Z';
    const t1 = '2026-12-01T10:05:00.000Z';
    const t2 = '2026-12-01T10:10:00.000Z';
    const t3 = '2026-12-01T17:00:00.000Z';

    const pBase = [
      {
        postId: 5001,
        domain: 'civitai.com',
        imageCount: 2,
        reactionCount: 10,
        heartCount: 6,
        likeCount: 4,
        laughCount: 0,
        cryCount: 0,
        commentCount: 1,
      },
    ];

    assert.equal(snapshotsSvc.recordCivitaiPostMetricSnapshots(pBase, t0).insertedCount, 1);
    // Unchanged 5 minutes later -> skipped
    assert.equal(snapshotsSvc.recordCivitaiPostMetricSnapshots(pBase, t1).insertedCount, 0);
    // Reaction bumped -> written
    assert.equal(
      snapshotsSvc.recordCivitaiPostMetricSnapshots(
        [{ ...pBase[0], reactionCount: 12, heartCount: 8 }],
        t2
      ).insertedCount,
      1
    );
    // Unchanged >6h later -> heartbeat written
    assert.equal(
      snapshotsSvc.recordCivitaiPostMetricSnapshots(
        [{ ...pBase[0], reactionCount: 12, heartCount: 8 }],
        t3
      ).insertedCount,
      1
    );

    const vBase = [
      {
        civitaiId: '9001',
        versions: [
          {
            versionId: '90011',
            versionName: 'v1.0',
            baseModel: 'Flux.1 D',
            downloadCount: 42,
            thumbsUpCount: 5,
            thumbsDownCount: 0,
          },
        ],
      },
    ];
    assert.equal(snapshotsSvc.recordCivitaiModelVersionMetricSnapshots(vBase, t0).insertedCount, 1);
    assert.equal(snapshotsSvc.recordCivitaiModelVersionMetricSnapshots(vBase, t1).insertedCount, 0);
    assert.equal(snapshotsSvc.recordCivitaiModelVersionMetricSnapshots(vBase, t3).insertedCount, 1);
  });

  it('collects Buzz compensation backfill, earn potential, buzz report, creator score, and engagement views', async () => {
    const compCalls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('buzz.getDailyBuzzCompensation')) {
        compCalls.push(url);
        const decoded = decodeURIComponent(url);
        const isTip = decoded.includes('"source":"tip"');
        return makeJsonResponse({
          result: {
            data: {
              json: {
                hasPublishedResources: true,
                resources: [
                  {
                    id: 90011,
                    name: 'v1.0',
                    modelName: 'Donna LoRA',
                    data: [{ createdAt: '2026-12-12', total: isTip ? 120 : 350 }],
                    cashData: [],
                  },
                ],
              },
            },
          },
        });
      }
      if (url.includes('buzz.getEarnPotential')) {
        return makeJsonResponse({
          result: {
            data: {
              json: {
                users: 148,
                jobs: 2450,
                avg_job_cost: 6.5,
                creator_comp: 1200,
                tip: 180,
                total: 1380,
              },
            },
          },
        });
      }
      if (url.includes('buzz.getTransactionsReport')) {
        return makeJsonResponse({
          result: {
            data: {
              json: [
                {
                  date: '2026-12-12T00:00:00',
                  accounts: [{ accountType: 'yellow', gained: 420, spent: 50 }],
                },
              ],
            },
          },
        });
      }
      if (url.includes('creatorJourney.getMine')) {
        return makeJsonResponse({
          result: {
            data: {
              json: {
                totalScore: 8420,
                scores: { models: 6200, images: 2220 },
                achieved: [{ key: 'first_model' }, { key: '1k_downloads' }],
              },
            },
          },
        });
      }
      if (url.includes('/api/v1/creator/engagement')) {
        return makeJsonResponse({
          items: [
            {
              id: 777001,
              type: 'image',
              nsfwLevel: 4,
              d7: { views: 410, reactions: { total: 22 }, comments: 2, collects: 5 },
              d30: { views: 980, reactions: { total: 49 }, comments: 4, collects: 12 },
              allTime: { views: 1240, reactions: { total: 60 }, comments: 5, collects: 15, tippedBuzz: 100 },
            },
          ],
          metadata: { nextCursor: null },
        });
      }
      return makeJsonResponse({ error: 'unexpected url' }, 500);
    };

    const nowIso = '2026-12-13T12:00:00.000Z';
    const first = await collectorSvc.syncCivitaiTelemetryIfDue({
      deps: { apiKey: 'test-key', fetchFn: mockFetch, nowIso },
    });

    assert.equal(first.errors.length, 0);
    assert.equal(first.ranSources.length, 5);
    // First run backfills current + previous 2 months for both compensation and generation tips
    assert.equal(compCalls.length, 6);
    assert.equal(
      compCalls.filter((u) => decodeURIComponent(u).includes('"source":"compensation"')).length,
      3
    );
    assert.equal(
      compCalls.filter((u) => decodeURIComponent(u).includes('"source":"tip"')).length,
      3
    );

    const sourcesSaved = ctx.db
      .prepare(
        `SELECT source, SUM(total_buzz) AS total
         FROM civitai_buzz_compensation_daily
         WHERE civitai_version_id = '90011'
         GROUP BY source
         ORDER BY source ASC`
      )
      .all() as Array<{ source: string; total: number }>;
    assert.deepEqual(sourcesSaved, [
      { source: 'compensation', total: 350 },
      { source: 'tip', total: 120 },
    ]);

    // Immediate second non-forced call respects cooldowns
    const second = await collectorSvc.syncCivitaiTelemetryIfDue({
      deps: { apiKey: 'test-key', fetchFn: mockFetch, nowIso: '2026-12-13T12:05:00.000Z' },
    });
    assert.equal(second.ranSources.length, 0);
    assert.equal(second.skippedNotDue, 5);

    const status = statusSvc.getCivitaiTelemetryStatus();
    assert.equal(status.viewsEndpointActive, true);
    assert.equal(status.highlights.users30d, 148);
    assert.equal(status.highlights.jobs30d, 2450);
    assert.equal(status.highlights.creatorScore, 8420);
    assert.equal(status.highlights.buzzCompTotal30d, 470);
    assert.equal(status.highlights.trackedViewEntities, 1);
    assert.ok(status.totalRows >= 9);
  });

  it('auto-backfills generation tips on existing compensation-only installs and refreshes prior month during rollover', async () => {
    // Simulate legacy install: compensation rows exist, no tip rows, and next_due_at is still in the future
    ctx.db.prepare(`DELETE FROM civitai_buzz_compensation_daily WHERE source = 'tip'`).run();
    ctx.db
      .prepare(
        `UPDATE civitai_telemetry_collector_state
         SET status = 'active', next_due_at = '2026-12-20T00:00:00.000Z', meta_json = NULL
         WHERE source_key = 'buzz_compensation'`
      )
      .run();

    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = decodeURIComponent(String(input));
      calls.push(url);
      const isTip = url.includes('"source":"tip"');
      return makeJsonResponse({
        result: {
          data: {
            json: {
              hasPublishedResources: true,
              resources: [
                {
                  id: 90022,
                  name: 'v1.0',
                  modelName: 'Clara LoRA',
                  data: [{ createdAt: '2026-12-14', total: isTip ? 24 : 23 }],
                  cashData: [],
                },
              ],
            },
          },
        },
      });
    };

    // Even with force=false and future next_due_at, upgrade backfill runs once (1 comp month + 3 tip months)
    const upserted = await collectorSvc.syncCivitaiBuzzCompensationIfDue({
      force: false,
      deps: { apiKey: 'test-key', fetchFn: mockFetch, nowIso: '2026-12-15T12:00:00.000Z' },
    });
    assert.ok(upserted > 0);
    assert.equal(calls.filter((u) => u.includes('"source":"compensation"')).length, 1);
    assert.equal(calls.filter((u) => u.includes('"source":"tip"')).length, 3);

    // Month rollover (Jan 2): refreshes current + prior month for both sources (2 + 2 = 4 calls)
    calls.length = 0;
    await collectorSvc.syncCivitaiBuzzCompensationIfDue({
      force: true,
      deps: { apiKey: 'test-key', fetchFn: mockFetch, nowIso: '2027-01-02T12:00:00.000Z' },
    });
    assert.equal(calls.filter((u) => u.includes('"source":"compensation"')).length, 2);
    assert.equal(calls.filter((u) => u.includes('"source":"tip"')).length, 2);
  });

  it('backs off gracefully when /api/v1/creator/engagement returns HTTP 404 (rollout gated)', async () => {
    const mockFetch404: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/creator/engagement')) {
        return makeJsonResponse({ error: 'Not Found' }, 404);
      }
      if (url.includes('buzz.getDailyBuzzCompensation')) {
        return makeJsonResponse({ result: { data: { json: { resources: [], hasPublishedResources: true } } } });
      }
      if (url.includes('buzz.getEarnPotential')) {
        return makeJsonResponse({ result: { data: { json: { users: 148, jobs: 2450, avg_job_cost: 6.5 } } } });
      }
      if (url.includes('buzz.getTransactionsReport')) {
        return makeJsonResponse({ result: { data: { json: [] } } });
      }
      return makeJsonResponse({ result: { data: { json: { totalScore: 8420, achieved: [] } } } });
    };

    const res = await collectorSvc.syncCivitaiTelemetryIfDue({
      force: true,
      deps: { apiKey: 'test-key', fetchFn: mockFetch404, nowIso: '2026-12-14T12:00:00.000Z' },
    });

    assert.equal(res.errors.length, 0);
    const status = statusSvc.getCivitaiTelemetryStatus();
    const eng = status.sources.find((s) => s.key === 'creator_engagement');
    assert.equal(eng?.status, 'gated');
    assert.ok(eng?.note?.includes('404'));
  });

  it('unwraps ClickHouse array/nested earn_potential payloads and enriches REST models via tRPC', async () => {
    const fromArray = collectorSvc.extractEarnPotentialMetrics([
      { users: 42, jobs: 163, avg_job_cost: 4.5, creator_comp: 214, tip: 0, total: 214 },
    ]);
    assert.equal(fromArray.users30d, 42);
    assert.equal(fromArray.jobs30d, 163);
    assert.equal(fromArray.avgJobCost, 4.5);

    const fromNested = collectorSvc.extractEarnPotentialMetrics({
      data: { uniqueUsers: 19, totalJobs: 88, avgJobCost: 3.2 },
    });
    assert.equal(fromNested.users30d, 19);
    assert.equal(fromNested.jobs30d, 88);

    const { enrichCreatorModelsWithTrpcMetrics } = await import(
      '../src/server/services/civitai/models/civitaiModelTrpcStatsEnricher.ts'
    );
    const entries = [
      { model: { id: 1001, stats: { downloadCount: 120 } }, domain: 'civitai.com' as const },
      { model: { id: 1002, stats: { downloadCount: 80 } }, domain: 'civitai.red' as const },
    ];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('model.getAll')) {
        return makeJsonResponse({
          result: {
            data: {
              json: {
                items: [
                  {
                    id: 1001,
                    rank: {
                      collectedCountAllTime: 24,
                      generationCountAllTime: 95,
                      tippedAmountCountAllTime: 60,
                    },
                  },
                ],
              },
            },
          },
        });
      }
      if (url.includes('model.getById')) {
        return makeJsonResponse({
          result: {
            data: {
              json: {
                id: 1002,
                rank: { collectedCountAllTime: 11, generationCountAllTime: 37 },
                modelVersions: [
                  { id: 2001, rank: { earnedAmountAllTime: 23 } },
                  { id: 2002, rank: { earnedAmountAllTime: 24 } },
                ],
              },
            },
          },
        });
      }
      return makeJsonResponse({}, 404);
    };

    const enrichedCount = await enrichCreatorModelsWithTrpcMetrics({
      entries,
      username: 'creator_one',
      apiKey: 'test-key',
      fetchFn: mockFetch,
    });
    assert.equal(enrichedCount, 2);
    assert.equal((entries[0].model.stats as any).downloadCount, 120);
    assert.equal((entries[0].model.stats as any).collectedCount, 24);
    assert.equal((entries[0].model.stats as any).generationCount, 95);
    assert.equal((entries[0].model.stats as any).tippedAmountCount, 60);
    assert.equal((entries[1].model.stats as any).downloadCount, 80);
    assert.equal((entries[1].model.stats as any).collectedCount, 11);
    assert.equal((entries[1].model.stats as any).generationCount, 37);
    assert.equal((entries[1].model.stats as any).tippedAmountCount, 47);
  });
});
