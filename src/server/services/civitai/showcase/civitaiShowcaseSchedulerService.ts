import { db } from '../../../db.ts';
import { logger } from '../../../logger.ts';
import { notifyWorkspaceDataChanged } from '../../comfyuiLiveMonitor.ts';
import { getErrorMessage } from '../../../utils/httpError.ts';
import {
  addItemToCivitaiShowcase,
  CivitaiShowcaseValidationError,
  getCivitaiShowcaseState,
  saveCivitaiShowcaseSections,
} from './civitaiShowcaseService.ts';
import type {
  CivitaiProfileSectionSetting,
  CivitaiShowcaseScheduleActionType,
  CivitaiShowcaseSchedulePayload,
  CivitaiShowcaseScheduleRecord,
  CivitaiShowcaseScheduleStatus,
  CreateCivitaiShowcaseScheduleRequest,
  UpdateCivitaiShowcaseScheduleRequest,
} from '../../../../shared/civitaiShowcaseTypes.ts';

const POLL_INTERVAL_MS = 30_000;
const STARTUP_DELAY_MS = 5_000;
const MAX_AUTO_RETRIES = 3;
const RETRY_DELAY_MS = 2 * 60 * 1000;
const VALID_ACTIONS = new Set<CivitaiShowcaseScheduleActionType>([
  'upsert_section',
  'set_visibility',
  'delete_section',
  'add_item',
]);

interface ScheduleRow {
  id: number;
  action_type: string;
  title: string;
  scheduled_at: string;
  status: string;
  payload_json: string;
  last_error: string | null;
  executed_at: string | null;
  created_at: string;
  updated_at: string;
}

let pollTimer: ReturnType<typeof setInterval> | null = null;
let startupTimer: ReturnType<typeof setTimeout> | null = null;
let isSweepRunning = false;

function mapRow(row: ScheduleRow): CivitaiShowcaseScheduleRecord {
  let payload: CivitaiShowcaseSchedulePayload = {};
  try {
    payload = JSON.parse(row.payload_json) as CivitaiShowcaseSchedulePayload;
  } catch {
    payload = {};
  }
  return {
    id: Number(row.id),
    actionType: row.action_type as CivitaiShowcaseScheduleActionType,
    title: row.title,
    scheduledAt: row.scheduled_at,
    status: row.status as CivitaiShowcaseScheduleStatus,
    payload,
    lastError: row.last_error,
    executedAt: row.executed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseIsoOrThrow(raw: string | null | undefined, label: string): string {
  const s = String(raw || '').trim();
  const ms = Date.parse(s);
  if (!s || !Number.isFinite(ms)) {
    throw new CivitaiShowcaseValidationError(`${label} must be a valid date/time.`);
  }
  return new Date(ms).toISOString();
}

function buildDefaultTitle(
  actionType: CivitaiShowcaseScheduleActionType,
  payload: CivitaiShowcaseSchedulePayload
): string {
  if (actionType === 'upsert_section') {
    const name = payload.section?.title?.trim() || 'Showcase Section';
    const verb = payload.setting?.enabled === false ? 'Update (Hidden)' : 'Publish';
    return `${verb}: ${name}`;
  }
  if (actionType === 'set_visibility') {
    const name = payload.sectionTitle?.trim() || payload.sectionId || 'Showcase Section';
    return `${payload.enabled ? 'Show' : 'Hide'}: ${name}`;
  }
  if (actionType === 'delete_section') {
    const name = payload.sectionTitle?.trim() || payload.sectionId || 'Showcase Section';
    return `Delete: ${name}`;
  }
  const target =
    payload.sectionId === '__classic__'
      ? 'Profile Showcase'
      : payload.sectionId === '__new__'
      ? payload.newSectionTitle?.trim() || 'New Section'
      : payload.sectionTitle?.trim() || payload.sectionId || 'Showcase';
  return `Add ${payload.entityType ?? 'Item'} #${payload.entityId ?? ''} → ${target}`;
}

function validateSchedulePayload(
  actionType: CivitaiShowcaseScheduleActionType,
  payload: CivitaiShowcaseSchedulePayload
): void {
  if (!VALID_ACTIONS.has(actionType)) {
    throw new CivitaiShowcaseValidationError(`Unsupported schedule action "${String(actionType)}".`);
  }
  if (!payload || typeof payload !== 'object') {
    throw new CivitaiShowcaseValidationError('Schedule payload is required.');
  }
  if (actionType === 'upsert_section') {
    if (!payload.section || !payload.section.id || !payload.section.title?.trim()) {
      throw new CivitaiShowcaseValidationError('A valid showcase section snapshot is required.');
    }
  } else if (actionType === 'set_visibility') {
    if (!payload.sectionId?.trim() || typeof payload.enabled !== 'boolean') {
      throw new CivitaiShowcaseValidationError('sectionId and boolean enabled flag are required.');
    }
  } else if (actionType === 'delete_section') {
    if (!payload.sectionId?.trim()) {
      throw new CivitaiShowcaseValidationError('sectionId is required to schedule section deletion.');
    }
  } else if (actionType === 'add_item') {
    if (
      !payload.sectionId?.trim() ||
      !payload.entityType ||
      !Number.isInteger(Number(payload.entityId)) ||
      Number(payload.entityId) <= 0
    ) {
      throw new CivitaiShowcaseValidationError(
        'sectionId, entityType, and positive numeric entityId are required.'
      );
    }
    if (payload.sectionId === '__new__' && !payload.newSectionTitle?.trim()) {
      throw new CivitaiShowcaseValidationError('newSectionTitle is required for a new section.');
    }
  }
}

/** Lists pending, running, failed, and recent completed showcase schedules. */
export function listCivitaiShowcaseSchedules(opts?: {
  limit?: number;
}): CivitaiShowcaseScheduleRecord[] {
  const limit = Math.max(1, Math.min(200, opts?.limit ?? 100));
  const rows = db
    .prepare(
      `SELECT * FROM civitai_showcase_schedules
       WHERE status != 'cancelled'
       ORDER BY
         CASE WHEN status IN ('pending', 'running', 'failed') THEN 0 ELSE 1 END ASC,
         scheduled_at ASC
       LIMIT ?`
    )
    .all(limit) as ScheduleRow[];
  return rows.map(mapRow);
}

/** Creates a scheduled showcase job (plus an optional paired auto-hide job). */
export function createCivitaiShowcaseSchedule(
  req: CreateCivitaiShowcaseScheduleRequest
): { items: CivitaiShowcaseScheduleRecord[] } {
  validateSchedulePayload(req.actionType, req.payload);
  const scheduledAt = parseIsoOrThrow(req.scheduledAt, 'Scheduled time');
  const title = (req.title || '').trim() || buildDefaultTitle(req.actionType, req.payload);

  let autoHideIso: string | null = null;
  if (req.autoHideAt) {
    autoHideIso = parseIsoOrThrow(req.autoHideAt, 'Finish time');
    if (Date.parse(autoHideIso) <= Date.parse(scheduledAt)) {
      throw new CivitaiShowcaseValidationError('Finish time must be after the start time.');
    }
  }
  const finishAction: 'hide' | 'delete' = req.autoFinishAction === 'delete' ? 'delete' : 'hide';

  const insertStmt = db.prepare(`
    INSERT INTO civitai_showcase_schedules (action_type, title, scheduled_at, status, payload_json)
    VALUES (?, ?, ?, 'pending', ?)
  `);
  const selectById = db.prepare(`SELECT * FROM civitai_showcase_schedules WHERE id = ?`);

  const created: CivitaiShowcaseScheduleRecord[] = [];
  const tx = db.transaction(() => {
    const info = insertStmt.run(req.actionType, title, scheduledAt, JSON.stringify(req.payload));
    const mainRow = selectById.get(info.lastInsertRowid) as ScheduleRow;
    created.push(mapRow(mainRow));

    // Optional paired finish job (hide or delete) for publish/show actions
    const finishSectionId =
      req.actionType === 'upsert_section'
        ? req.payload.section?.id
        : req.actionType === 'set_visibility' && req.payload.enabled
        ? req.payload.sectionId
        : null;
    if (autoHideIso && finishSectionId) {
      const sectionName =
        req.payload.section?.title?.trim() || req.payload.sectionTitle?.trim() || finishSectionId;
      if (finishAction === 'delete') {
        const deletePayload: CivitaiShowcaseSchedulePayload = {
          sectionId: finishSectionId,
          sectionTitle: sectionName,
        };
        const deleteInfo = insertStmt.run(
          'delete_section',
          `Delete: ${sectionName}`,
          autoHideIso,
          JSON.stringify(deletePayload)
        );
        const deleteRow = selectById.get(deleteInfo.lastInsertRowid) as ScheduleRow;
        created.push(mapRow(deleteRow));
      } else {
        const hidePayload: CivitaiShowcaseSchedulePayload = {
          sectionId: finishSectionId,
          sectionTitle: sectionName,
          enabled: false,
        };
        const hideInfo = insertStmt.run(
          'set_visibility',
          `Hide: ${sectionName}`,
          autoHideIso,
          JSON.stringify(hidePayload)
        );
        const hideRow = selectById.get(hideInfo.lastInsertRowid) as ScheduleRow;
        created.push(mapRow(hideRow));
      }
    }
  });
  tx();

  return { items: created };
}

/** Reschedules, renames, or updates the section snapshot of a pending/failed showcase schedule job. */
export function updateCivitaiShowcaseSchedule(
  id: number,
  patch: UpdateCivitaiShowcaseScheduleRequest
): CivitaiShowcaseScheduleRecord {
  const existing = db
    .prepare(`SELECT * FROM civitai_showcase_schedules WHERE id = ?`)
    .get(id) as ScheduleRow | undefined;
  if (!existing) {
    throw new CivitaiShowcaseValidationError(`Showcase schedule #${id} not found.`, 404);
  }
  if (existing.status === 'completed' || existing.status === 'running') {
    throw new CivitaiShowcaseValidationError(
      `Cannot edit a showcase schedule that is already ${existing.status}.`
    );
  }

  const nextScheduledAt = patch.scheduledAt
    ? parseIsoOrThrow(patch.scheduledAt, 'Scheduled time')
    : existing.scheduled_at;

  const parsedExisting = mapRow(existing);
  let nextPayload = parsedExisting.payload;
  if (patch.payload) {
    validateSchedulePayload(parsedExisting.actionType, patch.payload);
    nextPayload = patch.payload;
  }
  // Reset retryCount when manually edited/rescheduled so the job gets a fresh automatic retry budget
  const { retryCount: _clearedRetry, ...cleanPayload } = nextPayload;

  const nextTitle =
    patch.title?.trim() ||
    (patch.payload ? buildDefaultTitle(parsedExisting.actionType, cleanPayload) : existing.title);

  db.prepare(
    `UPDATE civitai_showcase_schedules
     SET scheduled_at = ?, title = ?, payload_json = ?, status = 'pending', last_error = NULL, updated_at = datetime('now')
     WHERE id = ?`
  ).run(nextScheduledAt, nextTitle, JSON.stringify(cleanPayload), id);

  const updated = db
    .prepare(`SELECT * FROM civitai_showcase_schedules WHERE id = ?`)
    .get(id) as ScheduleRow;
  return mapRow(updated);
}

/** Deletes a scheduled showcase job from Couchy. */
export function deleteCivitaiShowcaseSchedule(id: number): { deleted: boolean } {
  const info = db.prepare(`DELETE FROM civitai_showcase_schedules WHERE id = ?`).run(id);
  return { deleted: info.changes > 0 };
}

/** Applies a single claimed schedule job against Civitai's live Showcase API. */
async function applyShowcaseSchedulePayload(
  record: CivitaiShowcaseScheduleRecord
): Promise<void> {
  const { actionType, payload } = record;

  if (actionType === 'add_item') {
    await addItemToCivitaiShowcase({
      sectionId: payload.sectionId!,
      entityType: payload.entityType!,
      entityId: Number(payload.entityId),
      newSectionTitle: payload.newSectionTitle,
    });
    return;
  }

  const live = await getCivitaiShowcaseState();

  if (actionType === 'upsert_section' && payload.section) {
    const incoming = payload.section;
    const exists = live.sections.some((s) => s.id === incoming.id);
    const nextSections = exists
      ? live.sections.map((s) => (s.id === incoming.id ? incoming : s))
      : [...live.sections, incoming];

    const key = `custom:${incoming.id}`;
    const desiredSetting: CivitaiProfileSectionSetting = {
      key,
      enabled: payload.setting?.enabled ?? true,
      ...(payload.setting?.width ? { width: payload.setting.width } : {}),
    };
    const hasSetting = live.profileSectionsSettings.some((s) => s.key === key);
    const nextSettings = hasSetting
      ? live.profileSectionsSettings.map((s) => (s.key === key ? { ...s, ...desiredSetting } : s))
      : [...live.profileSectionsSettings, desiredSetting];

    await saveCivitaiShowcaseSections({
      sections: nextSections,
      profileSectionsSettings: nextSettings,
    });
    return;
  }

  if (actionType === 'set_visibility' && payload.sectionId) {
    const key = `custom:${payload.sectionId}`;
    const sectionExists = live.sections.some((s) => s.id === payload.sectionId);
    if (!sectionExists) {
      throw new CivitaiShowcaseValidationError(
        `Showcase section "${payload.sectionTitle || payload.sectionId}" no longer exists on Civitai.`
      );
    }
    const enabled = Boolean(payload.enabled);
    const hasSetting = live.profileSectionsSettings.some((s) => s.key === key);
    const nextSettings = hasSetting
      ? live.profileSectionsSettings.map((s) =>
          s.key === key
            ? { ...s, enabled, ...(payload.width ? { width: payload.width } : {}) }
            : s
        )
      : [
          ...live.profileSectionsSettings,
          { key, enabled, ...(payload.width ? { width: payload.width } : {}) },
        ];

    await saveCivitaiShowcaseSections({
      sections: live.sections,
      profileSectionsSettings: nextSettings,
    });
    return;
  }

  if (actionType === 'delete_section' && payload.sectionId) {
    const key = `custom:${payload.sectionId}`;
    const nextSections = live.sections.filter((s) => s.id !== payload.sectionId);
    const nextSettings = live.profileSectionsSettings.filter((s) => s.key !== key);
    if (
      nextSections.length === live.sections.length &&
      nextSettings.length === live.profileSectionsSettings.length
    ) {
      // Already removed from Civitai; treat as idempotent success
      return;
    }
    await saveCivitaiShowcaseSections({
      sections: nextSections,
      profileSectionsSettings: nextSettings,
    });
  }
}

/** Atomically claims and executes a single showcase schedule job by ID. */
export async function executeCivitaiShowcaseScheduleById(
  id: number,
  options?: { allowRetry?: boolean }
): Promise<CivitaiShowcaseScheduleRecord> {
  const claim = db
    .prepare(
      `UPDATE civitai_showcase_schedules
       SET status = 'running', last_error = NULL, updated_at = datetime('now')
       WHERE id = ? AND status IN ('pending', 'failed')`
    )
    .run(id);

  if (claim.changes === 0) {
    const current = db
      .prepare(`SELECT * FROM civitai_showcase_schedules WHERE id = ?`)
      .get(id) as ScheduleRow | undefined;
    if (!current) {
      throw new CivitaiShowcaseValidationError(`Showcase schedule #${id} not found.`, 404);
    }
    return mapRow(current);
  }

  const row = db
    .prepare(`SELECT * FROM civitai_showcase_schedules WHERE id = ?`)
    .get(id) as ScheduleRow;
  const record = mapRow(row);

  try {
    await applyShowcaseSchedulePayload(record);
    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE civitai_showcase_schedules
       SET status = 'completed', executed_at = ?, last_error = NULL, updated_at = datetime('now')
       WHERE id = ?`
    ).run(nowIso, id);
    logger.info('CivitaiShowcaseScheduler', `Executed schedule #${id}: ${record.title}`);
  } catch (err: unknown) {
    const msg = getErrorMessage(err, 'Failed to execute scheduled showcase update.');
    const prevRetries = Number(record.payload.retryCount ?? 0);
    const canRetry = Boolean(options?.allowRetry) && prevRetries < MAX_AUTO_RETRIES;

    if (canRetry) {
      const nextRetry = prevRetries + 1;
      const nextRunIso = new Date(Date.now() + RETRY_DELAY_MS).toISOString();
      const nextPayload: CivitaiShowcaseSchedulePayload = {
        ...record.payload,
        retryCount: nextRetry,
      };
      const retryNote = `Retry ${nextRetry}/${MAX_AUTO_RETRIES} scheduled (+2m): ${msg}`;
      db.prepare(
        `UPDATE civitai_showcase_schedules
         SET status = 'pending', scheduled_at = ?, payload_json = ?, last_error = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextRunIso, JSON.stringify(nextPayload), retryNote, id);
      logger.warn(
        'CivitaiShowcaseScheduler',
        `Schedule #${id} failed; queued retry ${nextRetry}/${MAX_AUTO_RETRIES} at ${nextRunIso}: ${msg}`
      );
    } else {
      db.prepare(
        `UPDATE civitai_showcase_schedules
         SET status = 'failed', last_error = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(msg, id);
      logger.warn('CivitaiShowcaseScheduler', `Schedule #${id} failed: ${msg}`);
    }
  }

  notifyWorkspaceDataChanged();
  const finalRow = db
    .prepare(`SELECT * FROM civitai_showcase_schedules WHERE id = ?`)
    .get(id) as ScheduleRow;
  return mapRow(finalRow);
}

/** Runs all due pending showcase schedules sequentially (also catches up jobs missed while offline). */
async function processDueShowcaseSchedules(): Promise<void> {
  if (isSweepRunning) return;
  isSweepRunning = true;
  try {
    const nowIso = new Date().toISOString();
    const dueRows = db
      .prepare(
        `SELECT id FROM civitai_showcase_schedules
         WHERE status = 'pending' AND scheduled_at <= ?
         ORDER BY scheduled_at ASC, id ASC
         LIMIT 20`
      )
      .all(nowIso) as Array<{ id: number }>;

    for (const row of dueRows) {
      await executeCivitaiShowcaseScheduleById(Number(row.id), { allowRetry: true });
    }
  } catch (err: unknown) {
    logger.error('CivitaiShowcaseScheduler', 'Error during showcase schedule sweep', err);
  } finally {
    isSweepRunning = false;
  }
}

/** Starts the background Civitai Showcase Scheduler (30s polling + startup catch-up). */
export function startCivitaiShowcaseScheduler(): void {
  if (pollTimer || startupTimer) return;

  // Recover any jobs left in 'running' state after an unexpected server restart
  try {
    db.prepare(
      `UPDATE civitai_showcase_schedules SET status = 'pending', updated_at = datetime('now') WHERE status = 'running'`
    ).run();
  } catch {
    // Ignore if table not ready yet
  }

  startupTimer = setTimeout(() => {
    startupTimer = null;
    void processDueShowcaseSchedules();
  }, STARTUP_DELAY_MS);
  startupTimer.unref?.();

  pollTimer = setInterval(() => {
    void processDueShowcaseSchedules();
  }, POLL_INTERVAL_MS);
  pollTimer.unref?.();
}

/** Stops the background Civitai Showcase Scheduler during graceful shutdown. */
export function stopCivitaiShowcaseScheduler(): void {
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}
