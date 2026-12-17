import type Database from 'better-sqlite3';
import { db } from '../../db.ts';
import type {
  CivitaiDraftModelItem,
  CivitaiPastScheduledEventItem,
  CivitaiScheduledImagePostItem,
} from '../../../shared/civitaiUploadTypes.ts';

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

interface PostHistorySourceRow {
  civitai_post_id: number;
  image_id: number;
  title: string | null;
  scheduled_at: string | null;
  draft_url: string | null;
  published_url: string | null;
  filename: string | null;
  character_name: string | null;
}

export interface RecordScheduledEventInput {
  key: string;
  kind: 'model' | 'image';
  label: string;
  scheduledAt: string;
  status?: 'scheduled' | 'published';
  targetType?: 'model' | 'version' | null;
  modelId?: number | null;
  versionId?: number | null;
  modelType?: string | null;
  baseModel?: string | null;
  url?: string | null;
  wizardUrl?: string | null;
  civitaiPostId?: number | null;
  imageId?: number | null;
  imageCount?: number;
  characterName?: string | null;
  filename?: string | null;
  draftUrl?: string | null;
  publishedUrl?: string | null;
}

function normalizeIso(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function toDayKeyLocal(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Upserts a Couchy-scheduled model/version or image post into `civitai_schedule_history`. */
export function recordCivitaiScheduledEvent(
  input: RecordScheduledEventInput,
  targetDb: Database.Database = db
): void {
  const iso = normalizeIso(input.scheduledAt);
  if (!iso || !input.key.trim()) return;

  const cleanLabel = input.label.trim() || input.key;
  const status = input.status === 'published' ? 'published' : 'scheduled';
  const imageCount = Math.max(1, Number(input.imageCount || 1));

  try {
    targetDb
      .prepare(
        `INSERT INTO civitai_schedule_history (
           event_key, kind, label, scheduled_at, status,
           target_type, model_id, version_id, model_type, base_model, url, wizard_url,
           civitai_post_id, image_id, image_count, character_name, filename, draft_url, published_url,
           updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(event_key) DO UPDATE SET
           kind = excluded.kind,
           label = CASE WHEN excluded.label != '' AND excluded.label != excluded.event_key THEN excluded.label ELSE civitai_schedule_history.label END,
           scheduled_at = excluded.scheduled_at,
           status = excluded.status,
           target_type = COALESCE(excluded.target_type, civitai_schedule_history.target_type),
           model_id = COALESCE(excluded.model_id, civitai_schedule_history.model_id),
           version_id = COALESCE(excluded.version_id, civitai_schedule_history.version_id),
           model_type = COALESCE(excluded.model_type, civitai_schedule_history.model_type),
           base_model = COALESCE(excluded.base_model, civitai_schedule_history.base_model),
           url = COALESCE(excluded.url, civitai_schedule_history.url),
           wizard_url = COALESCE(excluded.wizard_url, civitai_schedule_history.wizard_url),
           civitai_post_id = COALESCE(excluded.civitai_post_id, civitai_schedule_history.civitai_post_id),
           image_id = COALESCE(excluded.image_id, civitai_schedule_history.image_id),
           image_count = CASE WHEN excluded.image_count > 0 THEN excluded.image_count ELSE civitai_schedule_history.image_count END,
           character_name = COALESCE(excluded.character_name, civitai_schedule_history.character_name),
           filename = COALESCE(excluded.filename, civitai_schedule_history.filename),
           draft_url = COALESCE(excluded.draft_url, civitai_schedule_history.draft_url),
           published_url = COALESCE(excluded.published_url, civitai_schedule_history.published_url),
           updated_at = datetime('now')`
      )
      .run(
        input.key.trim(),
        input.kind,
        cleanLabel,
        iso,
        status,
        input.targetType ?? null,
        input.modelId ?? null,
        input.versionId ?? null,
        input.modelType ?? null,
        input.baseModel ?? null,
        input.url ?? null,
        input.wizardUrl ?? null,
        input.civitaiPostId ?? null,
        input.imageId ?? null,
        imageCount,
        input.characterName ?? null,
        input.filename ?? null,
        input.draftUrl ?? null,
        input.publishedUrl ?? null
      );
  } catch {
    // Table may not exist in minimal pre-v47 test fixtures
  }
}

/**
 * Looks up metadata for a local Couchy Civitai post from `image_civitai_drafts`
 * and records/updates it in `civitai_schedule_history`.
 */
export function recordScheduledCivitaiPostByPostId(
  postId: number,
  opts: {
    scheduledAt: string;
    status?: 'scheduled' | 'published';
    publishedUrl?: string | null;
  },
  targetDb: Database.Database = db
): void {
  const iso = normalizeIso(opts.scheduledAt);
  if (!Number.isInteger(postId) || postId <= 0 || !iso) return;

  try {
    const rows = targetDb
      .prepare(
        `SELECT d.civitai_post_id,
                d.image_id,
                d.title,
                d.scheduled_at,
                d.draft_url,
                d.published_url,
                i.filename,
                (
                  SELECT c.name
                  FROM image_characters ic
                  JOIN characters c ON c.id = ic.character_id
                  WHERE ic.image_content_hash = i.content_hash
                    AND ic.status IN ('confirmed', 'suggested')
                  ORDER BY CASE WHEN ic.status = 'confirmed' THEN 0 ELSE 1 END, ic.id ASC
                  LIMIT 1
                ) AS character_name
         FROM image_civitai_drafts d
         LEFT JOIN images i ON i.id = d.image_id
         WHERE d.civitai_post_id = ?
         ORDER BY d.id ASC`
      )
      .all(postId) as PostHistorySourceRow[];

    if (rows.length === 0) return;

    const first = rows[0];
    const uniqueImages = new Set(rows.map((r) => Number(r.image_id)).filter((id) => id > 0));
    const title = rows.find((r) => r.title && r.title.trim())?.title?.trim() ?? '';
    const characterName = rows.find((r) => r.character_name?.trim())?.character_name?.trim() ?? null;
    const filename = first.filename?.trim() || null;
    const draftUrl = rows.find((r) => r.draft_url?.trim())?.draft_url?.trim() ?? null;
    const publishedUrl =
      opts.publishedUrl ?? rows.find((r) => r.published_url?.trim())?.published_url?.trim() ?? null;

    const label = title || characterName || filename || `Image Post #${postId}`;
    recordCivitaiScheduledEvent(
      {
        key: `post-${postId}`,
        kind: 'image',
        label,
        scheduledAt: iso,
        status: opts.status ?? 'scheduled',
        civitaiPostId: postId,
        imageId: Number(first.image_id) || null,
        imageCount: Math.max(1, uniqueImages.size),
        characterName,
        filename,
        draftUrl,
        publishedUrl,
      },
      targetDb
    );
  } catch {
    // Ignore when running against minimal test fixtures without schedule history table
  }
}

/**
 * Marks an already-tracked scheduled event as published (no-op if never scheduled via Couchy).
 */
export function markCivitaiScheduledEventPublished(
  eventKey: string,
  opts?: { publishedUrl?: string | null; publishedAt?: string | null },
  targetDb: Database.Database = db
): boolean {
  if (!eventKey.trim()) return false;
  try {
    const nextIso = opts?.publishedAt ? normalizeIso(opts.publishedAt) : null;
    const res = targetDb
      .prepare(
        `UPDATE civitai_schedule_history
         SET status = 'published',
             scheduled_at = COALESCE(?, scheduled_at),
             published_url = COALESCE(?, published_url),
             updated_at = datetime('now')
         WHERE event_key = ?`
      )
      .run(nextIso, opts?.publishedUrl ?? null, eventKey.trim());
    return Number(res.changes || 0) > 0;
  } catch {
    return false;
  }
}

/** Removes an event from `civitai_schedule_history` (e.g. deleted post or unscheduled draft). */
export function deleteCivitaiScheduledEvent(
  eventKey: string,
  targetDb: Database.Database = db
): void {
  if (!eventKey.trim()) return;
  try {
    targetDb.prepare(`DELETE FROM civitai_schedule_history WHERE event_key = ?`).run(eventKey.trim());
  } catch {
    // Ignore when table does not exist
  }
}

/**
 * Resolves a human-readable model label from local `models` or existing schedule history
 * when rescheduling a model/version by ID from the Schedule tab.
 */
export function lookupLocalModelScheduleMeta(
  modelId: number,
  versionId?: number | null,
  targetDb: Database.Database = db
): { label: string; modelType: string | null; baseModel: string | null } {
  try {
    const historyKey = versionId ? `version-${versionId}` : `model-${modelId}`;
    const existing = targetDb
      .prepare(
        `SELECT label, model_type, base_model FROM civitai_schedule_history WHERE event_key = ?`
      )
      .get(historyKey) as { label: string; model_type: string | null; base_model: string | null } | undefined;
    if (existing?.label) {
      return {
        label: existing.label,
        modelType: existing.model_type,
        baseModel: existing.base_model,
      };
    }

    const modelRow = targetDb
      .prepare(
        `SELECT COALESCE(NULLIF(TRIM(nickname), ''), NULLIF(TRIM(name), ''), filename) AS display_name,
                model_type,
                base_model
         FROM models
         WHERE civitai_id = ?
         ORDER BY CASE WHEN civitai_version_id = ? THEN 0 ELSE 1 END, id ASC
         LIMIT 1`
      )
      .get(String(modelId), versionId ? String(versionId) : '') as
      | { display_name: string | null; model_type: string | null; base_model: string | null }
      | undefined;

    if (modelRow?.display_name) {
      return {
        label: modelRow.display_name,
        modelType: modelRow.model_type,
        baseModel: modelRow.base_model,
      };
    }
  } catch {
    // Fall back to numeric label
  }

  return {
    label: versionId ? `Model #${modelId} (v${versionId})` : `Model #${modelId}`,
    modelType: null,
    baseModel: null,
  };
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
                .map((v) => normalizeIso(v.publishedAt))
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
