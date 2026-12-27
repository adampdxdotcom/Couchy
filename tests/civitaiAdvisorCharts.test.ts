import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { db, runMigrations } from '../src/server/db.ts';
import { buildAdvisorChartFromSqlite } from '../src/server/services/civitai/analytics/civitaiAdvisorChartBuilder.ts';
import { executeInsightsLlmTool } from '../src/server/services/civitai/analytics/civitaiAnalyticsLlmTools.ts';
import { parseAdvisorArticleOutput } from '../src/server/services/civitai/analytics/civitaiAdvisorArticleDraftService.ts';
import {
  CivitaiArticleValidationError,
  uploadChartPngToCivitai,
} from '../src/server/services/civitai/articles/civitaiArticlesService.ts';
import {
  buildAdvisorChartSvgMarkup,
  embedUploadedChartsIntoArticleHtml,
} from '../src/components/civitai/analytics/civitaiAdvisorChartSvg.ts';
import type { CivitaiAdvisorChartSpec } from '../src/shared/civitaiAdvisorChartTypes.ts';

const TEST_NOW_ISO = '2099-05-15T12:00:00.000Z';
const TEST_CAPTURED_1 = '2099-05-10T10:00:00.000Z';
const TEST_CAPTURED_2 = '2099-05-14T10:00:00.000Z';

describe('Civitai Advisor Charts & Article Embedding', () => {
  before(() => {
    runMigrations();
    db.prepare(
      `INSERT INTO civitai_creator_score_snapshots (captured_at, total_score, achieved_count, scores_json)
       VALUES (?, ?, ?, ?), (?, ?, ?, ?)`
    ).run(TEST_CAPTURED_1, 1200, 3, '{}', TEST_CAPTURED_2, 1450, 4, '{}');

    db.prepare(
      `INSERT INTO civitai_creator_metric_snapshots
       (captured_at, follower_count, download_count, generation_count, upload_count, thumbs_up_count, tipped_amount_count)
       VALUES (?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      TEST_CAPTURED_1,
      400,
      5000,
      900,
      12,
      1200,
      50,
      TEST_CAPTURED_2,
      435,
      5650,
      1100,
      12,
      1380,
      80
    );
  });

  after(() => {
    db.prepare(`DELETE FROM civitai_creator_score_snapshots WHERE captured_at IN (?, ?)`).run(
      TEST_CAPTURED_1,
      TEST_CAPTURED_2
    );
    db.prepare(`DELETE FROM civitai_creator_metric_snapshots WHERE captured_at IN (?, ?)`).run(
      TEST_CAPTURED_1,
      TEST_CAPTURED_2
    );
  });

  it('builds real creator_score and growth line charts from SQLite snapshots', () => {
    const scoreRes = buildAdvisorChartFromSqlite(
      { kind: 'creator_score', days: 30 },
      { nowIso: TEST_NOW_ISO }
    );
    assert.ok(scoreRes.chart, 'expected creator_score chart');
    assert.equal(scoreRes.chart.data.layout, 'line');
    assert.ok(scoreRes.chart.data.series[0].values.includes(1450));

    const growthRes = buildAdvisorChartFromSqlite(
      { kind: 'growth', metric: 'followers', days: 30 },
      { nowIso: TEST_NOW_ISO }
    );
    assert.ok(growthRes.chart, 'expected followers growth chart');
    assert.equal(growthRes.chart.data.layout, 'line');
    assert.ok(growthRes.chart.data.series[0].values.includes(435));
  });

  it('executes render_chart LLM tool and attaches _chart spec', () => {
    const out = executeInsightsLlmTool(
      'render_chart',
      JSON.stringify({ kind: 'creator_score', days: 30 }),
      { nowIso: TEST_NOW_ISO }
    );
    assert.equal(out.ok, true);
    assert.ok(out._chart && typeof out._chart === 'object');
  });

  it('extracts up to 2 newChartRequests from article draft JSON', () => {
    const parsed = parseAdvisorArticleOutput(
      JSON.stringify({
        title: 'Monthly Momentum',
        tags: ['lora', 'recap'],
        bodyMarkdown: '## Recap\n\n[CHART:score_abc]\n\nSolid week overall.',
        newCharts: [
          { kind: 'creator_score', days: 30 },
          { kind: 'bar_compare', compareBy: 'models_downloads', days: 30 },
          { kind: 'growth', metric: 'followers', days: 30 },
        ],
      })
    );
    assert.equal(parsed.newChartRequests.length, 2);
    assert.equal(parsed.newChartRequests[0].kind, 'creator_score');
  });

  it('validates PNG magic bytes and rejects invalid payloads in uploadChartPngToCivitai', async () => {
    await assert.rejects(
      () => uploadChartPngToCivitai('', { apiKey: 'test-key' }),
      CivitaiArticleValidationError
    );
    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(32).fill(0)]).toString('base64');
    await assert.rejects(
      () => uploadChartPngToCivitai(`data:image/png;base64,${fakeJpeg}`, { apiKey: 'test-key' }),
      /valid PNG/i
    );
  });

  it('escapes XML in SVG markup and safely embeds https chart URLs into article HTML', () => {
    const chart: CivitaiAdvisorChartSpec = {
      id: 'bar_test1',
      kind: 'bar_compare',
      title: 'Top Models <script>alert(1)</script>',
      subtitle: 'Last 30d & more',
      data: {
        layout: 'bar',
        unit: 'dl',
        items: [
          { label: 'Model "A" & B', value: 120 },
          { label: 'Model C', value: 80 },
        ],
      },
    };

    const svg = buildAdvisorChartSvgMarkup(chart);
    assert.doesNotMatch(svg, /<script>/);
    assert.match(svg, /&lt;script&gt;/);
    assert.match(svg, /&amp;/);

    const htmlWithPlaceholder = '<p>Intro</p>\n<p>[CHART:bar_test1]</p>\n<p>[CHART:missing_id]</p>';
    const embedded = embedUploadedChartsIntoArticleHtml(htmlWithPlaceholder, [
      { chart, url: 'https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/uuid-123/original=true' },
      { chart: { ...chart, id: 'bad_url' }, url: 'javascript:alert(1)' },
    ]);

    assert.match(
      embedded,
      /<p><img src="https:\/\/image\.civitai\.com\/xG1nkqKTMzGDvpLrqFT7WA\/uuid-123\/original=true" alt="Top Models &lt;script&gt;alert\(1\)&lt;\/script&gt;" \/><\/p>/
    );
    assert.doesNotMatch(embedded, /\[CHART:/);
    assert.doesNotMatch(embedded, /javascript:/);
  });
});
