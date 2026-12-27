import type Database from 'better-sqlite3';
import { db } from '../../../db.ts';
import { logger } from '../../../logger.ts';
import { listMyCivitaiUploads } from '../models/civitaiCreatorModelsService.ts';
import { getErrorMessage } from '../../../../shared/errorUtils.ts';

const POSTS_BACKFILL_KEY = 'civitai_schedule_history_posts_backfilled_v1';
const MODELS_BACKFILL_KEY = 'civitai_schedule_history_models_backfilled_v1';

interface PublishedDraftPostRow {
  civitai_post_id: number;
  image_id: number;
  title: string | null;
  scheduled_at: string | null;
  created_at: string | null;
  draft_url: string | null;
  published_url: string | null;
  account_post_created_at: string | null;
  account_published_url: string | null;
  filename: string | null;
  character_name: string | null;
}

interface OwnModelLinkRow {
  civitai_id: string | null;
  civitai_version_id: string | null;
}

function getSettingFlag(targetDb: Database.Database, key: string): boolean {
  try {
    const row = targetDb.prepare(`SELECT value FROM app_settings WHERE key = ?`).get(key) as
      | { value?: string }
      | undefined;
    return row?.value === '1';
  } catch {
    return false;
  }
}

function setSettingFlag(targetDb: Database.Database, key: string): void {
  try {
    targetDb
      .prepare(
        `INSERT INTO app_settings (key, value) VALUES (?, '1')
         ON CONFLICT(key) DO UPDATE SET value = '1'`
      )
      .run(key);
  } catch {
    // Ignore on minimal fixtures without app_settings
  }
}

/** Normalizes ISO timestamps and SQLite UTC datetime strings (`YYYY-MM-DD HH:MM:SS`) into ISO. */
function parseTimestampToIso(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  const normalized = trimmed.includes('T')
    ? trimmed
    : /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

function toLocalDayKey(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * One-time local backfill: seeds `civitai_schedule_history` from existing published
 * Couchy image posts (`image_civitai_drafts`) using `INSERT OR IGNORE` so explicitly
 * recorded schedules are never overwritten.
 */
export function backfillPublishedCouchyPostsToHistory(
  targetDb: Database.Database = db
): { ran: boolean; inserted: number } {
  if (getSettingFlag(targetDb, POSTS_BACKFILL_KEY)) {
    return { ran: false, inserted: 0 };
  }

  let rows: PublishedDraftPostRow[] = [];
  try {
    rows = targetDb
      .prepare(
        `SELECT d.civitai_post_id,
                d.image_id,
                d.title,
                d.scheduled_at,
                d.created_at,
                d.draft_url,
                d.published_url,
                ap.post_created_at AS account_post_created_at,
                ap.published_url AS account_published_url,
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
         LEFT JOIN civitai_account_posts ap ON ap.civitai_post_id = d.civitai_post_id
         WHERE LOWER(d.status) = 'published'
         ORDER BY d.id ASC`
      )
      .all() as PublishedDraftPostRow[];
  } catch {
    return { ran: false, inserted: 0 };
  }

  const grouped = new Map<
    number,
    {
      postId: number;
      label: string;
      iso: string;
      imageId: number | null;
      imageIds: Set<number>;
      characterName: string | null;
      filename: string | null;
      draftUrl: string | null;
      publishedUrl: string;
    }
  >();

  for (const row of rows) {
    const postId = Number(row.civitai_post_id);
    if (!Number.isInteger(postId) || postId <= 0) continue;

    const iso =
      parseTimestampToIso(row.account_post_created_at) ??
      parseTimestampToIso(row.scheduled_at) ??
      parseTimestampToIso(row.created_at);
    if (!iso) continue;

    const imageId = Number(row.image_id);
    const validImgId = Number.isInteger(imageId) && imageId > 0 ? imageId : null;
    const title = row.title?.trim() || '';
    const charName = row.character_name?.trim() || null;
    const filename = row.filename?.trim() || null;
    const draftUrl = row.draft_url?.trim() || null;
    const publishedUrl =
      row.account_published_url?.trim() ||
      row.published_url?.trim() ||
      `https://civitai.com/posts/${postId}`;

    const existing = grouped.get(postId);
    if (!existing) {
      grouped.set(postId, {
        postId,
        label: title || charName || filename || `Image Post #${postId}`,
        iso,
        imageId: validImgId,
        imageIds: new Set(validImgId ? [validImgId] : []),
        characterName: charName,
        filename,
        draftUrl,
        publishedUrl,
      });
    } else {
      if (validImgId) existing.imageIds.add(validImgId);
      if (title && existing.label.startsWith('Image Post #')) existing.label = title;
      if (!existing.characterName && charName) existing.characterName = charName;
      if (!existing.draftUrl && draftUrl) existing.draftUrl = draftUrl;
    }
  }

  let inserted = 0;
  const insertStmt = targetDb.prepare(
    `INSERT OR IGNORE INTO civitai_schedule_history (
       event_key, kind, label, scheduled_at, status,
       civitai_post_id, image_id, image_count, character_name, filename, draft_url, published_url,
       updated_at
     )
     VALUES (?, 'image', ?, ?, 'published', ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  );

  const tx = targetDb.transaction(() => {
    for (const item of grouped.values()) {
      const res = insertStmt.run(
        `post-${item.postId}`,
        item.label,
        item.iso,
        item.postId,
        item.imageId,
        Math.max(1, item.imageIds.size),
        item.characterName,
        item.filename,
        item.draftUrl,
        item.publishedUrl
      );
      inserted += Number(res.changes || 0);
    }
    setSettingFlag(targetDb, POSTS_BACKFILL_KEY);
  });
  tx();

  if (inserted > 0) {
    logger.info(
      'CivitaiScheduleBackfill',
      `Backfilled ${inserted} past Couchy-shared Civitai image post(s) into schedule history`
    );
  }
  return { ran: true, inserted };
}

/**
 * One-time backfill for past published models/versions tracked in Couchy (`is_own_civitai_upload = 1`
 * or linked to a local Couchy model), matching their publish dates from `listMyCivitaiUploads()`.
 */
export async function backfillPublishedCouchyModelsToHistory(options?: {
  targetDb?: Database.Database;
  listUploadsFn?: typeof listMyCivitaiUploads;
  nowMs?: number;
}): Promise<{ ran: boolean; inserted: number }> {
  const targetDb = options?.targetDb ?? db;
  const nowMs = options?.nowMs ?? Date.now();
  if (getSettingFlag(targetDb, MODELS_BACKFILL_KEY)) {
    return { ran: false, inserted: 0 };
  }

  const listFn = options?.listUploadsFn ?? listMyCivitaiUploads;
  const uploads = await listFn();
  if (!uploads.hasCivitaiKey) {
    return { ran: false, inserted: 0 };
  }

  const ownRows = targetDb
    .prepare(
      `SELECT civitai_id, civitai_version_id
       FROM models
       WHERE COALESCE(is_own_civitai_upload, 0) = 1`
    )
    .all() as OwnModelLinkRow[];

  const ownModelIds = new Set<string>();
  const ownVersionIds = new Set<string>();
  for (const r of ownRows) {
    if (r.civitai_id?.trim()) ownModelIds.add(r.civitai_id.trim());
    if (r.civitai_version_id?.trim()) ownVersionIds.add(r.civitai_version_id.trim());
  }

  const insertStmt = targetDb.prepare(
    `INSERT OR IGNORE INTO civitai_schedule_history (
       event_key, kind, label, scheduled_at, status,
       target_type, model_id, version_id, model_type, base_model, url, wizard_url, published_url,
       updated_at
     )
     VALUES (?, 'model', ?, ?, 'published', ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  );

  let inserted = 0;
  const tx = targetDb.transaction(() => {
    for (const model of uploads.items) {
      const modelIdNum = Number(model.civitaiId);
      if (!Number.isInteger(modelIdNum) || modelIdNum <= 0) continue;

      const isTrackedInCouchy =
        ownModelIds.has(model.civitaiId) ||
        model.versions.some(
          (v) => ownVersionIds.has(v.versionId) || Boolean(v.alreadyLinkedModelId)
        );
      if (!isTrackedInCouchy) continue;

      const pastVersions = model.versions
        .map((v) => {
          const iso = parseTimestampToIso(v.publishedAt);
          return iso && Date.parse(iso) <= nowMs ? { ver: v, iso } : null;
        })
        .filter((x): x is { ver: (typeof model.versions)[number]; iso: string } => x !== null);

      const uniqueVersionDays = new Set(pastVersions.map((x) => toLocalDayKey(x.iso)));
      const wizardUrl = `https://civitai.com/models/${modelIdNum}/wizard`;

      if (pastVersions.length > 1 && uniqueVersionDays.size > 1) {
        for (const { ver, iso } of pastVersions) {
          const verIdNum = Number(ver.versionId);
          if (!Number.isInteger(verIdNum) || verIdNum <= 0) continue;
          const verUrl =
            ver.civitaiUrl || `https://civitai.com/models/${modelIdNum}?modelVersionId=${verIdNum}`;
          const label = ver.versionName ? `${model.name} (${ver.versionName})` : model.name;
          const res = insertStmt.run(
            `version-${verIdNum}`,
            label,
            iso,
            'version',
            modelIdNum,
            verIdNum,
            model.type,
            ver.baseModel,
            verUrl,
            wizardUrl,
            verUrl
          );
          inserted += Number(res.changes || 0);
        }
      } else {
        const modelIso = parseTimestampToIso(model.publishedAt) ?? pastVersions[0]?.iso ?? null;
        if (!modelIso || Date.parse(modelIso) > nowMs) continue;
        const firstVerId = Number(model.versions[0]?.versionId || 0) || null;
        const baseModel = model.versions[0]?.baseModel ?? null;
        const res = insertStmt.run(
          `model-${modelIdNum}`,
          model.name,
          modelIso,
          'model',
          modelIdNum,
          firstVerId,
          model.type,
          baseModel,
          model.civitaiUrl,
          wizardUrl,
          model.civitaiUrl
        );
        inserted += Number(res.changes || 0);
      }
    }

    setSettingFlag(targetDb, MODELS_BACKFILL_KEY);
  });
  tx();

  if (inserted > 0) {
    logger.info(
      'CivitaiScheduleBackfill',
      `Backfilled ${inserted} past Couchy-uploaded Civitai model release(s) into schedule history`
    );
  }
  return { ran: true, inserted };
}

/**
 * Runs both one-time schedule history backfills (posts locally, models via Civitai uploads)
 * safely without throwing if Civitai REST is temporarily unavailable.
 */
export async function ensureCivitaiScheduleHistoryBackfilled(
  targetDb: Database.Database = db
): Promise<void> {
  backfillPublishedCouchyPostsToHistory(targetDb);
  try {
    await backfillPublishedCouchyModelsToHistory({ targetDb });
  } catch (err: unknown) {
    logger.warn(
      'CivitaiScheduleBackfill',
      'Model schedule history backfill deferred (Civitai uploads unavailable)',
      getErrorMessage(err, 'Unknown error')
    );
  }
}
