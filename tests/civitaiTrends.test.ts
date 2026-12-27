import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateCivitaiModelTrends,
  clearCivitaiTrendsCache,
  getCivitaiTrendsSummary,
  normalizeCivitaiTrendsDomain,
  normalizeCivitaiTrendsModelType,
  normalizeCivitaiTrendsPeriod,
} from '../src/server/services/civitai/analytics/civitaiTrendsService.ts';

describe('Civitai Trends Service', () => {
  it('aggregates base models and deduplicated tags across trending models', () => {
    const { sampledModels, baseModels, tags } = aggregateCivitaiModelTrends([
      {
        name: 'Anime Style A',
        tags: ['anime', 'Anime', 'style'],
        stats: { downloadCount: 1000, thumbsUpCount: 250 },
        modelVersions: [{ baseModel: 'Illustrious' }],
      },
      {
        name: 'Character B',
        tags: ['anime', 'character'],
        stats: { downloadCount: 600, thumbsUpCount: 100 },
        modelVersions: [{ baseModel: 'Illustrious' }],
      },
      {
        name: 'Realism C',
        tags: ['photorealistic', 'style'],
        stats: { downloadCount: 800, thumbsUpCount: 150 },
        modelVersions: [{ baseModel: 'Flux.1 D' }],
      },
    ]);

    assert.equal(sampledModels, 3);
    assert.equal(baseModels[0].baseModel, 'Illustrious');
    assert.equal(baseModels[0].count, 2);
    assert.equal(baseModels[0].pct, 66.7);
    assert.equal(baseModels[0].totalDownloads, 1600);
    assert.equal(baseModels[1].baseModel, 'Flux.1 D');
    assert.equal(baseModels[1].count, 1);

    // 'anime' appears on 2 models (deduped within model 1), 'style' on 2 models with higher downloads
    assert.equal(tags[0].tag, 'style');
    assert.equal(tags[0].count, 2);
    assert.equal(tags[0].totalDownloads, 1800);
    assert.equal(tags[1].tag, 'anime');
    assert.equal(tags[1].count, 2);
    assert.equal(tags[1].totalDownloads, 1600);
  });

  it('caches responses for 15 minutes and bypasses cache on forceRefresh', async () => {
    clearCivitaiTrendsCache();
    let calls = 0;
    let lastUrl = '';

    const mockFetch: typeof fetch = async (input) => {
      calls += 1;
      lastUrl = String(input);
      return new Response(
        JSON.stringify({
          items: [
            {
              name: 'Test LoRA',
              tags: ['concept'],
              stats: { downloadCount: 500, thumbsUpCount: 50 },
              modelVersions: [{ baseModel: 'Pony' }],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const t0 = 1_700_000_000_000;
    const first = await getCivitaiTrendsSummary({
      period: 'Day',
      modelType: 'LORA',
      domain: 'civitai.red',
      deps: { fetchFn: mockFetch, apiKey: 'test-key', nowMs: () => t0 },
    });
    assert.equal(first.cached, false);
    assert.equal(calls, 1);
    assert.match(lastUrl, /^https:\/\/civitai\.red\/api\/v1\/models\?/);
    assert.match(lastUrl, /types=LORA/);
    assert.match(lastUrl, /period=Day/);
    assert.match(lastUrl, /nsfw=true/);

    const second = await getCivitaiTrendsSummary({
      period: 'Day',
      modelType: 'LORA',
      domain: 'civitai.red',
      deps: { fetchFn: mockFetch, apiKey: 'test-key', nowMs: () => t0 + 60_000 },
    });
    assert.equal(second.cached, true);
    assert.equal(calls, 1);

    const third = await getCivitaiTrendsSummary({
      period: 'Day',
      modelType: 'LORA',
      domain: 'civitai.red',
      forceRefresh: true,
      deps: { fetchFn: mockFetch, apiKey: 'test-key', nowMs: () => t0 + 60_000 },
    });
    assert.equal(third.cached, false);
    assert.equal(calls, 2);
  });

  it('normalizes invalid query values safely', () => {
    assert.equal(normalizeCivitaiTrendsPeriod('invalid'), 'Week');
    assert.equal(normalizeCivitaiTrendsModelType('unknown'), 'All');
    assert.equal(normalizeCivitaiTrendsDomain('evil.example.com'), 'civitai.com');
    assert.equal(normalizeCivitaiTrendsDomain('civitai.red'), 'civitai.red');
  });
});
