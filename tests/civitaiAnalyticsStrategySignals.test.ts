import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCivitaiStrategySignals,
  selectStrategySignalsForFocus,
} from '../src/server/services/civitai/civitaiAnalyticsStrategySignals.ts';
import type { CivitaiDigestModelRow } from '../src/shared/civitaiAnalyticsDigestTypes.ts';

function makeModel(overrides: Partial<CivitaiDigestModelRow>): CivitaiDigestModelRow {
  return {
    civitaiModelId: '1',
    name: 'xmodelx',
    characterName: 'Model',
    baseModel: 'Krea 2',
    daysSincePublished: 20,
    snapshotCount: 10,
    downloadsTotal: 120,
    downloadsDelta: 40,
    downloadsPerDay: 4.5,
    thumbsUpTotal: 7,
    thumbsUpDelta: 3,
    collectedTotal: 10,
    generationTotal: 0,
    tippedBuzzTotal: 0,
    photoReactionsTotal: 20,
    photoReactionsDelta: 10,
    thumbsUpRate: 0.058,
    collectRate: 0.083,
    genPerDownload: null,
    buzzCompWindow: 0,
    versions: [],
    ...overrides,
  };
}

describe('Civitai deterministic growth strategy signals', () => {
  it('triggers pre-40K growth mode, peer conversion gap (skipping <7d models), quality outlier, reaction splitting, and bunching', () => {
    const nowMs = Date.parse('2026-12-13T12:00:00.000Z');
    const models: CivitaiDigestModelRow[] = [
      makeModel({
        civitaiModelId: '10',
        name: 'xmariax',
        downloadsTotal: 185,
        downloadsDelta: 30,
        downloadsPerDay: 2.8,
        generationTotal: 78,
        genPerDownload: 0.42,
        buzzCompWindow: 54,
        thumbsUpRate: 0.065,
      }),
      makeModel({
        civitaiModelId: '11',
        name: 'xnaomix',
        downloadsTotal: 127,
        downloadsDelta: 88,
        downloadsPerDay: 8.1,
        generationTotal: 45,
        genPerDownload: 0.35,
        buzzCompWindow: 98,
        thumbsUpRate: 0.079,
      }),
      // Mature peer with zero on-site gens -> triggers peer_onsite_conversion_gap
      makeModel({
        civitaiModelId: '12',
        name: 'xzoeyx',
        daysSincePublished: 22,
        downloadsTotal: 152,
        downloadsDelta: 22,
        downloadsPerDay: 2.0,
        generationTotal: 0,
        genPerDownload: null,
        thumbsUpRate: 0.079,
      }),
      // Brand-new <7d release -> should NOT be blamed as mature gap, noted as warming up
      makeModel({
        civitaiModelId: '13',
        name: 'xdonnax',
        daysSincePublished: 3,
        downloadsTotal: 85,
        downloadsDelta: 85,
        downloadsPerDay: 27.0,
        generationTotal: 0,
        genPerDownload: null,
        thumbsUpRate: 0.047,
      }),
      // Quality outlier (<2% thumbs up)
      makeModel({
        civitaiModelId: '14',
        name: 'xkaelax',
        daysSincePublished: 5,
        downloadsTotal: 61,
        downloadsDelta: 61,
        downloadsPerDay: 9.9,
        thumbsUpRate: 0.016,
      }),
    ];

    const publishedMap = new Map<string, number>([
      ['13', nowMs - 3 * 86_400_000],
      ['14', nowMs - 4 * 86_400_000], // 24h apart -> triggers release_cadence_bunching
    ]);

    const signals = computeCivitaiStrategySignals({
      portfolio: {
        followers: 60,
        followersDelta: 12,
        downloads: 1800,
        downloadsDelta: 349,
        generations: 169,
        generationsDelta: 26,
        creatorScore: 16_000,
        creatorScoreDelta: 800,
        users30d: null,
        jobs30d: null,
        avgJobCost: null,
        buzzCompWindow: 214,
        buzzGainedWindow: 162,
        buzzSpentWindow: 0,
      },
      models,
      formatBreakdown: {
        overallAvgReactions: 20,
        overallAvgReactionsPerImage: 8,
        byDomain: [
          {
            key: 'civitai.com',
            label: 'civitai.com',
            postCount: 6,
            avgImageCount: 3,
            avgReactions: 30,
            avgReactionsPerImage: 10,
            avgComments: 1,
          },
          {
            key: 'civitai.red',
            label: 'civitai.red',
            postCount: 4,
            avgImageCount: 3,
            avgReactions: 18,
            avgReactionsPerImage: 6,
            avgComments: 1,
          },
        ],
        byStackType: [],
        byPostType: [],
        byDayOfWeek: [],
      },
      modelPublishedMsById: publishedMap,
      curatedMultiStack: { postCount: 5, avgReactionsPerImage: 9.5 },
      largeMultiStack: { postCount: 3, avgReactionsPerImage: 5.2 },
      nowMs,
    });

    const ids = signals.map((s) => s.id);
    assert.ok(ids.includes('creator_score_milestone'));
    assert.ok(ids.includes('peer_onsite_conversion_gap'));
    assert.ok(ids.includes('quality_outlier'));
    assert.ok(ids.includes('version_update_opportunity'));
    assert.ok(ids.includes('release_cadence_bunching'));
    assert.ok(ids.includes('domain_funnel_split'));
    assert.ok(ids.includes('reaction_splitting'));
    assert.ok(ids.includes('articles_roster_multiplier'));

    // Peer conversion gap should call out mature xzoeyx and note xdonnax as warming up
    const gap = signals.find((s) => s.id === 'peer_onsite_conversion_gap')!;
    assert.ok(gap.evidence.includes('xzoeyx'));
    assert.ok(gap.evidence.includes('xdonnax'));
    assert.ok(gap.evidence.includes('warming up'));

    // Lens filtering keeps posts signals out of monetization and caps at 4
    const monetizationOnly = selectStrategySignalsForFocus(signals, 'monetization', 4);
    assert.ok(monetizationOnly.length <= 4);
    assert.ok(!monetizationOnly.some((s) => s.id === 'reaction_splitting'));
    assert.ok(!monetizationOnly.some((s) => s.id === 'domain_funnel_split'));

    const postsOnly = selectStrategySignalsForFocus(signals, 'posts', 4);
    assert.deepEqual(
      postsOnly.map((s) => s.id).sort(),
      ['domain_funnel_split', 'reaction_splitting']
    );
  });

  it('switches to Creator Program monetization guidance once Creator Score reaches 40,000', () => {
    const signals = computeCivitaiStrategySignals({
      portfolio: {
        followers: 500,
        followersDelta: 40,
        downloads: 12000,
        downloadsDelta: 1200,
        generations: 4500,
        generationsDelta: 500,
        creatorScore: 45_000,
        creatorScoreDelta: 1500,
        users30d: 120,
        jobs30d: 1800,
        avgJobCost: 6.2,
        buzzCompWindow: 1200,
        buzzGainedWindow: 1500,
        buzzSpentWindow: 100,
      },
      models: [makeModel({ civitaiModelId: '20', name: 'xtopx', genPerDownload: 0.4, thumbsUpRate: 0.08 })],
      formatBreakdown: {
        overallAvgReactions: 0,
        overallAvgReactionsPerImage: 0,
        byDomain: [],
        byStackType: [],
        byPostType: [],
        byDayOfWeek: [],
      },
      modelPublishedMsById: new Map(),
      curatedMultiStack: { postCount: 0, avgReactionsPerImage: 0 },
      largeMultiStack: { postCount: 0, avgReactionsPerImage: 0 },
      nowMs: Date.parse('2026-12-13T12:00:00.000Z'),
    });

    const gate = signals.find((s) => s.id === 'creator_score_milestone')!;
    assert.ok(gate.title.includes('40K+'));
    assert.ok(signals.some((s) => s.id === 'monetization_readiness'));
    assert.ok(!signals.some((s) => s.id === 'articles_roster_multiplier'));
  });
});
