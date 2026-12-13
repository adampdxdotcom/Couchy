import { db } from '../../db.ts';
import type { CivitaiUploadedModelVersionMetric } from '../../../shared/civitaiPerformanceTypes.ts';

const HEARTBEAT_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface PostMetricSnapshotInput {
  postId: number;
  domain: string;
  imageCount: number;
  reactionCount: number;
  heartCount: number;
  likeCount: number;
  laughCount: number;
  cryCount: number;
  commentCount: number;
}

export interface ModelVersionSnapshotBatchItem {
  civitaiId: string;
  versions: Pick<
    CivitaiUploadedModelVersionMetric,
    'versionId' | 'versionName' | 'baseModel' | 'downloadCount' | 'thumbsUpCount' | 'thumbsDownCount'
  >[];
}

function parseUtcMs(raw: string | null | undefined): number {
  if (!raw || !String(raw).trim()) return 0;
  const s = String(raw).trim();
  const normalized = s.includes('T') ? (s.endsWith('Z') ? s : `${s}Z`) : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Updates the shared collector state table for piggybacked (zero-extra-API) snapshot writers.
 */
function touchPiggybackCollectorState(
  sourceKey: 'post_snapshots' | 'version_snapshots',
  nowIso: string,
  insertedCount: number
): void {
  db.prepare(
    `INSERT INTO civitai_telemetry_collector_state (
       source_key, status, last_attempt_at, last_success_at, next_due_at, items_last_run, last_error
     ) VALUES (?, 'active', ?, ?, NULL, ?, NULL)
     ON CONFLICT(source_key) DO UPDATE SET
       status = 'active',
       last_attempt_at = excluded.last_attempt_at,
       last_success_at = excluded.last_success_at,
       items_last_run = excluded.items_last_run,
       last_error = NULL`
  ).run(sourceKey, nowIso, nowIso, insertedCount);
}

/**
 * Persists deduplicated per-post metric snapshots from the 60s account feed sweep
 * (write-on-change or 6-hour heartbeat) with zero additional Civitai API requests.
 */
export function recordCivitaiPostMetricSnapshots(
  posts: PostMetricSnapshotInput[],
  nowIso: string = new Date().toISOString()
): { insertedCount: number } {
  if (posts.length === 0) return { insertedCount: 0 };

  const nowMs = parseUtcMs(nowIso) || Date.now();
  const selectLatest = db.prepare(
    `SELECT captured_at, image_count, reaction_count, heart_count, like_count,
            laugh_count, cry_count, comment_count
     FROM civitai_post_metric_snapshots
     WHERE civitai_post_id = ?
     ORDER BY captured_at DESC, id DESC
     LIMIT 1`
  );
  const insertStmt = db.prepare(
    `INSERT INTO civitai_post_metric_snapshots (
       civitai_post_id, captured_at, domain, image_count,
       reaction_count, heart_count, like_count, laugh_count, cry_count, comment_count
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  let insertedCount = 0;
  const tx = db.transaction((records: PostMetricSnapshotInput[]) => {
    for (const p of records) {
      const postId = Number(p.postId);
      if (!Number.isFinite(postId) || postId <= 0) continue;

      const imageCount = Math.max(1, Number(p.imageCount || 1));
      const reactionCount = Math.max(0, Number(p.reactionCount || 0));
      const heartCount = Math.max(0, Number(p.heartCount || 0));
      const likeCount = Math.max(0, Number(p.likeCount || 0));
      const laughCount = Math.max(0, Number(p.laughCount || 0));
      const cryCount = Math.max(0, Number(p.cryCount || 0));
      const commentCount = Math.max(0, Number(p.commentCount || 0));

      const latest = selectLatest.get(postId) as
        | {
            captured_at: string;
            image_count: number;
            reaction_count: number;
            heart_count: number;
            like_count: number;
            laugh_count: number;
            cry_count: number;
            comment_count: number;
          }
        | undefined;

      const changed =
        !latest ||
        Number(latest.image_count) !== imageCount ||
        Number(latest.reaction_count) !== reactionCount ||
        Number(latest.heart_count) !== heartCount ||
        Number(latest.like_count) !== likeCount ||
        Number(latest.laugh_count) !== laughCount ||
        Number(latest.cry_count) !== cryCount ||
        Number(latest.comment_count) !== commentCount;

      const lastMs = latest ? parseUtcMs(latest.captured_at) : 0;
      const heartbeatDue = !latest || (lastMs > 0 && nowMs - lastMs >= HEARTBEAT_INTERVAL_MS);

      if (changed || heartbeatDue) {
        insertStmt.run(
          postId,
          nowIso,
          p.domain || 'civitai.com',
          imageCount,
          reactionCount,
          heartCount,
          likeCount,
          laughCount,
          cryCount,
          commentCount
        );
        insertedCount += 1;
      }
    }
    touchPiggybackCollectorState('post_snapshots', nowIso, insertedCount);
  });

  tx(posts);
  return { insertedCount };
}

/**
 * Persists deduplicated per-version model metric snapshots alongside parent model sweeps
 * so v1 vs. v2 and cross-base-model adoption can be tracked without extra API calls.
 */
export function recordCivitaiModelVersionMetricSnapshots(
  models: ModelVersionSnapshotBatchItem[],
  nowIso: string = new Date().toISOString()
): { insertedCount: number } {
  if (models.length === 0) return { insertedCount: 0 };

  const nowMs = parseUtcMs(nowIso) || Date.now();
  const selectLatest = db.prepare(
    `SELECT captured_at, download_count, thumbs_up_count, thumbs_down_count
     FROM civitai_model_version_metric_snapshots
     WHERE civitai_version_id = ?
     ORDER BY captured_at DESC, id DESC
     LIMIT 1`
  );
  const insertStmt = db.prepare(
    `INSERT INTO civitai_model_version_metric_snapshots (
       civitai_model_id, civitai_version_id, version_name, base_model,
       captured_at, download_count, thumbs_up_count, thumbs_down_count
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  let insertedCount = 0;
  const tx = db.transaction((records: ModelVersionSnapshotBatchItem[]) => {
    for (const model of records) {
      const modelId = String(model.civitaiId || '').trim();
      if (!modelId) continue;

      for (const ver of model.versions || []) {
        const versionId = String(ver.versionId || '').trim();
        if (!versionId) continue;

        const downloadCount = Math.max(0, Number(ver.downloadCount || 0));
        const thumbsUpCount = Math.max(0, Number(ver.thumbsUpCount || 0));
        const thumbsDownCount = Math.max(0, Number(ver.thumbsDownCount || 0));

        const latest = selectLatest.get(versionId) as
          | {
              captured_at: string;
              download_count: number;
              thumbs_up_count: number;
              thumbs_down_count: number;
            }
          | undefined;

        const changed =
          !latest ||
          Number(latest.download_count) !== downloadCount ||
          Number(latest.thumbs_up_count) !== thumbsUpCount ||
          Number(latest.thumbs_down_count) !== thumbsDownCount;

        const lastMs = latest ? parseUtcMs(latest.captured_at) : 0;
        const heartbeatDue = !latest || (lastMs > 0 && nowMs - lastMs >= HEARTBEAT_INTERVAL_MS);

        if (changed || heartbeatDue) {
          insertStmt.run(
            modelId,
            versionId,
            ver.versionName || null,
            ver.baseModel || null,
            nowIso,
            downloadCount,
            thumbsUpCount,
            thumbsDownCount
          );
          insertedCount += 1;
        }
      }
    }
    touchPiggybackCollectorState('version_snapshots', nowIso, insertedCount);
  });

  tx(models);
  return { insertedCount };
}
