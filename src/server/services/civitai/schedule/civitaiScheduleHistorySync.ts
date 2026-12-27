import type Database from 'better-sqlite3';
import { db } from '../../../db.ts';
import {
  normalizeScheduleIso,
  recordCivitaiScheduledEvent,
  toDayKeyLocal,
} from './civitaiScheduleHistoryStore.ts';
import type {
  CivitaiDraftModelItem,
  CivitaiPastScheduledEventItem,
  CivitaiScheduledImagePostItem,
} from '../../../../shared/civitaiUploadTypes.ts';

interface ScheduleHistoryRow {
  event_key: string;
  kind: string;
  label: string;
  scheduled_at: string;
  status: string;
  target_type: string | null;
  model_id: number | null;
  version_id: number | null;
  model_type: string | null;
  base_model: string | null;
  url: string | null;
  wizard_url: string | null;
  civitai_post_id: number | null;
  image_id: number | null;
  image_count: number | null;
  character_name: string | null;
  filename: string | null;
  draft_url: string | null;
  published_url: string | null;
  image_available: number | null;
}

/**
 * Syncs currently active scheduled models/versions and scheduled Couchy image posts into
 * `civitai_schedule_history`, removes models reverted to Draft, and marks elapsed scheduled
 * events as `published` once they leave the active scheduled lists.
 */
export function syncActiveScheduledEventsToHistory(
  params: {
    drafts: CivitaiDraftModelItem[];
    scheduledImages: CivitaiScheduledImagePostItem[];
    nowMs?: number;
  },
  targetDb: Database.Database = db
): void {
  const nowMs = params.nowMs ?? Date.now();
  const activeKeys = new Set<string>();
  const revertedToDraftKeys = new Set<string>();

  try {
    const tx = targetDb.transaction(() => {
      // 1. Snapshot active scheduled image posts from Couchy
      for (const img of params.scheduledImages) {
        const key = `post-${img.civitaiPostId}`;
        activeKeys.add(key);
        const label =
          img.title.trim() ||
          img.characterName?.trim() ||
          img.filename.trim() ||
          `Image Post #${img.civitaiPostId}`;
        recordCivitaiScheduledEvent(
          {
            key,
            kind: 'image',
            label,
            scheduledAt: img.scheduledAt,
            status: 'scheduled',
            civitaiPostId: img.civitaiPostId,
            imageId: img.imageId,
            imageCount: img.imageCount,
            characterName: img.characterName,
            filename: img.filename,
            draftUrl: img.draftUrl ?? null,
          },
          targetDb
        );
      }

      // 2. Snapshot active scheduled models/versions (and detect ones reverted back to Draft)
      for (const item of params.drafts) {
        const modelStatus = item.status.toLowerCase();
        const scheduledVersions = item.versions.filter(
          (v) => v.status.toLowerCase() === 'scheduled' && Boolean(v.publishedAt)
        );
        const baseModel = item.versions[0]?.baseModel ?? null;

        if (modelStatus === 'scheduled') {
          if (item.publishedAt) {
            const key = `model-${item.id}`;
            activeKeys.add(key);
            recordCivitaiScheduledEvent(
              {
                key,
                kind: 'model',
                label: item.name,
                scheduledAt: item.publishedAt,
                status: 'scheduled',
                targetType: 'model',
                modelId: item.id,
                versionId: item.versions[0]?.id ?? null,
                modelType: item.type,
                baseModel,
                url: item.url,
                wizardUrl: item.wizardUrl,
                publishedUrl: item.url,
              },
              targetDb
            );
          } else if (scheduledVersions.length > 0) {
            const uniqueDays = new Set(
              scheduledVersions
                .map((v) => normalizeScheduleIso(v.publishedAt))
                .filter((iso): iso is string => Boolean(iso))
                .map((iso) => toDayKeyLocal(iso))
            );
            if (uniqueDays.size <= 1) {
              const key = `model-${item.id}`;
              activeKeys.add(key);
              recordCivitaiScheduledEvent(
                {
                  key,
                  kind: 'model',
                  label: item.name,
                  scheduledAt: scheduledVersions[0].publishedAt!,
                  status: 'scheduled',
                  targetType: 'model',
                  modelId: item.id,
                  versionId: item.versions[0]?.id ?? null,
                  modelType: item.type,
                  baseModel,
                  url: item.url,
                  wizardUrl: item.wizardUrl,
                  publishedUrl: item.url,
                },
                targetDb
              );
            } else {
              for (const ver of scheduledVersions) {
                const key = `version-${ver.id}`;
                activeKeys.add(key);
                const versionLabel = ver.name ? `${item.name} (${ver.name})` : item.name;
                recordCivitaiScheduledEvent(
                  {
                    key,
                    kind: 'model',
                    label: versionLabel,
                    scheduledAt: ver.publishedAt!,
                    status: 'scheduled',
                    targetType: 'version',
                    modelId: item.id,
                    versionId: ver.id,
                    modelType: item.type,
                    baseModel: ver.baseModel,
                    url: item.url,
                    wizardUrl: item.wizardUrl,
                    publishedUrl: `https://civitai.com/models/${item.id}?modelVersionId=${ver.id}`,
                  },
                  targetDb
                );
              }
            }
          }
          continue;
        }

        if (modelStatus === 'draft') {
          revertedToDraftKeys.add(`model-${item.id}`);
        }

        for (const ver of item.versions) {
          const verStatus = ver.status.toLowerCase();
          if (verStatus === 'scheduled' && ver.publishedAt) {
            const key = `version-${ver.id}`;
            activeKeys.add(key);
            const versionLabel = ver.name ? `${item.name} (${ver.name})` : item.name;
            recordCivitaiScheduledEvent(
              {
                key,
                kind: 'model',
                label: versionLabel,
                scheduledAt: ver.publishedAt,
                status: 'scheduled',
                targetType: 'version',
                modelId: item.id,
                versionId: ver.id,
                modelType: item.type,
                baseModel: ver.baseModel,
                url: item.url,
                wizardUrl: item.wizardUrl,
                publishedUrl: `https://civitai.com/models/${item.id}?modelVersionId=${ver.id}`,
              },
              targetDb
            );
          } else if (verStatus === 'draft') {
            revertedToDraftKeys.add(`version-${ver.id}`);
          }
        }
      }

      // 3. Remove items explicitly reverted back to Draft
      const deleteStmt = targetDb.prepare(
        `DELETE FROM civitai_schedule_history WHERE event_key = ? AND status = 'scheduled'`
      );
      for (const draftKey of revertedToDraftKeys) {
        if (!activeKeys.has(draftKey)) {
          deleteStmt.run(draftKey);
        }
      }

      // 4. Transition elapsed scheduled items that left Civitai's active scheduled feed -> published
      const pendingRows = targetDb
        .prepare(
          `SELECT event_key, kind, scheduled_at, model_id, version_id, civitai_post_id, url, published_url
           FROM civitai_schedule_history
           WHERE status = 'scheduled'`
        )
        .all() as Array<{
        event_key: string;
        kind: string;
        scheduled_at: string;
        model_id: number | null;
        version_id: number | null;
        civitai_post_id: number | null;
        url: string | null;
        published_url: string | null;
      }>;

      const markPublishedStmt = targetDb.prepare(
        `UPDATE civitai_schedule_history
         SET status = 'published',
             published_url = COALESCE(published_url, ?),
             updated_at = datetime('now')
         WHERE event_key = ?`
      );

      for (const row of pendingRows) {
        if (activeKeys.has(row.event_key)) continue;
        const ts = Date.parse(row.scheduled_at);
        if (!Number.isFinite(ts) || ts > nowMs) continue;

        const fallbackUrl =
          row.kind === 'image' && row.civitai_post_id
            ? `https://civitai.com/posts/${row.civitai_post_id}`
            : row.url ??
              (row.model_id
                ? row.version_id
                  ? `https://civitai.com/models/${row.model_id}?modelVersionId=${row.version_id}`
                  : `https://civitai.com/models/${row.model_id}`
                : null);

        markPublishedStmt.run(fallbackUrl, row.event_key);
      }
    });

    tx();
  } catch {
    // Ignore when table does not exist in minimal test fixtures
  }
}

/**
 * Lists past/published events originally scheduled through Couchy for display on the full
 * Civitai Schedule calendar (muted styling, read-only).
 */
export function listPastScheduledCivitaiEvents(
  targetDb: Database.Database = db,
  nowMs: number = Date.now()
): CivitaiPastScheduledEventItem[] {
  try {
    const rows = targetDb
      .prepare(
        `SELECT h.event_key,
                h.kind,
                h.label,
                h.scheduled_at,
                h.status,
                h.target_type,
                h.model_id,
                h.version_id,
                h.model_type,
                h.base_model,
                h.url,
                h.wizard_url,
                h.civitai_post_id,
                h.image_id,
                h.image_count,
                h.character_name,
                h.filename,
                h.draft_url,
                h.published_url,
                CASE WHEN i.id IS NOT NULL AND COALESCE(i.is_missing, 0) = 0 THEN 1 ELSE 0 END AS image_available
         FROM civitai_schedule_history h
         LEFT JOIN images i ON i.id = h.image_id
         ORDER BY h.scheduled_at ASC`
      )
      .all() as ScheduleHistoryRow[];

    const result: CivitaiPastScheduledEventItem[] = [];
    for (const row of rows) {
      const ts = Date.parse(row.scheduled_at);
      if (!Number.isFinite(ts)) continue;
      const isPublished = row.status === 'published';
      if (!isPublished && ts >= nowMs) continue;

      const kind: 'model' | 'image' = row.kind === 'image' ? 'image' : 'model';
      const targetType: 'model' | 'version' | null =
        row.target_type === 'version' ? 'version' : row.target_type === 'model' ? 'model' : null;
      const thumbnailUrl =
        kind === 'image' && row.image_id && row.image_available === 1
          ? `/api/images/${row.image_id}/thumbnail`
          : null;

      result.push({
        key: row.event_key,
        kind,
        label: row.label,
        scheduledAt: row.scheduled_at,
        status: isPublished ? 'published' : 'scheduled',
        targetType,
        modelId: row.model_id,
        versionId: row.version_id,
        modelType: row.model_type,
        baseModel: row.base_model,
        url: row.url,
        wizardUrl: row.wizard_url,
        civitaiPostId: row.civitai_post_id,
        imageId: row.image_id,
        imageCount: Math.max(1, Number(row.image_count || 1)),
        thumbnailUrl,
        characterName: row.character_name,
        filename: row.filename,
        draftUrl: row.draft_url,
        publishedUrl: row.published_url,
      });
    }

    return result;
  } catch {
    return [];
  }
}
