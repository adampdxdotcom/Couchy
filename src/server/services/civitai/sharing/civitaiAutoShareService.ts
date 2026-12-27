import { db } from '../../../db.ts';
import { logger } from '../../../logger.ts';

export type CivitaiModelLifecycleStatus = 'Published' | 'Scheduled' | 'Draft';

const NON_LIVE_STATUSES = new Set([
  'draft',
  'scheduled',
  'unpublished',
  'unpublishedviolation',
  'deleted',
  'hidden',
  'archived',
]);

/**
 * Resolves whether a Civitai model/version payload is currently live (`Published`),
 * `Scheduled` (future publish date), or `Draft`.
 */
export function resolveCivitaiModelLiveStatus(
  modelObj?: Record<string, any> | null,
  versionObj?: Record<string, any> | null
): CivitaiModelLifecycleStatus | null {
  const versionStatusRaw = String(versionObj?.status || '').trim().toLowerCase();
  const modelStatusRaw = String(modelObj?.status || '').trim().toLowerCase();

  if (versionStatusRaw === 'scheduled' || modelStatusRaw === 'scheduled') {
    return 'Scheduled';
  }
  if (
    (versionStatusRaw && NON_LIVE_STATUSES.has(versionStatusRaw)) ||
    (modelStatusRaw && NON_LIVE_STATUSES.has(modelStatusRaw))
  ) {
    return 'Draft';
  }

  // A future publishedAt timestamp means the release is still scheduled, not live yet
  const rawPublishedAt = versionObj?.publishedAt ?? modelObj?.publishedAt;
  if (typeof rawPublishedAt === 'string' && rawPublishedAt.trim()) {
    const parsedMs = Date.parse(rawPublishedAt);
    if (Number.isFinite(parsedMs) && parsedMs > Date.now() + 60_000) {
      return 'Scheduled';
    }
  }

  if (
    versionStatusRaw === 'published' ||
    modelStatusRaw === 'published' ||
    Boolean(versionObj?.id || modelObj?.id)
  ) {
    return 'Published';
  }
  return null;
}

/**
 * Returns true if a local `models` row represents a model that is already live on Civitai.
 * Explicitly excludes local drafts and scheduled uploads.
 */
export function isModelLiveOnCivitai(modelRow?: {
  civitai_id?: string | null;
  civitai_version_id?: string | null;
  civitai_url?: string | null;
  civitai_model_status?: string | null;
} | null): boolean {
  if (!modelRow) return false;
  const status = String(modelRow.civitai_model_status || '').trim().toLowerCase();
  if (status === 'published') return true;
  if (status && NON_LIVE_STATUSES.has(status)) return false;

  // Legacy linked Civitai models (status NULL before v40) with a Civitai link/ID are live
  return Boolean(
    (modelRow.civitai_id && String(modelRow.civitai_id).trim()) ||
      (modelRow.civitai_version_id && String(modelRow.civitai_version_id).trim()) ||
      (modelRow.civitai_url && String(modelRow.civitai_url).trim())
  );
}

/**
 * Auto-enables `allow_civitai_share` on characters linked to a newly live Civitai model,
 * strictly skipping any character where the user manually toggled sharing Off.
 */
export function autoEnableCivitaiShareForModel(params: {
  modelId?: number | null;
  civitaiModelId?: string | number | null;
  civitaiVersionId?: string | number | null;
  filename?: string | null;
  reason?: string;
}): number[] {
  const matchedModelIds = new Set<number>();
  const matchedFilenames = new Set<string>();

  if (params.modelId && Number.isInteger(params.modelId) && params.modelId > 0) {
    matchedModelIds.add(params.modelId);
    const row = db
      .prepare('SELECT filename FROM models WHERE id = ?')
      .get(params.modelId) as { filename?: string } | undefined;
    if (row?.filename) matchedFilenames.add(row.filename.toLowerCase());
  }

  if (params.filename && params.filename.trim()) {
    matchedFilenames.add(params.filename.trim().toLowerCase());
  }

  const cid = params.civitaiModelId ? String(params.civitaiModelId).trim() : '';
  const vid = params.civitaiVersionId ? String(params.civitaiVersionId).trim() : '';
  if (cid || vid) {
    const rows = db
      .prepare(
        `SELECT id, filename
         FROM models
         WHERE (? <> '' AND civitai_version_id = ?)
            OR (? <> '' AND civitai_id = ?)`
      )
      .all(vid, vid, cid, cid) as Array<{ id: number; filename: string }>;
    for (const r of rows) {
      matchedModelIds.add(r.id);
      if (r.filename) matchedFilenames.add(r.filename.toLowerCase());
    }
  }

  if (matchedModelIds.size === 0 && matchedFilenames.size === 0) {
    return [];
  }

  const candidateCharIds = new Set<number>();
  for (const mid of matchedModelIds) {
    const rows = db
      .prepare('SELECT DISTINCT character_id FROM character_loras WHERE model_id = ?')
      .all(mid) as Array<{ character_id: number }>;
    for (const r of rows) candidateCharIds.add(r.character_id);
  }
  for (const fname of matchedFilenames) {
    const rows = db
      .prepare('SELECT DISTINCT character_id FROM character_loras WHERE LOWER(lora_name) = ?')
      .all(fname) as Array<{ character_id: number }>;
    for (const r of rows) candidateCharIds.add(r.character_id);
  }

  if (candidateCharIds.size === 0) return [];

  const updatedIds: number[] = [];
  const updateStmt = db.prepare(
    `UPDATE characters
     SET allow_civitai_share = 1,
         updated_at = datetime('now')
     WHERE id = ?
       AND COALESCE(allow_civitai_share, 0) = 0
       AND COALESCE(civitai_share_manual_off, 0) = 0`
  );

  for (const charId of candidateCharIds) {
    const info = updateStmt.run(charId);
    if (info.changes > 0) updatedIds.push(charId);
  }

  if (updatedIds.length > 0) {
    logger.info(
      'CivitaiAutoShare',
      `Auto-enabled Share on Civitai for character(s) [${updatedIds.join(', ')}] (${params.reason || 'model-live'})`
    );
  }

  return updatedIds;
}

/**
 * When linking a LoRA to a character, auto-enables sharing on that character if the LoRA
 * is already live on Civitai and the user has not manually opted out.
 */
export function autoEnableCivitaiShareForCharacterIfModelLive(
  characterId: number,
  modelId?: number | null,
  loraFilename?: string | null
): boolean {
  let modelRow:
    | {
        id: number;
        civitai_id: string | null;
        civitai_version_id: string | null;
        civitai_url: string | null;
        civitai_model_status: string | null;
      }
    | undefined;

  if (modelId && Number.isInteger(modelId) && modelId > 0) {
    modelRow = db
      .prepare(
        `SELECT id, civitai_id, civitai_version_id, civitai_url, civitai_model_status
         FROM models WHERE id = ?`
      )
      .get(modelId) as typeof modelRow;
  }
  if (!modelRow && loraFilename && loraFilename.trim()) {
    modelRow = db
      .prepare(
        `SELECT id, civitai_id, civitai_version_id, civitai_url, civitai_model_status
         FROM models WHERE LOWER(filename) = LOWER(?) LIMIT 1`
      )
      .get(loraFilename.trim()) as typeof modelRow;
  }

  if (!isModelLiveOnCivitai(modelRow)) {
    return false;
  }

  const info = db
    .prepare(
      `UPDATE characters
       SET allow_civitai_share = 1,
           updated_at = datetime('now')
       WHERE id = ?
         AND COALESCE(allow_civitai_share, 0) = 0
         AND COALESCE(civitai_share_manual_off, 0) = 0`
    )
    .run(characterId);

  if (info.changes > 0) {
    logger.info(
      'CivitaiAutoShare',
      `Auto-enabled Share on Civitai for character #${characterId} via live Civitai LoRA`
    );
    return true;
  }
  return false;
}

/**
 * Updates stored `civitai_model_status` for local model row(s) matching a Civitai model/version
 * and auto-enables linked characters when the status becomes `Published`.
 */
export function recordCivitaiModelStatusChange(params: {
  civitaiModelId?: string | number | null;
  civitaiVersionId?: string | number | null;
  nextStatus: CivitaiModelLifecycleStatus;
  onlyOnTransitionFromNonPublished?: boolean;
  reason?: string;
}): number[] {
  const cid = params.civitaiModelId ? String(params.civitaiModelId).trim() : '';
  const vid = params.civitaiVersionId ? String(params.civitaiVersionId).trim() : '';
  if (!cid && !vid) return [];

  const matchedRows = db
    .prepare(
      `SELECT id, filename, civitai_model_status
       FROM models
       WHERE (? <> '' AND civitai_version_id = ?)
          OR (? <> '' AND civitai_id = ?)`
    )
    .all(vid, vid, cid, cid) as Array<{
    id: number;
    filename: string;
    civitai_model_status: string | null;
  }>;

  const updatedCharIds = new Set<number>();
  const updateStatusStmt = db.prepare('UPDATE models SET civitai_model_status = ? WHERE id = ?');

  for (const row of matchedRows) {
    const prevStatus = String(row.civitai_model_status || '').trim().toLowerCase();
    updateStatusStmt.run(params.nextStatus, row.id);

    if (params.nextStatus !== 'Published') continue;
    if (params.onlyOnTransitionFromNonPublished && prevStatus !== 'draft' && prevStatus !== 'scheduled') {
      continue;
    }

    const enabled = autoEnableCivitaiShareForModel({
      modelId: row.id,
      filename: row.filename,
      reason: params.reason || 'status-published',
    });
    for (const id of enabled) updatedCharIds.add(id);
  }

  return Array.from(updatedCharIds);
}
