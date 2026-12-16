import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, runMigrations } from '../src/server/db.ts';
import {
  categorizeBuzzTransaction,
  resolveTxType,
} from '../src/server/services/civitai/civitaiBuzzCategorizer.ts';
import { syncCivitaiBuzzLedger } from '../src/server/services/civitai/civitaiBuzzSyncService.ts';
import {
  buildCivitaiBuzzDashboard,
  queryCivitaiBuzzTransactions,
} from '../src/server/services/civitai/civitaiBuzzDashboardService.ts';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Civitai Buzz Categorizer, Sync & Dashboard', () => {
  beforeEach(() => {
    runMigrations();
    db.exec(`
      DELETE FROM civitai_buzz_transactions;
      DELETE FROM civitai_buzz_account_state;
    `);
  });

  it('categorizes Civitai transaction types and entity types into creator income/spend buckets', () => {
    assert.deepEqual(
      categorizeBuzzTransaction({
        amount: 420,
        txTypeCode: 21,
        entityType: null,
        description: 'Creator compensation',
        externalTxId: null,
      }),
      { direction: 'in', category: 'model_comp' }
    );

    assert.deepEqual(
      categorizeBuzzTransaction({
        amount: 250,
        txTypeCode: 0,
        entityType: 'Model',
        description: null,
        externalTxId: null,
      }),
      { direction: 'in', category: 'model_tips' }
    );

    assert.deepEqual(
      categorizeBuzzTransaction({
        amount: 100,
        txTypeCode: 0,
        entityType: 'Image',
        description: null,
        externalTxId: null,
      }),
      { direction: 'in', category: 'image_post_tips' }
    );

    assert.deepEqual(
      categorizeBuzzTransaction({
        amount: 150,
        txTypeCode: 0,
        entityType: 'Article',
        description: null,
        externalTxId: null,
      }),
      { direction: 'in', category: 'article_tips' }
    );

    assert.deepEqual(
      categorizeBuzzTransaction({
        amount: 500,
        txTypeCode: 19,
        entityType: 'ModelVersion',
        description: 'Early Access purchase',
        externalTxId: null,
      }),
      { direction: 'in', category: 'sales_early_access' }
    );

    assert.deepEqual(
      categorizeBuzzTransaction({
        amount: 75,
        txTypeCode: resolveTxType('unknown_28').code,
        entityType: null,
        description: 'App author fee',
        externalTxId: null,
      }),
      { direction: 'in', category: 'license_app_fees' }
    );

    assert.deepEqual(
      categorizeBuzzTransaction({
        amount: -60,
        txTypeCode: 2,
        entityType: null,
        description: 'Generation job',
        externalTxId: null,
      }),
      { direction: 'out', category: 'spend_generation' }
    );
  });

  it('syncs balances, pool forecast, and paginated ledger idempotently and aggregates categories', async () => {
    const nowIso = '2026-12-16T15:00:00.000Z';
    let txPagesFetched = 0;

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('buzz.getBuzzAccount')) {
        return jsonResponse({
          result: {
            data: {
              json: [
                { type: 'yellow', balance: 14500, lifetimeBalance: 82000 },
                { type: 'blue', balance: 320, lifetimeBalance: null },
              ],
            },
          },
        });
      }
      if (url.includes('buzz.getPoolForecast')) {
        return jsonResponse({
          result: {
            data: {
              json: { poolSize: 100_000_000, poolValue: 50_000, earned: 200_000 },
            },
          },
        });
      }
      if (url.includes('buzz.getUserTransactions')) {
        txPagesFetched += 1;
        if (url.includes('cursor-page-2')) {
          return jsonResponse({
            result: {
              data: {
                json: {
                  cursor: null,
                  transactions: [
                    {
                      date: '2026-12-14T10:00:00.000Z',
                      type: 19, // Sell
                      amount: 500,
                      fromAccountId: 77,
                      toAccountId: 1,
                      fromAccountType: 'yellow',
                      toAccountType: 'yellow',
                      description: 'Early Access unlock',
                      details: { entityType: 'ModelVersion', entityId: 9001 },
                      fromUser: { username: 'buyer_one' },
                    },
                    {
                      date: '2026-12-14T08:00:00.000Z',
                      type: 2, // Generation spend
                      amount: -120,
                      fromAccountId: 1,
                      toAccountId: 0,
                      fromAccountType: 'blue',
                      toAccountType: 'blue',
                      description: 'On-site generation',
                    },
                  ],
                },
              },
            },
          });
        }

        return jsonResponse({
          result: {
            data: {
              json: {
                cursor: 'cursor-page-2',
                transactions: [
                  {
                    date: '2026-12-16T09:00:00.000Z',
                    type: 21, // Compensation
                    amount: 1200,
                    fromAccountId: 0,
                    toAccountId: 1,
                    fromAccountType: 'yellow',
                    toAccountType: 'yellow',
                    description: 'Daily generation compensation',
                  },
                  {
                    date: '2026-12-15T18:30:00.000Z',
                    type: 0, // Tip on Image
                    amount: 200,
                    fromAccountId: 42,
                    toAccountId: 1,
                    fromAccountType: 'yellow',
                    toAccountType: 'yellow',
                    description: 'Love this render!',
                    details: { entityType: 'Image', entityId: 55501 },
                    fromUser: { username: 'fan_art' },
                  },
                  {
                    date: '2026-12-15T12:00:00.000Z',
                    type: 0, // Tip on Article
                    amount: 300,
                    fromAccountId: 99,
                    toAccountId: 1,
                    fromAccountType: 'yellow',
                    toAccountType: 'yellow',
                    description: 'Great guide',
                    details: { entityType: 'Article', entityId: 881 },
                    fromUser: { username: 'reader_two' },
                  },
                ],
              },
            },
          },
        });
      }
      return jsonResponse({ error: { message: 'Unexpected URL' } }, 404);
    };

    const syncRes = await syncCivitaiBuzzLedger({
      backfillDays: 30,
      forceFullRange: true,
      deps: { apiKey: 'test-key', fetchFn: mockFetch, nowIso, pagePacingMs: 0 },
    });

    assert.equal(syncRes.fetchedPages, 2);
    assert.equal(txPagesFetched, 2);
    assert.equal(syncRes.sync.totalCachedRows, 5);
    assert.equal(syncRes.rateLimited, false);

    // Re-running with identical data must not duplicate rows
    await syncCivitaiBuzzLedger({
      backfillDays: 30,
      forceFullRange: true,
      deps: { apiKey: 'test-key', fetchFn: mockFetch, nowIso, pagePacingMs: 0 },
    });
    const dashboard = buildCivitaiBuzzDashboard({
      period: '30d',
      accountType: 'all',
      nowMs: Date.parse(nowIso),
    });

    assert.equal(dashboard.sync.totalCachedRows, 5);
    assert.equal(dashboard.totalBalance, 14820);
    assert.equal(dashboard.poolForecast?.estimatedPayoutUsd, 100);
    assert.equal(dashboard.summary.earned, 2200);
    assert.equal(dashboard.summary.spent, 120);
    assert.equal(dashboard.summary.net, 2080);

    // Verify category breakdown splits Models, Sales, Articles, and Photos cleanly
    const byCat = Object.fromEntries(
      dashboard.incomeCategories.map((c) => [c.category, c.totalBuzz])
    );
    assert.equal(byCat.model_comp, 1200);
    assert.equal(byCat.sales_early_access, 500);
    assert.equal(byCat.article_tips, 300);
    assert.equal(byCat.image_post_tips, 200);

    // Verify ledger search and category filtering
    const articleRows = queryCivitaiBuzzTransactions({
      period: '30d',
      accountType: 'all',
      category: 'article_tips',
      nowMs: Date.parse(nowIso),
    });
    assert.equal(articleRows.total, 1);
    assert.equal(articleRows.items[0].counterparty, 'reader_two');
    assert.equal(articleRows.items[0].entityUrl, 'https://civitai.com/articles/881');

    const yellowOnly = buildCivitaiBuzzDashboard({
      period: '30d',
      accountType: 'yellow',
      nowMs: Date.parse(nowIso),
    });
    assert.equal(yellowOnly.summary.spent, 0);
    assert.equal(yellowOnly.summary.earned, 2200);
  });

  it('handles Civitai 429 rate-limits gracefully while preserving cached balances', async () => {
    const nowIso = '2026-12-16T15:00:00.000Z';
    const rateLimitedFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('buzz.getBuzzAccount')) {
        return jsonResponse({
          result: { data: { json: [{ type: 'yellow', balance: 5000 }] } },
        });
      }
      if (url.includes('buzz.getPoolForecast')) {
        return jsonResponse({ result: { data: { json: null } } });
      }
      return jsonResponse({ error: { json: { message: 'Too many requests' } } }, 429);
    };

    const res = await syncCivitaiBuzzLedger({
      deps: { apiKey: 'test-key', fetchFn: rateLimitedFetch, nowIso, pagePacingMs: 0 },
    });

    assert.equal(res.rateLimited, true);
    assert.ok(res.warning?.toLowerCase().includes('rate-limited'));

    const dash = buildCivitaiBuzzDashboard({
      period: '30d',
      accountType: 'all',
      nowMs: Date.parse(nowIso),
    });
    assert.equal(dash.totalBalance, 5000);
  });
});
