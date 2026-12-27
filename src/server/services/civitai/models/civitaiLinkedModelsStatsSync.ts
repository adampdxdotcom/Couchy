import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import { parseUtcMs as parseSqliteUtcMs } from '../core/civitaiParseUtils.ts';
import {
  createLazyMcpListCommentsFn,
  fetchModelCommentsViaMcp,
} from '../core/civitaiCommentsService.ts';
import {
  fetchCivitaiJsonWithFallback,
  fetchCivitaiParentModelWithDomain,
  getCivitaiHeaders,
  parseIdsFromCivitaiUrl,
  type CivitaiDomain,
} from '../core/civitaiHttpAndParse.ts';
import {
  extractCivitaiCreatorUsername,
  extractCivitaiModelStats,
  parseCivitaiCommentsJson,
  parseCivitaiStatsJson,
} from './civitaiModelStatsHelper.ts';
import {
  autoEnableCivitaiShareForModel,
  resolveCivitaiModelLiveStatus,
} from '../sharing/civitaiAutoShareService.ts';
import {
  resolveAuthenticatedCivitaiUsername,
  type CivitaiCreatorModelsDeps,
} from '../profile/civitaiCreatorAccountService.ts';
import type {
  CivitaiCommentRecord,
  CivitaiModelStatsSummary,
} from '../../../../shared/apiTypes.ts';

/**
 * Refreshes Civitai model/version stats, creator attribution, and MCP model comments for linked models.
 */
export async function syncLinkedModelsCivitaiStats(options?: {
  minIntervalMs?: number;
  onlyModelId?: number;
  deps?: CivitaiCreatorModelsDeps;
}): Promise<{
  checkedModels: number;
  changedModels: number;
  latestStats?: CivitaiModelStatsSummary | null;
  latestComments?: CivitaiCommentRecord[];
  creatorUsername?: string | null;
  isOwnUpload?: boolean;
  syncedAt?: string | null;
}> {
  const minIntervalMs = options?.minIntervalMs ?? 10 * 60 * 1000;
  const rows = options?.onlyModelId
    ? (db.prepare(`SELECT * FROM models WHERE id = ?`).all(options.onlyModelId) as any[])
    : (db
        .prepare(
          `SELECT * FROM models
           WHERE civitai_id IS NOT NULL
              OR civitai_version_id IS NOT NULL
              OR civitai_url IS NOT NULL`
        )
        .all() as any[]);

  const accountUsername = await resolveAuthenticatedCivitaiUsername({ deps: options?.deps });
  const headers = getCivitaiHeaders();
  const key = (options?.deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  // Reuse a single MCP session across all models needing comment refreshes in this sweep
  const sharedListCommentsFn =
    options?.deps?.listCommentsFn ??
    createLazyMcpListCommentsFn({ apiKey: key, fetchFn: options?.deps?.fetchFn });
  const fetchOpts = {
    fetchFn: options?.deps?.fetchFn,
    bypassCache: true,
  };

  let checkedModels = 0;
  let changedModels = 0;
  let latestStats: CivitaiModelStatsSummary | null = null;
  let latestComments: CivitaiCommentRecord[] = [];
  let latestCreator: string | null = null;
  let latestIsOwn = false;
  let latestSyncedAt: string | null = null;
  const nowMs = Date.now();

  for (const row of rows) {
    const lastSyncMs = parseSqliteUtcMs(row.civitai_stats_synced_at);
    if (minIntervalMs > 0 && lastSyncMs > 0 && nowMs - lastSyncMs < minIntervalMs) {
      continue;
    }

    const parsedUrl = parseIdsFromCivitaiUrl(row.civitai_url || row.download_url);
    const modelId = row.civitai_id || parsedUrl.modelId;
    const versionId = row.civitai_version_id || parsedUrl.versionId;
    const preferredDomain: CivitaiDomain = parsedUrl.domain || 'civitai.com';
    if (!modelId && !versionId) continue;

    let versionObj: any = null;
    let modelObj: any = null;
    let resolvedDomain: CivitaiDomain = preferredDomain;

    if (versionId) {
      const vRes = await fetchCivitaiJsonWithFallback(
        `/api/v1/model-versions/${encodeURIComponent(String(versionId))}`,
        headers,
        resolvedDomain,
        8000,
        fetchOpts
      );
      if (vRes?.data) {
        versionObj = vRes.data;
        resolvedDomain = vRes.domain;
      }
    }

    const effectiveModelId = versionObj?.modelId || modelId;
    if (effectiveModelId) {
      const mRes = await fetchCivitaiParentModelWithDomain(
        effectiveModelId,
        headers,
        resolvedDomain,
        fetchOpts
      );
      modelObj = mRes.model;
      resolvedDomain = mRes.domain;
    }

    if (!modelObj && !versionObj) continue;
    checkedModels++;

    if (!versionObj && Array.isArray(modelObj?.modelVersions) && modelObj.modelVersions.length > 0) {
      versionObj = modelObj.modelVersions[0];
    }

    const stats = extractCivitaiModelStats(modelObj, versionObj);
    const creator =
      extractCivitaiCreatorUsername(modelObj, versionObj) || row.civitai_creator_username || null;
    const isOwn = Boolean(
      row.is_own_civitai_upload ||
        (creator && accountUsername && creator.toLowerCase() === accountUsername.toLowerCase())
    );

    const prevStats = parseCivitaiStatsJson(row.civitai_stats_json);
    const prevComments = parseCivitaiCommentsJson(row.civitai_comments_json);
    let nextComments = prevComments;
    let commentsChanged = false;

    const canQueryComments = Boolean(sharedListCommentsFn);
    const numericModelId = Number(effectiveModelId || modelObj?.id || 0);
    const commentCountChanged = stats.commentCount !== (prevStats?.commentCount ?? 0);
    const needsInitialComments =
      !row.civitai_comments_json && (stats.commentCount > 0 || Boolean(options?.onlyModelId));

    if (
      canQueryComments &&
      Number.isInteger(numericModelId) &&
      numericModelId > 0 &&
      (commentCountChanged || needsInitialComments)
    ) {
      const commentRes = await fetchModelCommentsViaMcp({
        modelId: numericModelId,
        domain: resolvedDomain,
        apiKey: key,
        fetchFn: options?.deps?.fetchFn,
        listCommentsFn: sharedListCommentsFn,
      });
      if (commentRes.ok) {
        nextComments = commentRes.comments;
        commentsChanged =
          JSON.stringify(nextComments) !== (row.civitai_comments_json || null);
      }
    }

    const nextStatsJson = JSON.stringify(stats);
    const nextCommentsJson = JSON.stringify(nextComments);
    const liveStatus = resolveCivitaiModelLiveStatus(modelObj, versionObj);
    const prevStatus = String(row.civitai_model_status || '').trim().toLowerCase();
    const statsChanged = nextStatsJson !== (row.civitai_stats_json || null);
    const creatorChanged =
      creator !== (row.civitai_creator_username || null) ||
      (isOwn ? 1 : 0) !== Number(row.is_own_civitai_upload || 0);

    db.prepare(
      `UPDATE models
       SET civitai_id = COALESCE(?, civitai_id),
           civitai_version_id = COALESCE(?, civitai_version_id),
           civitai_model_status = COALESCE(?, civitai_model_status),
           civitai_creator_username = COALESCE(?, civitai_creator_username),
           is_own_civitai_upload = CASE WHEN ? = 1 THEN 1 ELSE is_own_civitai_upload END,
           civitai_stats_json = ?,
           civitai_comments_json = CASE WHEN ? = 1 THEN ? ELSE civitai_comments_json END,
           civitai_stats_synced_at = datetime('now')
       WHERE id = ?`
    ).run(
      effectiveModelId ? String(effectiveModelId) : null,
      versionObj?.id ? String(versionObj.id) : null,
      liveStatus,
      creator,
      isOwn ? 1 : 0,
      nextStatsJson,
      commentsChanged ? 1 : 0,
      nextCommentsJson,
      row.id
    );

    // Only auto-enable when a previously Draft/Scheduled release transitions live (no one-time sweep on legacy rows)
    if (liveStatus === 'Published' && (prevStatus === 'draft' || prevStatus === 'scheduled')) {
      autoEnableCivitaiShareForModel({
        modelId: row.id,
        civitaiModelId: effectiveModelId,
        civitaiVersionId: versionObj?.id,
        filename: row.filename,
        reason: 'scheduled-went-live',
      });
    }

    if (statsChanged || commentsChanged || creatorChanged) {
      changedModels++;
    }

    latestStats = stats;
    latestComments = nextComments;
    latestCreator = creator;
    latestIsOwn = isOwn;
    latestSyncedAt = new Date().toISOString();

    if (!options?.deps?.fetchFn && rows.length > 1) {
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  return {
    checkedModels,
    changedModels,
    latestStats,
    latestComments,
    creatorUsername: latestCreator,
    isOwnUpload: latestIsOwn,
    syncedAt: latestSyncedAt,
  };
}
