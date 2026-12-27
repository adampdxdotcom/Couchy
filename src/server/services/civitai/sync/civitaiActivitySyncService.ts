import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import { logger } from '../../../logger.ts';
import { notifyWorkspaceDataChanged } from '../../comfyuiLiveMonitor.ts';
import { createLazyMcpListCommentsFn, type ListCommentsFn } from '../core/civitaiCommentsService.ts';
import {
  autoMatchOwnCivitaiUploads,
  syncLinkedModelsCivitaiStats,
} from '../models/civitaiCreatorModelsService.ts';
import { getCivitaiUploadedModelsPerformance } from '../models/civitaiModelPerformanceService.ts';
import { syncDailyCivitaiProfileIfDue } from '../profile/civitaiUserProfileService.ts';
import { syncLiveCivitaiProfileStats } from '../profile/civitaiLiveProfileStatsService.ts';
import {
  clearBuzzSyncLiveState,
  syncCivitaiBuzzLivePulse,
} from '../buzz/civitaiBuzzSyncService.ts';
import {
  clearAccountCivitaiPostsState,
  syncAccountCivitaiPosts,
} from './civitaiAccountPostsService.ts';
import {
  needsReactionBreakdownBackfill,
  parseSqliteUtcMs,
} from './civitaiDraftStatsMapper.ts';
import {
  clearPostCommentFailureCooldowns,
  syncPostIdStats,
  type CivitaiActivitySyncDeps,
} from './civitaiPostStatsSyncService.ts';
import { listUnseenCivitaiActivity } from './civitaiUnseenActivityService.ts';
import { syncCivitaiTelemetryIfDue } from './civitaiTelemetryCollectorService.ts';

// Re-export moved helpers and services so existing routes, services, and tests keep stable imports
export {
  extractCivitaiPostStats,
  mapDraftRowToRecord,
  summarizeCivitaiDraftRows,
} from './civitaiDraftStatsMapper.ts';
export {
  listUnseenCivitaiActivity,
  markAllCivitaiActivitySeen,
  markCivitaiAccountPostSeen,
  markCivitaiActivitySeenForImage,
} from './civitaiUnseenActivityService.ts';
export {
  syncCivitaiActivityForImage,
  type CivitaiActivitySyncDeps,
} from './civitaiPostStatsSyncService.ts';

export const CIVITAI_STATS_REFRESH_INTERVAL_MS = 60 * 1000;
const DEFAULT_BACKGROUND_INTERVAL_MS = CIVITAI_STATS_REFRESH_INTERVAL_MS;
// Keep per-post cooldown below the 60s timer so 1-2s HTTP latency never skips alternating ticks
export const DEFAULT_POST_STATS_MIN_INTERVAL_MS = 45 * 1000;
const RECENT_DRAFTS_FOR_COMMENT_RECHECK = 8;
const HEAVY_MODEL_SWEEP_INTERVAL_MS = 15 * 60 * 1000;

let activitySyncTimer: ReturnType<typeof setInterval> | null = null;
let activityStartupTimer: ReturnType<typeof setTimeout> | null = null;
let isSyncRunning = false;
let lastHeavyModelSweepAt = 0;

function isCivitaiNotificationsEnabledInDb(): boolean {
  try {
    const row = db
      .prepare(`SELECT value FROM app_settings WHERE key = 'civitai_activity_notifications_enabled'`)
      .get() as { value: string } | undefined;
    return row ? row.value !== '0' : true;
  } catch {
    return true;
  }
}

interface PostsSweepResult {
  checkedPosts: number;
  changedPosts: number;
  checkedAccountPosts: number;
  changedAccountPosts: number;
  skippedDraftPosts: number;
  totalDraftPostIds: number;
  draftChangeNotes: string[];
  accountLogSummary: string;
}

/** Primary 1-minute path: syncs the creator's account feed and matching local drafts in ~3 REST calls. */
async function syncAccountFeedPhase(
  postDeps: CivitaiActivitySyncDeps
): Promise<PostsSweepResult> {
  const result: PostsSweepResult = {
    checkedPosts: 0,
    changedPosts: 0,
    checkedAccountPosts: 0,
    changedAccountPosts: 0,
    skippedDraftPosts: 0,
    totalDraftPostIds: 0,
    draftChangeNotes: [],
    accountLogSummary: 'account=error',
  };

  try {
    const acctRes = await syncAccountCivitaiPosts({ deps: postDeps });
    result.checkedAccountPosts = acctRes.checkedPosts;
    result.changedAccountPosts = acctRes.changedPosts;
    result.checkedPosts = acctRes.syncedLocalDraftPosts;
    result.changedPosts = acctRes.changedLocalDraftPosts;
    result.draftChangeNotes.push(...acctRes.localDraftChangeNotes);

    const userLabel = acctRes.username ? `@${acctRes.username}` : 'unresolved';
    const parts = [
      `account=${userLabel}`,
      `com=${acctRes.comStatus}(${acctRes.comImages}img)`,
      `red=${acctRes.redStatus}(${acctRes.redImages}img)`,
      `posts=${acctRes.checkedPosts}(drafts=${acctRes.syncedLocalDraftPosts})`,
      `changed=${acctRes.changedPosts + acctRes.changedLocalDraftPosts}`,
    ];
    if (acctRes.seededBaseline) parts.push('baseline=seeded');
    if (acctRes.topPostSummary) parts.push(`top=${acctRes.topPostSummary}`);
    const combinedChanges = [...acctRes.localDraftChangeNotes, ...acctRes.changeNotes].slice(0, 4);
    if (combinedChanges.length > 0) {
      parts.push(`[${combinedChanges.join(', ')}]`);
    }
    result.accountLogSummary = parts.join(' ');
  } catch (acctErr) {
    logger.warn('CivitaiSync', 'Failed to sync account-wide Civitai posts', acctErr);
  }

  return result;
}

/** Fallback per-draft loop used when the account feed is disabled (e.g. isolated draft tests). */
async function syncPerDraftFallbackPhase(
  minIntervalMs: number,
  notificationsEnabled: boolean,
  postDeps: CivitaiActivitySyncDeps,
  hasInjectedFetch: boolean
): Promise<PostsSweepResult> {
  const nowMs = Date.now();
  const rows = db
    .prepare('SELECT * FROM image_civitai_drafts ORDER BY id DESC')
    .all() as any[];

  const seenPosts = new Set<number>();
  let uniqueDraftIndex = 0;
  let checkedPosts = 0;
  let changedPosts = 0;
  let skippedDraftPosts = 0;
  const draftChangeNotes: string[] = [];

  for (const row of rows) {
    const postId = Number(row.civitai_post_id);
    if (!postId || seenPosts.has(postId)) continue;
    seenPosts.add(postId);
    const currentDraftIndex = uniqueDraftIndex;
    uniqueDraftIndex += 1;

    const lastSyncMs = parseSqliteUtcMs(row.stats_synced_at);
    if (
      !needsReactionBreakdownBackfill(row) &&
      minIntervalMs > 0 &&
      lastSyncMs > 0 &&
      nowMs - lastSyncMs < minIntervalMs
    ) {
      skippedDraftPosts += 1;
      continue;
    }

    const prevR = Number(row.reaction_count || 0);
    const prevC = Number(row.comment_count || 0);
    const changed = await syncPostIdStats(postId, row, postDeps, {
      syncComments: true,
      forceCommentCheck: false,
      allowPeriodicCommentCheck: currentDraftIndex < RECENT_DRAFTS_FOR_COMMENT_RECHECK,
    });
    checkedPosts += 1;
    if (changed) {
      changedPosts += 1;
      if (draftChangeNotes.length < 4) {
        const updated = db
          .prepare(
            `SELECT reaction_count, comment_count FROM image_civitai_drafts WHERE civitai_post_id = ? LIMIT 1`
          )
          .get(postId) as { reaction_count?: number; comment_count?: number } | undefined;
        draftChangeNotes.push(
          `#${postId} R:${prevR}->${Number(updated?.reaction_count ?? prevR)} C:${prevC}->${Number(updated?.comment_count ?? prevC)}`
        );
      }
    }

    if (!hasInjectedFetch) {
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  return {
    checkedPosts,
    changedPosts,
    checkedAccountPosts: 0,
    changedAccountPosts: 0,
    skippedDraftPosts,
    totalDraftPostIds: seenPosts.size,
    draftChangeNotes,
    accountLogSummary: notificationsEnabled ? 'account=skipped' : 'notifications=OFF',
  };
}

/**
 * Runs the once-daily 5:45 PM PT full profile/badges/leaderboard sync when due,
 * and otherwise executes a 1-request live pulse for followers & creator totals.
 */
async function syncProfilePhase(): Promise<string> {
  try {
    const dailyRes = await syncDailyCivitaiProfileIfDue();
    if (dailyRes.ran) {
      if (dailyRes.connected) {
        notifyWorkspaceDataChanged();
      }
      return `profile=daily(${dailyRes.reason})`;
    }
    const liveRes = await syncLiveCivitaiProfileStats();
    if (liveRes.changed) {
      notifyWorkspaceDataChanged();
    }
    const fLabel = liveRes.followerCount !== null ? `f=${liveRes.followerCount}` : 'f=?';
    return `profile=live(${fLabel},${liveRes.reason})`;
  } catch (profErr) {
    logger.warn('CivitaiSync', 'Failed Civitai profile sync phase', profErr);
    return 'profile=err';
  }
}

/** Runs the 1-minute live Buzz balance + incremental transaction ledger sync (with 429 backoff). */
async function syncBuzzPhase(): Promise<string> {
  try {
    const buzzRes = await syncCivitaiBuzzLivePulse();
    if (buzzRes.skippedReason === 'rate_limited') {
      return 'buzz=backoff(429)';
    }
    if (!buzzRes.ran) {
      return 'buzz=skip';
    }
    if (buzzRes.changed) {
      notifyWorkspaceDataChanged();
    }
    return buzzRes.rateLimited
      ? `buzz=429(+${buzzRes.insertedRows})`
      : `buzz=ok(+${buzzRes.insertedRows})`;
  } catch (buzzErr) {
    logger.warn('CivitaiSync', 'Failed Civitai Buzz ledger sync phase', buzzErr);
    return 'buzz=err';
  }
}

/** Refreshes uploaded model performance every minute and throttles full catalog sweeps to 10 min. */
async function syncModelsPhase(
  minIntervalMs: number | undefined,
  deps: { fetchFn?: typeof fetch; listCommentsFn?: ListCommentsFn }
): Promise<{
  checkedModels: number;
  changedModels: number;
  newlyLinkedModels: number;
  modelLogSummary: string;
}> {
  let checkedModels = 0;
  let changedModels = 0;
  let newlyLinkedModels = 0;
  let modelLogSummary = 'models=skip';

  try {
    const perf = await getCivitaiUploadedModelsPerformance({
      forceRefresh: false,
      deps,
    });
    const totalDownloads = perf.items.reduce(
      (sum, m) => sum + Number(m.stats?.downloadCount || 0),
      0
    );
    modelLogSummary = `models=${perf.items.length}(dl=${totalDownloads})`;
  } catch (snapErr) {
    modelLogSummary = 'models=err';
    logger.warn('CivitaiSync', 'Failed to record uploaded model metric snapshots', snapErr);
  }

  const isHeavySweepDue =
    minIntervalMs === 0 ||
    lastHeavyModelSweepAt === 0 ||
    Date.now() - lastHeavyModelSweepAt >= HEAVY_MODEL_SWEEP_INTERVAL_MS;

  if (isHeavySweepDue) {
    lastHeavyModelSweepAt = Date.now();
    const matchRes = await autoMatchOwnCivitaiUploads({ deps });
    newlyLinkedModels = matchRes.newlyLinkedCount;

    const modelStatsRes = await syncLinkedModelsCivitaiStats({
      minIntervalMs: minIntervalMs === 0 ? 0 : HEAVY_MODEL_SWEEP_INTERVAL_MS,
      deps,
    });
    checkedModels = modelStatsRes.checkedModels;
    changedModels = modelStatsRes.changedModels;

    if (changedModels > 0 || newlyLinkedModels > 0) {
      notifyWorkspaceDataChanged();
    }
  }

  return { checkedModels, changedModels, newlyLinkedModels, modelLogSummary };
}

/**
 * Sweeps shared Civitai posts and own uploaded model stats every minute in the background,
 * while throttling heavier full-catalog model/comment sweeps so 1-minute stats stay fast and reliable.
 */
export async function syncAllCivitaiShareActivity(options?: {
  minIntervalMs?: number;
  includeModels?: boolean;
  includeAccountPosts?: boolean;
  deps?: CivitaiActivitySyncDeps;
}): Promise<{
  checkedPosts: number;
  changedPosts: number;
  checkedAccountPosts?: number;
  changedAccountPosts?: number;
  checkedModels?: number;
  changedModels?: number;
  newlyLinkedModels?: number;
}> {
  if (isSyncRunning) {
    logger.warn('CivitaiSync', 'Poll skipped (previous sync still running)');
    return { checkedPosts: 0, changedPosts: 0 };
  }
  if (!options?.deps?.fetchFn && !appConfig.civitaiApiKey?.trim()) {
    logger.info('CivitaiSync', 'Poll skipped (no Civitai API key configured)');
    return { checkedPosts: 0, changedPosts: 0 };
  }

  const pollStartedAt = Date.now();
  const notificationsEnabled = isCivitaiNotificationsEnabledInDb();
  isSyncRunning = true;
  let checkedPosts = 0;
  let changedPosts = 0;
  let checkedAccountPosts = 0;
  let changedAccountPosts = 0;

  try {
    const minIntervalMs = options?.minIntervalMs ?? DEFAULT_POST_STATS_MIN_INTERVAL_MS;
    const hasInjectedFetch = Boolean(options?.deps?.fetchFn);

    // Reuse one MCP session across all posts/models that need comment updates during this sweep
    const sharedListCommentsFn =
      options?.deps?.listCommentsFn ??
      createLazyMcpListCommentsFn({
        apiKey: appConfig.civitaiApiKey,
        fetchFn: options?.deps?.fetchFn,
      });
    const postDeps: CivitaiActivitySyncDeps = {
      fetchFn: options?.deps?.fetchFn,
      listCommentsFn: sharedListCommentsFn,
      whoAmIFn: options?.deps?.whoAmIFn,
    };

    const shouldSyncAccountPosts =
      (options?.includeAccountPosts ?? (!hasInjectedFetch || Boolean(options?.deps?.whoAmIFn))) &&
      notificationsEnabled;

    const postsRes = shouldSyncAccountPosts
      ? await syncAccountFeedPhase(postDeps)
      : await syncPerDraftFallbackPhase(
          minIntervalMs,
          notificationsEnabled,
          postDeps,
          hasInjectedFetch
        );

    checkedPosts = postsRes.checkedPosts;
    changedPosts = postsRes.changedPosts;
    checkedAccountPosts = postsRes.checkedAccountPosts;
    changedAccountPosts = postsRes.changedAccountPosts;

    if (changedPosts > 0 || changedAccountPosts > 0) {
      notifyWorkspaceDataChanged();
    }

    const profileLogSummary = !hasInjectedFetch ? await syncProfilePhase() : 'profile=skip';
    const buzzLogSummary = !hasInjectedFetch ? await syncBuzzPhase() : 'buzz=skip';

    // Run 15-minute Analytics Rollup telemetry collectors when due
    if (!hasInjectedFetch) {
      await syncCivitaiTelemetryIfDue()
        .then((sweep) => {
          if (sweep.insertedTotal > 0) {
            notifyWorkspaceDataChanged();
          }
        })
        .catch(() => {});
    }

    const shouldSyncModels =
      (options?.includeModels ?? !hasInjectedFetch) && notificationsEnabled;
    const modelsRes = shouldSyncModels
      ? await syncModelsPhase(options?.minIntervalMs, {
          fetchFn: options?.deps?.fetchFn,
          listCommentsFn: sharedListCommentsFn,
        })
      : { checkedModels: 0, changedModels: 0, newlyLinkedModels: 0, modelLogSummary: 'models=skip' };

    const unseenItems = listUnseenCivitaiActivity();
    const unseenLocal = unseenItems.filter((i) => i.imageId !== null).length;
    const unseenAccount = unseenItems.length - unseenLocal;
    const durationMs = Date.now() - pollStartedAt;

    if (shouldSyncAccountPosts) {
      logger.info(
        'CivitaiSync',
        `Poll (${durationMs}ms) | ${postsRes.accountLogSummary} | unseen=${unseenItems.length}(${unseenLocal} local, ${unseenAccount} acct) | ${modelsRes.modelLogSummary} | ${profileLogSummary} | ${buzzLogSummary}`
      );
    } else {
      const draftSummary = [
        `drafts=${checkedPosts}/${postsRes.totalDraftPostIds}`,
        postsRes.skippedDraftPosts > 0 ? `(cooldownSkip=${postsRes.skippedDraftPosts})` : '',
        `changed=${changedPosts}`,
        postsRes.draftChangeNotes.length > 0 ? `[${postsRes.draftChangeNotes.join(', ')}]` : '',
      ]
        .filter(Boolean)
        .join(' ');
      logger.info(
        'CivitaiSync',
        `Poll (${durationMs}ms) | ${draftSummary} | ${postsRes.accountLogSummary} | unseen=${unseenItems.length}(${unseenLocal} local, ${unseenAccount} acct) | ${modelsRes.modelLogSummary}`
      );
    }

    return {
      checkedPosts,
      changedPosts,
      checkedAccountPosts,
      changedAccountPosts,
      checkedModels: modelsRes.checkedModels,
      changedModels: modelsRes.changedModels,
      newlyLinkedModels: modelsRes.newlyLinkedModels,
    };
  } catch (err) {
    logger.warn('CivitaiSync', 'Background Civitai activity check failed', err);
  } finally {
    isSyncRunning = false;
  }

  return { checkedPosts, changedPosts, checkedAccountPosts, changedAccountPosts };
}

/**
 * Starts the 1-minute background scheduler checking shared Civitai posts, account-wide
 * Civitai posts, and uploaded model stats for publish state, reactions, downloads, and comments.
 */
export function startCivitaiActivityScheduler(): void {
  if (activitySyncTimer) return;

  logger.info(
    'CivitaiSync',
    `Started ${Math.round(DEFAULT_BACKGROUND_INTERVAL_MS / 1000)}s Civitai poll scheduler (first poll in 10s)`
  );

  activityStartupTimer = setTimeout(() => {
    syncAllCivitaiShareActivity().catch(() => {});
  }, 10_000);

  activitySyncTimer = setInterval(() => {
    syncAllCivitaiShareActivity().catch(() => {});
  }, DEFAULT_BACKGROUND_INTERVAL_MS);
}

/**
 * Stops any active Civitai activity background timers on server shutdown.
 */
export function stopCivitaiActivityScheduler(): void {
  if (activityStartupTimer) {
    clearTimeout(activityStartupTimer);
    activityStartupTimer = null;
  }
  if (activitySyncTimer) {
    clearInterval(activitySyncTimer);
    activitySyncTimer = null;
  }
  lastHeavyModelSweepAt = 0;
  clearBuzzSyncLiveState();
  clearPostCommentFailureCooldowns();
  clearAccountCivitaiPostsState();
}
