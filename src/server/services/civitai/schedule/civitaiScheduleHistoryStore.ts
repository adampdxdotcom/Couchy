import type Database from 'better-sqlite3';
import { db } from '../../../db.ts';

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

export function normalizeScheduleIso(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function toDayKeyLocal(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Upserts a Couchy-scheduled model/version or image post into `civitai_schedule_history`. */
export function recordCivitaiScheduledEvent(
  input: RecordScheduledEventInput,
  targetDb: Database.Database = db
): void {
  const iso = normalizeScheduleIso(input.scheduledAt);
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
  const iso = normalizeScheduleIso(opts.scheduledAt);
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
    const nextIso = opts?.publishedAt ? normalizeScheduleIso(opts.publishedAt) : null;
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
      .get(historyKey) as
      | { label: string; model_type: string | null; base_model: string | null }
      | undefined;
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
