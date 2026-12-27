import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, runMigrations } from '../src/server/db.ts';
import {
  clearCivitaiUserProfileCache,
  readPersistedProfileCache,
  writePersistedProfileCache,
} from '../src/server/services/civitai/profile/civitaiUserProfileCache.ts';
import { syncLiveCivitaiProfileStats } from '../src/server/services/civitai/profile/civitaiLiveProfileStatsService.ts';
import {
  clearBuzzSyncLiveState,
  syncCivitaiBuzzLivePulse,
} from '../src/server/services/civitai/buzz/civitaiBuzzSyncService.ts';
import { ANALYTICS_ROLLUP_COOLDOWN_MS } from '../src/server/services/civitai/sync/civitaiTelemetryStateStore.ts';
import type { CivitaiUserProfileResponse } from '../src/shared/apiTypes.ts';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Civitai Live Pulse Sync (Profile Stats + Buzz Ledger)', () => {
  beforeEach(() => {
    runMigrations();
    clearCivitaiUserProfileCache();
    clearBuzzSyncLiveState();
    db.exec(`
      DELETE FROM civitai_creator_metric_snapshots;
      DELETE FROM civitai_buzz_transactions;
      DELETE FROM civitai_buzz_account_state;
    `);
  });

  it('updates followers in 1 userProfile.get call while preserving daily badges & leaderboards', async () => {
    const apiKey = 'live-pulse-key-1234';
    const keyPrefix = apiKey.slice(0, 8);
    const seededProfile = {
      hasCivitaiKey: true,
      connected: true,
      error: null,
      syncedAt: '2026-12-27T01:45:00.000Z',
      userId: 99,
      username: 'adamCreator',
      tier: 'pro',
      status: 'active',
      isMember: true,
      subscriptions: [],
      isOnboarded: true,
      muted: false,
      isModerator: false,
      createdAt: '2024-01-01T00:00:00.000Z',
      avatarUrl: null,
      coverImageUrl: null,
      bio: 'Creator bio',
      location: null,
      nameplate: null,
      badges: [{ id: 7, name: 'Daily Badge', imageUrl: null, animated: false }],
      leaderboardRanks: [{ id: 'overall', title: 'Overall', position: 42, score: 1200, domain: 'civitai.com' }],
      leaderboardRanksByDomain: {
        'civitai.com': [{ id: 'overall', title: 'Overall', position: 42, score: 1200, domain: 'civitai.com' }],
        'civitai.red': [],
      },
      links: [],
      stats: {
        uploadCount: 12,
        followerCount: 103,
        followingCount: 15,
        downloadCount: 5000,
        thumbsUpCount: 800,
        generationCount: 12000,
        tippedAmountCount: 400,
        leaderboardPosition: 42,
        leaderboardId: 'overall',
      },
      creatorScore: null,
      creatorScoreTier: null,
      creatorScoreTierAccent: null,
      profileUrl: 'https://civitai.com/user/adamCreator',
      accountSettingsUrl: 'https://civitai.com/user/account',
      couchySummary: {
        sharedPostsCount: 0,
        sharedImagesCount: 0,
        totalReactions: 0,
        totalComments: 0,
        ownUploadedModelsCount: 0,
        totalModelDownloads: 0,
        totalModelThumbsUp: 0,
      },
      eligibleCharacterStats: {
        totalEligibleCharacters: 0,
        sharedCharactersCount: 0,
        uploadedLorasCount: 0,
      },
    } as unknown as CivitaiUserProfileResponse;

    writePersistedProfileCache(keyPrefix, seededProfile);

    const fetchedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      fetchedUrls.push(String(input));
      return jsonResponse({
        result: {
          data: {
            json: {
              id: 99,
              username: 'adamCreator',
              stats: {
                followerCountAllTime: 105,
                followingCountAllTime: 15,
                uploadCountAllTime: 12,
                downloadCountAllTime: 5025,
                thumbsUpCountAllTime: 805,
                generationCountAllTime: 12040,
                tippedAmountCountAllTime: 400,
              },
            },
          },
        },
      });
    };

    const res = await syncLiveCivitaiProfileStats({ deps: { apiKey, fetchFn: mockFetch } });
    assert.equal(res.ran, true);
    assert.equal(res.changed, true);
    assert.equal(res.followerCount, 105);
    assert.equal(res.reason, 'updated');
    // Strictly 1 lightweight call (no leaderboards, no /api/v1/me, no MCP whoami)
    assert.equal(fetchedUrls.length, 1);
    assert.ok(fetchedUrls[0].includes('trpc/userProfile.get'));

    const persisted = readPersistedProfileCache(keyPrefix);
    assert.equal(persisted?.stats.followerCount, 105);
    assert.equal(persisted?.badges.length, 1);
    assert.equal(persisted?.leaderboardRanks[0]?.position, 42);

    const snap = db
      .prepare(
        `SELECT follower_count, download_count FROM civitai_creator_metric_snapshots ORDER BY id DESC LIMIT 1`
      )
      .get() as { follower_count: number; download_count: number } | undefined;
    assert.equal(snap?.follower_count, 105);
    assert.equal(snap?.download_count, 5025);
  });

  it('syncs Buzz ledger incrementally in live pulse and aligns analytics rollup to 15 minutes', async () => {
    assert.equal(ANALYTICS_ROLLUP_COOLDOWN_MS, 15 * 60 * 1000);

    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('buzz.getBuzzAccount')) {
        return jsonResponse({
          result: { data: { json: [{ type: 'yellow', balance: 2500, lifetimeBalance: 9000 }] } },
        });
      }
      if (url.includes('buzz.getPoolForecast')) {
        return jsonResponse({
          result: { data: { json: { poolSize: 1000000, poolValue: 1000, earned: 5000 } } },
        });
      }
      if (url.includes('buzz.getUserTransactions')) {
        return jsonResponse({
          result: {
            data: {
              json: {
                cursor: null,
                transactions: [
                  {
                    date: '2026-12-27T17:50:00.000Z',
                    type: 21,
                    amount: 150,
                    toAccountType: 'yellow',
                    description: 'Creator compensation',
                  },
                ],
              },
            },
          },
        });
      }
      return jsonResponse({ error: 'unexpected' }, 500);
    };

    const res = await syncCivitaiBuzzLivePulse({
      deps: {
        apiKey: 'buzz-live-key',
        fetchFn: mockFetch,
        nowIso: '2026-12-27T17:55:00.000Z',
      },
    });

    assert.equal(res.ran, true);
    assert.equal(res.changed, true);
    assert.equal(res.insertedRows, 1);
    assert.equal(res.rateLimited, false);
    assert.ok(calls.some((u) => u.includes('buzz.getBuzzAccount')));
    assert.ok(calls.some((u) => u.includes('buzz.getUserTransactions')));
  });
});
