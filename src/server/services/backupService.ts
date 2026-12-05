import fs from 'fs';
import path from 'path';
import { db } from '../db.ts';
import { appConfig } from '../config.ts';
import { logger } from '../logger.ts';
import { getNumberSetting, setSetting } from './settingsService.ts';

export const SCHEDULED_BACKUP_HOURS_SETTING_KEY = 'scheduled_backup_hours';
export const MAX_SCHEDULED_BACKUPS = 10;
const SCHEDULED_BACKUP_FILE_RE = /^gallery-backup-scheduled-.*\.db$/;

let backupTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Creates a safe SQLite binary backup in BACKUP_PATH and runs PRAGMA integrity_check.
 */
export async function createDatabaseBackup(label = 'manual'): Promise<{
  filename: string;
  filePath: string;
  sizeBytes: number;
  createdAt: string;
  integrityOk: boolean;
}> {
  fs.mkdirSync(appConfig.backupPath, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '');
  const filename = `gallery-backup-${safeLabel}-${timestamp}.db`;
  const destPath = path.join(appConfig.backupPath, filename);

  await db.backup(destPath);
  const stat = fs.statSync(destPath);
  const integrityRow = db.pragma('integrity_check', { simple: true });

  if (safeLabel === 'scheduled') {
    pruneScheduledBackups();
  }

  return {
    filename,
    filePath: destPath,
    sizeBytes: stat.size,
    createdAt: new Date().toISOString(),
    integrityOk: integrityRow === 'ok',
  };
}

/**
 * Deletes oldest scheduled SQLite snapshots beyond `maxKeep`, leaving manual backups and JSON exports untouched.
 */
export function pruneScheduledBackups(maxKeep = MAX_SCHEDULED_BACKUPS): string[] {
  if (maxKeep < 1 || !fs.existsSync(appConfig.backupPath)) return [];
  const entries = fs
    .readdirSync(appConfig.backupPath)
    .filter((f) => SCHEDULED_BACKUP_FILE_RE.test(f))
    .map((filename) => {
      const fullPath = path.join(appConfig.backupPath, filename);
      const stat = fs.statSync(fullPath);
      return { filename, fullPath, mtimeMs: stat.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.filename.localeCompare(a.filename));

  const removed: string[] = [];
  for (const stale of entries.slice(maxKeep)) {
    try {
      fs.unlinkSync(stale.fullPath);
      removed.push(stale.filename);
    } catch (err) {
      logger.warn('Backups', `Failed to remove rotated backup ${stale.filename}: ${String(err)}`);
    }
  }
  return removed;
}

export function listDatabaseBackups() {
  if (!fs.existsSync(appConfig.backupPath)) return [];
  return fs
    .readdirSync(appConfig.backupPath)
    .filter((f) => f.endsWith('.db') || f.endsWith('.json'))
    .map((f) => {
      const full = path.join(appConfig.backupPath, f);
      const stat = fs.statSync(full);
      return {
        filename: f,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
        type: f.endsWith('.db') ? 'sqlite_binary' : 'annotations_json',
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Exports all user-created annotations (ratings, favorites, notes, tags, collections,
 * saved searches, saved workflows, Series Stacks, LoRA Presets, and character profiles/links)
 * independently of machine-derived metadata.
 */
export function exportUserAnnotationsJson() {
  return {
    exportedAt: new Date().toISOString(),
    version: 2,
    ratings: db.prepare('SELECT * FROM ratings').all(),
    tags: db.prepare('SELECT * FROM tags').all(),
    imageTags: db.prepare('SELECT * FROM image_tags').all(),
    collections: db.prepare('SELECT * FROM collections').all(),
    collectionImages: db.prepare('SELECT * FROM collection_images').all(),
    savedSearches: db.prepare('SELECT * FROM saved_searches').all(),
    savedWorkflows: db.prepare('SELECT * FROM workflows WHERE is_saved_library = 1').all(),
    characters: db.prepare('SELECT * FROM characters').all(),
    characterAliases: db.prepare('SELECT * FROM character_aliases').all(),
    characterLoras: db.prepare('SELECT * FROM character_loras').all(),
    imageCharacters: db.prepare('SELECT * FROM image_characters').all(),
    characterTags: db.prepare('SELECT * FROM character_tags').all(),
    characterCollections: db.prepare('SELECT * FROM character_collections').all(),
    loraPresets: db.prepare('SELECT * FROM lora_presets').all(),
    loraPresetItems: db.prepare('SELECT * FROM lora_preset_items').all(),
    imageSeries: db
      .prepare(
        `SELECT s.id, s.poster_image_id, img.content_hash AS poster_content_hash,
                s.series_kind, s.created_at, s.updated_at
         FROM image_series s
         LEFT JOIN images img ON img.id = s.poster_image_id`
      )
      .all(),
    imageSeriesItems: db
      .prepare(
        `SELECT si.series_id, si.image_id, img.content_hash AS image_content_hash,
                si.step_order, si.chat_snapshot_json, si.created_at
         FROM image_series_items si
         JOIN images img ON img.id = si.image_id`
      )
      .all(),
  };
}

/**
 * Restores user annotations from an exported JSON payload (v1 or v2) without losing or altering image files.
 */
export function restoreUserAnnotationsJson(payload: any): { restoredCounts: Record<string, number> } {
  const counts: Record<string, number> = {
    ratings: 0,
    tags: 0,
    collections: 0,
    savedSearches: 0,
    characters: 0,
    imageCharacters: 0,
    savedWorkflows: 0,
    loraPresets: 0,
    imageSeries: 0,
  };

  const tx = db.transaction(() => {
    for (const r of payload.ratings || []) {
      db.prepare(
        `INSERT INTO ratings (content_hash, rating, is_favorite, is_rejected, is_archived, notes, favorited_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(content_hash) DO UPDATE SET
           rating = excluded.rating,
           is_favorite = excluded.is_favorite,
           is_rejected = excluded.is_rejected,
           is_archived = excluded.is_archived,
           notes = excluded.notes,
           favorited_at = excluded.favorited_at`
      ).run(
        r.content_hash,
        r.rating || 0,
        r.is_favorite || 0,
        r.is_rejected || 0,
        r.is_archived || 0,
        r.notes || '',
        r.favorited_at || null,
        r.updated_at || new Date().toISOString()
      );
      counts.ratings++;
    }

    for (const t of payload.tags || []) {
      db.prepare('INSERT OR IGNORE INTO tags (id, name, color) VALUES (?, ?, ?)').run(
        t.id,
        t.name,
        t.color || '#6366f1'
      );
      counts.tags++;
    }

    for (const it of payload.imageTags || []) {
      db.prepare(
        'INSERT OR IGNORE INTO image_tags (image_content_hash, tag_id) VALUES (?, ?)'
      ).run(it.image_content_hash, it.tag_id);
    }

    for (const col of payload.collections || []) {
      db.prepare(
        'INSERT OR IGNORE INTO collections (id, name, description, created_at) VALUES (?, ?, ?, ?)'
      ).run(col.id, col.name, col.description || '', col.created_at || new Date().toISOString());
      counts.collections++;
    }

    for (const ci of payload.collectionImages || []) {
      db.prepare(
        'INSERT OR IGNORE INTO collection_images (collection_id, image_content_hash, added_at) VALUES (?, ?, ?)'
      ).run(ci.collection_id, ci.image_content_hash, ci.added_at || new Date().toISOString());
    }

    for (const wf of payload.savedWorkflows || []) {
      db.prepare(
        `INSERT INTO workflows (name, description, is_saved_library, visual_workflow_json, api_workflow_json, workflow_hash)
         VALUES (?, ?, 1, ?, ?, ?)
         ON CONFLICT(workflow_hash) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           is_saved_library = 1`
      ).run(
        wf.name,
        wf.description || '',
        wf.visual_workflow_json || null,
        wf.api_workflow_json || null,
        wf.workflow_hash
      );
      counts.savedWorkflows++;
    }

    for (const ss of payload.savedSearches || []) {
      if (!ss?.name) continue;
      db.prepare(
        `INSERT INTO saved_searches (name, query_string, filter_json, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET
           query_string = excluded.query_string,
           filter_json = excluded.filter_json`
      ).run(
        ss.name,
        ss.query_string || '',
        ss.filter_json || '{}',
        ss.created_at || new Date().toISOString()
      );
      counts.savedSearches++;
    }

    for (const ch of payload.characters || []) {
      db.prepare(
        `INSERT INTO characters (
           id, name, description, physical_description, notes,
           portrait_content_hash, portrait_crop_json,
           allow_civitai_share, civitai_share_manual_off,
           is_retired, retired_at, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET
           description = excluded.description,
           physical_description = COALESCE(NULLIF(excluded.physical_description, ''), characters.physical_description),
           notes = excluded.notes,
           portrait_content_hash = COALESCE(excluded.portrait_content_hash, characters.portrait_content_hash),
           portrait_crop_json = COALESCE(excluded.portrait_crop_json, characters.portrait_crop_json),
           allow_civitai_share = excluded.allow_civitai_share,
           civitai_share_manual_off = excluded.civitai_share_manual_off,
           is_retired = excluded.is_retired,
           retired_at = excluded.retired_at`
      ).run(
        ch.id,
        ch.name,
        ch.description || '',
        ch.physical_description || '',
        ch.notes || '',
        ch.portrait_content_hash || null,
        ch.portrait_crop_json || null,
        ch.allow_civitai_share ? 1 : 0,
        ch.civitai_share_manual_off ? 1 : 0,
        ch.is_retired ? 1 : 0,
        ch.retired_at || null,
        ch.created_at || new Date().toISOString(),
        ch.updated_at || new Date().toISOString()
      );
      counts.characters++;
    }

    for (const ca of payload.characterAliases || []) {
      db.prepare(
        'INSERT OR IGNORE INTO character_aliases (character_id, alias) VALUES (?, ?)'
      ).run(ca.character_id, ca.alias);
    }

    for (const cl of payload.characterLoras || []) {
      db.prepare(
        `INSERT OR IGNORE INTO character_loras
          (character_id, lora_name, lora_hash, lora_category, appearance_label, notes)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        cl.character_id,
        cl.lora_name,
        cl.lora_hash || null,
        cl.lora_category || 'character',
        cl.appearance_label || 'Default',
        cl.notes || ''
      );
    }

    for (const ic of payload.imageCharacters || []) {
      db.prepare(
        `INSERT OR REPLACE INTO image_characters
          (image_content_hash, character_id, status, source, confidence, match_reason, appearance_label)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        ic.image_content_hash,
        ic.character_id,
        ic.status || 'confirmed',
        ic.source || 'manual',
        ic.confidence ?? 1.0,
        ic.match_reason || null,
        ic.appearance_label || null
      );
      counts.imageCharacters++;
    }

    for (const ct of payload.characterTags || []) {
      db.prepare(
        'INSERT OR IGNORE INTO character_tags (character_id, tag_id) VALUES (?, ?)'
      ).run(ct.character_id, ct.tag_id);
    }

    for (const cc of payload.characterCollections || []) {
      db.prepare(
        'INSERT OR IGNORE INTO character_collections (character_id, collection_id) VALUES (?, ?)'
      ).run(cc.character_id, cc.collection_id);
    }

    for (const preset of payload.loraPresets || []) {
      db.prepare(
        `INSERT INTO lora_presets (
           id, name, nickname, user_description, agent_description,
           pill_color, checkpoint_name, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           nickname = excluded.nickname,
           user_description = excluded.user_description,
           agent_description = excluded.agent_description,
           pill_color = excluded.pill_color,
           checkpoint_name = excluded.checkpoint_name,
           updated_at = excluded.updated_at`
      ).run(
        preset.id,
        preset.name,
        preset.nickname || '',
        preset.user_description || '',
        preset.agent_description || '',
        preset.pill_color || 'fuchsia',
        preset.checkpoint_name || null,
        preset.created_at || new Date().toISOString(),
        preset.updated_at || new Date().toISOString()
      );
      counts.loraPresets++;
    }

    for (const item of payload.loraPresetItems || []) {
      db.prepare(
        `INSERT OR REPLACE INTO lora_preset_items
          (preset_id, lora_name, model_strength, clip_strength, sort_order)
         VALUES (?, ?, ?, ?, ?)`
      ).run(
        item.preset_id,
        item.lora_name,
        item.model_strength ?? 1.0,
        item.clip_strength ?? 1.0,
        item.sort_order ?? 0
      );
    }

    const resolveImageId = (contentHash?: string | null, fallbackId?: number | null): number | null => {
      if (contentHash) {
        const byHash = db
          .prepare('SELECT id FROM images WHERE content_hash = ? LIMIT 1')
          .get(contentHash) as { id: number } | undefined;
        if (byHash) return byHash.id;
      }
      if (fallbackId != null) {
        const byId = db.prepare('SELECT id FROM images WHERE id = ? LIMIT 1').get(fallbackId) as
          | { id: number }
          | undefined;
        if (byId) return byId.id;
      }
      return null;
    };

    for (const series of payload.imageSeries || []) {
      const posterId = resolveImageId(series.poster_content_hash, series.poster_image_id);
      db.prepare(
        `INSERT INTO image_series (id, poster_image_id, series_kind, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           poster_image_id = COALESCE(excluded.poster_image_id, image_series.poster_image_id),
           series_kind = excluded.series_kind,
           updated_at = excluded.updated_at`
      ).run(
        series.id,
        posterId,
        series.series_kind || 'iterative',
        series.created_at || new Date().toISOString(),
        series.updated_at || new Date().toISOString()
      );
      counts.imageSeries++;
    }

    for (const si of payload.imageSeriesItems || []) {
      const imageId = resolveImageId(si.image_content_hash, si.image_id);
      if (imageId == null) continue;
      db.prepare(
        `INSERT OR REPLACE INTO image_series_items
          (series_id, image_id, step_order, chat_snapshot_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(
        si.series_id,
        imageId,
        si.step_order ?? 0,
        si.chat_snapshot_json || null,
        si.created_at || new Date().toISOString()
      );
    }
  });

  tx();
  return { restoredCounts: counts };
}

export function configureScheduledBackups(
  hours: number,
  options?: { persist?: boolean }
): number {
  const normalized =
    Number.isFinite(hours) && hours > 0 ? Math.min(500, hours) : 0;
  appConfig.scheduledBackupHours = normalized;
  if (options?.persist !== false) {
    setSetting(SCHEDULED_BACKUP_HOURS_SETTING_KEY, String(normalized));
  }
  if (backupTimer) {
    clearInterval(backupTimer);
    backupTimer = null;
  }
  if (normalized > 0) {
    backupTimer = setInterval(() => {
      createDatabaseBackup('scheduled').catch((err) =>
        logger.error('Backups', 'Scheduled backup failed', err)
      );
    }, normalized * 3600 * 1000);
  }
  return normalized;
}

/**
 * Restores persisted scheduled backup interval from `app_settings` on server startup.
 */
export function restoreScheduledBackupsFromSettings(): number {
  const savedHours = getNumberSetting(
    SCHEDULED_BACKUP_HOURS_SETTING_KEY,
    appConfig.scheduledBackupHours
  );
  return configureScheduledBackups(savedHours, { persist: false });
}

/**
 * Stops the scheduled backup timer during graceful server shutdown without altering saved settings.
 */
export function stopScheduledBackups(): void {
  if (backupTimer) {
    clearInterval(backupTimer);
    backupTimer = null;
  }
}
