import { db } from '../../../db.ts';
import type {
  CivitaiCampaignArchetype,
  CivitaiCampaignCheckinAction,
  CivitaiCampaignCheckinRecord,
  CivitaiCampaignCoachTone,
  CivitaiCampaignCreateQuestInput,
  CivitaiCampaignCreateRequest,
  CivitaiCampaignDebrief,
  CivitaiCampaignListResponse,
  CivitaiCampaignMetricKind,
  CivitaiCampaignMvpSummary,
  CivitaiCampaignProposedQuest,
  CivitaiCampaignRecord,
  CivitaiCampaignSlot,
  CivitaiCampaignStatus,
  CivitaiCampaignUpdateRequest,
} from '../../../../shared/civitaiCampaignTypes.ts';
import {
  buildCampaignCalibrationData,
  defaultMetricKindForArchetype,
  evaluateCampaignMetrics,
  readCurrentMetricBaseline,
} from './civitaiCampaignMetrics.ts';
import {
  buildDefaultQuestsForArchetype,
  computeCampaignMvpSummary,
  defaultActionTabForQuestType,
  hydrateQuestRow,
  type RawCampaignQuestRow,
} from './civitaiCampaignQuests.ts';
import { resolveDefaultLlmInfo } from '../analytics/civitaiAnalyticsBriefService.ts';

const DAY_MS = 86_400_000;

export class CivitaiCampaignError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'CivitaiCampaignError';
    this.statusCode = statusCode;
  }
}

const VALID_ARCHETYPES = new Set<CivitaiCampaignArchetype>([
  'leaderboard_climb',
  'model_push',
  'follower_sprint',
  'buzz_run',
  'consistency_engagement',
]);

const VALID_METRIC_KINDS = new Set<CivitaiCampaignMetricKind>([
  'leaderboard_rank',
  'model_downloads',
  'model_thumbs_up',
  'followers_delta',
  'buzz_earned',
  'posts_published',
  'post_reactions',
]);

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapCheckinRow(row: any): CivitaiCampaignCheckinRecord {
  return {
    id: Number(row.id),
    campaignId: Number(row.campaign_id),
    coachTone: row.coach_tone === 'arcade' ? 'arcade' : 'tactical',
    paceStatus: row.pace_status || 'on_pace',
    progressPct: Number(row.progress_pct || 0),
    headline: String(row.headline || ''),
    summary: String(row.summary || ''),
    actions: safeJsonParse<CivitaiCampaignCheckinAction[]>(row.actions_json, []),
    proposedQuests: safeJsonParse<CivitaiCampaignProposedQuest[]>(row.proposed_quests_json, []),
    llmModel: row.llm_model ?? null,
    createdAt: String(row.created_at || ''),
  };
}

/** Hydrates a raw `civitai_campaigns` row with live metrics, quests, and check-ins. */
export function hydrateCampaignRow(row: any, nowIso?: string): CivitaiCampaignRecord {
  const evalResult = evaluateCampaignMetrics({
    archetype: row.archetype as CivitaiCampaignArchetype,
    metricKind: row.metric_kind as CivitaiCampaignMetricKind,
    targetDomain: row.target_domain ?? null,
    targetLeaderboardId: row.target_leaderboard_id ?? null,
    targetModelId: row.target_model_id ?? null,
    baselineValue: Number(row.baseline_value ?? 0),
    targetValue: Number(row.target_value ?? 0),
    finalValue: row.final_value !== null && row.final_value !== undefined ? Number(row.final_value) : null,
    status: String(row.status || 'active'),
    startsAt: String(row.starts_at),
    endsAt: String(row.ends_at),
    nowIso,
  });

  const questRows = db
    .prepare('SELECT * FROM civitai_campaign_quests WHERE campaign_id = ? ORDER BY id ASC')
    .all(Number(row.id)) as RawCampaignQuestRow[];

  const quests = questRows.map((q) =>
    hydrateQuestRow(q, {
      id: Number(row.id),
      status: String(row.status || 'active'),
      startsAt: String(row.starts_at),
      endsAt: String(row.ends_at),
      targetModelId: row.target_model_id ?? null,
      baselineValue: Number(row.baseline_value ?? 0),
      metricKind: String(row.metric_kind),
    })
  );

  const checkinRows = db
    .prepare('SELECT * FROM civitai_campaign_checkins WHERE campaign_id = ? ORDER BY created_at DESC, id DESC LIMIT 12')
    .all(Number(row.id)) as any[];
  const checkins = checkinRows.map(mapCheckinRow);

  return {
    id: Number(row.id),
    slot: row.slot === 'side_quest' ? 'side_quest' : 'primary',
    title: String(row.title || ''),
    archetype: row.archetype as CivitaiCampaignArchetype,
    metricKind: row.metric_kind as CivitaiCampaignMetricKind,
    coachTone: row.coach_tone === 'arcade' ? 'arcade' : 'tactical',
    status: row.status as CivitaiCampaignStatus,
    targetDomain: row.target_domain === 'civitai.red' ? 'civitai.red' : row.target_domain === 'civitai.com' ? 'civitai.com' : null,
    targetLeaderboardId: row.target_leaderboard_id ?? null,
    targetLeaderboardTitle: row.target_leaderboard_title ?? null,
    targetModelId: row.target_model_id ?? null,
    targetModelName: row.target_model_name ?? null,
    targetCharacterName: row.target_character_name ?? null,
    baselineValue: Number(row.baseline_value ?? 0),
    currentValue: evalResult.currentValue,
    targetValue: Number(row.target_value ?? 0),
    deltaValue: evalResult.deltaValue,
    unitLabel: evalResult.unitLabel,
    lowerIsBetter: evalResult.lowerIsBetter,
    progressPct: evalResult.progressPct,
    overdrivePct: evalResult.overdrivePct,
    paceStatus: evalResult.paceStatus,
    expectedPacePct: evalResult.expectedPacePct,
    projectedFinishValue: evalResult.projectedFinishValue,
    durationDays: Number(row.duration_days || 14),
    daysElapsed: evalResult.daysElapsed,
    daysRemaining: evalResult.daysRemaining,
    isPastEndDate: evalResult.isPastEndDate,
    startsAt: String(row.starts_at),
    endsAt: String(row.ends_at),
    completedAt: row.completed_at ?? null,
    scheduleNotes: row.schedule_notes ?? null,
    paceSeries: evalResult.paceSeries,
    quests,
    latestCheckin: checkins[0] ?? null,
    checkins,
    mvpSummary: safeJsonParse<CivitaiCampaignMvpSummary | null>(row.mvp_summary_json, null),
    debrief: safeJsonParse<CivitaiCampaignDebrief | null>(row.debrief_json, null),
    createdAt: String(row.created_at || ''),
  };
}

export function getCampaignById(campaignId: number, nowIso?: string): CivitaiCampaignRecord {
  const row = db.prepare('SELECT * FROM civitai_campaigns WHERE id = ?').get(campaignId) as any;
  if (!row) {
    throw new CivitaiCampaignError('Campaign not found.', 404);
  }
  return hydrateCampaignRow(row, nowIso);
}

/** Lists active Primary + Side Quest campaigns and archived Hall of Fame runs. */
export async function listCampaigns(options?: {
  llmStatusFn?: () => Promise<{ online: boolean; selectedModel: string | null }>;
  nowIso?: string;
}): Promise<CivitaiCampaignListResponse> {
  const llm = await (options?.llmStatusFn ?? resolveDefaultLlmInfo)();
  const rows = db
    .prepare('SELECT * FROM civitai_campaigns ORDER BY created_at DESC, id DESC LIMIT 60')
    .all() as any[];

  let activePrimary: CivitaiCampaignRecord | null = null;
  let activeSideQuest: CivitaiCampaignRecord | null = null;
  const archived: CivitaiCampaignRecord[] = [];

  for (const row of rows) {
    const hydrated = hydrateCampaignRow(row, options?.nowIso);
    if (hydrated.status === 'active') {
      if (hydrated.slot === 'primary' && !activePrimary) {
        activePrimary = hydrated;
      } else if (hydrated.slot === 'side_quest' && !activeSideQuest) {
        activeSideQuest = hydrated;
      } else {
        archived.push(hydrated);
      }
    } else {
      archived.push(hydrated);
    }
  }

  return {
    activePrimary,
    activeSideQuest,
    archived,
    llmOnline: llm.online,
    llmModel: llm.selectedModel,
  };
}

/**
 * Returns a compact read-only summary of active campaigns for Advisor chat context & tool lookups.
 */
export function getActiveCampaignsAdvisorSnapshot(nowIso?: string): {
  hasActiveCampaigns: boolean;
  campaigns: Array<{
    id: number;
    slot: CivitaiCampaignSlot;
    title: string;
    archetype: CivitaiCampaignArchetype;
    metricKind: CivitaiCampaignMetricKind;
    targetLabel: string;
    baselineValue: number;
    currentValue: number;
    targetValue: number;
    deltaValue: number;
    unitLabel: string;
    progressPct: number;
    overdrivePct: number;
    paceStatus: string;
    daysElapsed: number;
    daysRemaining: number;
    scheduleNotes: string | null;
    openQuests: Array<{ title: string; currentCount: number; targetCount: number; actionTab: string }>;
    completedQuestsCount: number;
  }>;
} {
  const rows = db
    .prepare("SELECT * FROM civitai_campaigns WHERE status = 'active' ORDER BY slot ASC, id DESC")
    .all() as any[];

  const campaigns = rows.map((row) => {
    const c = hydrateCampaignRow(row, nowIso);
    const targetLabel =
      c.targetLeaderboardTitle || c.targetModelName || c.targetCharacterName || c.archetype;
    return {
      id: c.id,
      slot: c.slot,
      title: c.title,
      archetype: c.archetype,
      metricKind: c.metricKind,
      targetLabel,
      baselineValue: c.baselineValue,
      currentValue: c.currentValue,
      targetValue: c.targetValue,
      deltaValue: c.deltaValue,
      unitLabel: c.unitLabel,
      progressPct: c.progressPct,
      overdrivePct: c.overdrivePct,
      paceStatus: c.paceStatus,
      daysElapsed: c.daysElapsed,
      daysRemaining: c.daysRemaining,
      scheduleNotes: c.scheduleNotes,
      openQuests: c.quests
        .filter((q) => !q.completed)
        .map((q) => ({
          title: q.title,
          currentCount: q.currentCount,
          targetCount: q.targetCount,
          actionTab: q.actionTab,
        })),
      completedQuestsCount: c.quests.filter((q) => q.completed).length,
    };
  });

  return { hasActiveCampaigns: campaigns.length > 0, campaigns };
}

/** Creates a new active Primary Campaign or Side Quest, freezing the current SQLite baseline. */
export function createCampaign(
  payload: CivitaiCampaignCreateRequest,
  nowIso?: string
): CivitaiCampaignRecord {
  const slot: CivitaiCampaignSlot = payload.slot === 'side_quest' ? 'side_quest' : 'primary';
  const existingInSlot = db
    .prepare("SELECT id FROM civitai_campaigns WHERE status = 'active' AND slot = ? LIMIT 1")
    .get(slot) as { id: number } | undefined;
  if (existingInSlot) {
    throw new CivitaiCampaignError(
      slot === 'primary'
        ? 'A Primary Campaign is already active. Complete or archive it before starting another Primary Campaign, or launch this as a Side Quest.'
        : 'A Side Quest is already active. Complete or archive it before launching a new Side Quest.',
      409
    );
  }

  const archetype = payload.archetype;
  if (!VALID_ARCHETYPES.has(archetype)) {
    throw new CivitaiCampaignError('Invalid campaign archetype.', 400);
  }

  const metricKind = payload.metricKind || defaultMetricKindForArchetype(archetype);
  if (!VALID_METRIC_KINDS.has(metricKind)) {
    throw new CivitaiCampaignError('Invalid campaign metric kind.', 400);
  }

  const title = String(payload.title || '').trim().slice(0, 140);
  if (!title) {
    throw new CivitaiCampaignError('Campaign title is required.', 400);
  }

  const durationDays = Math.min(90, Math.max(3, Math.round(Number(payload.durationDays) || 14)));
  const coachTone: CivitaiCampaignCoachTone = payload.coachTone === 'arcade' ? 'arcade' : 'tactical';
  const targetDomain =
    payload.targetDomain === 'civitai.red'
      ? 'civitai.red'
      : payload.targetDomain === 'civitai.com'
        ? 'civitai.com'
        : null;

  const baselineValue = readCurrentMetricBaseline({
    archetype,
    metricKind,
    targetDomain,
    targetLeaderboardId: payload.targetLeaderboardId ?? null,
    targetModelId: payload.targetModelId ?? null,
  });

  const targetValue = Number(payload.targetValue);
  if (!Number.isFinite(targetValue) || targetValue <= 0) {
    throw new CivitaiCampaignError('Target value must be a positive number.', 400);
  }
  if (metricKind === 'leaderboard_rank' && targetValue >= baselineValue && baselineValue > 1) {
    throw new CivitaiCampaignError(
      `For a Leaderboard Climb, target rank (#${targetValue}) must be higher (a smaller number) than your starting rank (#${baselineValue}).`,
      400
    );
  }
  if (
    (metricKind === 'followers_delta' ||
      metricKind === 'model_downloads' ||
      metricKind === 'model_thumbs_up') &&
    targetValue <= baselineValue
  ) {
    throw new CivitaiCampaignError(
      `Target value (${targetValue}) must be greater than your current baseline (${baselineValue}).`,
      400
    );
  }

  const startsAt = nowIso ?? new Date().toISOString();
  const endsAt = new Date(Date.parse(startsAt) + durationDays * DAY_MS).toISOString();

  const insertQuestStmt = db.prepare(
    `INSERT INTO civitai_campaign_quests
      (campaign_id, quest_type, title, description, target_count, params_json, action_tab, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  let questsToInsert: CivitaiCampaignCreateQuestInput[] = Array.isArray(payload.quests)
    ? payload.quests
    : [];

  if (questsToInsert.length === 0) {
    const cal = buildCampaignCalibrationData({ online: false, selectedModel: null });
    questsToInsert = buildDefaultQuestsForArchetype({
      archetype,
      durationDays,
      medianReactions: cal.baselines.medianPostReactions30d,
      bestWeekdays: cal.baselines.bestWeekdays,
      targetModelId: payload.targetModelId ?? null,
      targetModelName: payload.targetModelName ?? null,
    });
  }

  const tx = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO civitai_campaigns (
          slot, title, archetype, metric_kind, coach_tone, status,
          target_domain, target_leaderboard_id, target_leaderboard_title,
          target_model_id, target_model_name, target_character_name,
          baseline_value, target_value, duration_days, starts_at, ends_at, schedule_notes
        ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        slot,
        title,
        archetype,
        metricKind,
        coachTone,
        targetDomain,
        payload.targetLeaderboardId?.trim() || null,
        payload.targetLeaderboardTitle?.trim() || null,
        payload.targetModelId?.trim() || null,
        payload.targetModelName?.trim() || null,
        payload.targetCharacterName?.trim() || null,
        baselineValue,
        targetValue,
        durationDays,
        startsAt,
        endsAt,
        payload.scheduleNotes?.trim().slice(0, 600) || null
      );

    const campaignId = Number(info.lastInsertRowid);
    for (const q of questsToInsert.slice(0, 10)) {
      const qTitle = String(q.title || '').trim().slice(0, 160);
      if (!qTitle) continue;
      insertQuestStmt.run(
        campaignId,
        q.questType,
        qTitle,
        q.description?.trim().slice(0, 300) || null,
        Math.max(1, Math.min(10000, Math.round(Number(q.targetCount) || 1))),
        JSON.stringify(q.params || {}),
        q.actionTab || defaultActionTabForQuestType(q.questType),
        q.source || 'template'
      );
    }
    return campaignId;
  });

  const newId = tx();
  return getCampaignById(newId, startsAt);
}

/** Updates mutable settings (title, targetValue, coachTone, durationDays, scheduleNotes) on an active campaign. */
export function updateCampaign(
  campaignId: number,
  patch: CivitaiCampaignUpdateRequest
): CivitaiCampaignRecord {
  const existing = getCampaignById(campaignId);
  if (existing.status !== 'active') {
    throw new CivitaiCampaignError('Only active campaigns can be edited.', 400);
  }

  const nextTitle =
    patch.title !== undefined ? String(patch.title).trim().slice(0, 140) || existing.title : existing.title;
  const nextTone: CivitaiCampaignCoachTone =
    patch.coachTone === 'arcade' || patch.coachTone === 'tactical'
      ? patch.coachTone
      : existing.coachTone;
  const nextTarget =
    patch.targetValue !== undefined && Number.isFinite(Number(patch.targetValue)) && Number(patch.targetValue) > 0
      ? Number(patch.targetValue)
      : existing.targetValue;
  const nextDuration =
    patch.durationDays !== undefined
      ? Math.min(90, Math.max(3, Math.round(Number(patch.durationDays) || existing.durationDays)))
      : existing.durationDays;
  const nextEndsAt = new Date(Date.parse(existing.startsAt) + nextDuration * DAY_MS).toISOString();
  const nextNotes =
    patch.scheduleNotes !== undefined
      ? patch.scheduleNotes?.trim().slice(0, 600) || null
      : existing.scheduleNotes;

  db.prepare(
    `UPDATE civitai_campaigns
     SET title = ?, target_value = ?, coach_tone = ?, duration_days = ?, ends_at = ?,
         schedule_notes = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(nextTitle, nextTarget, nextTone, nextDuration, nextEndsAt, nextNotes, campaignId);

  return getCampaignById(campaignId);
}

/** Appends a quest to an active campaign. */
export function addCampaignQuest(
  campaignId: number,
  input: CivitaiCampaignCreateQuestInput
): CivitaiCampaignRecord {
  const campaign = getCampaignById(campaignId);
  if (campaign.status !== 'active') {
    throw new CivitaiCampaignError('Cannot add quests to an archived campaign.', 400);
  }
  const title = String(input.title || '').trim().slice(0, 160);
  if (!title) {
    throw new CivitaiCampaignError('Quest title is required.', 400);
  }

  db.prepare(
    `INSERT INTO civitai_campaign_quests
      (campaign_id, quest_type, title, description, target_count, params_json, action_tab, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    campaignId,
    input.questType,
    title,
    input.description?.trim().slice(0, 300) || null,
    Math.max(1, Math.min(10000, Math.round(Number(input.targetCount) || 1))),
    JSON.stringify(input.params || {}),
    input.actionTab || defaultActionTabForQuestType(input.questType),
    input.source || 'user'
  );

  return getCampaignById(campaignId);
}

/** Toggles manual completion state for checklist / article quests. */
export function toggleCampaignQuestManual(
  campaignId: number,
  questId: number,
  completed: boolean
): CivitaiCampaignRecord {
  const campaign = getCampaignById(campaignId);
  if (campaign.status !== 'active') {
    throw new CivitaiCampaignError('Cannot modify quests on an archived campaign.', 400);
  }
  const info = db
    .prepare(
      `UPDATE civitai_campaign_quests
       SET manual_completed = ?, completed_at = ?
       WHERE id = ? AND campaign_id = ?`
    )
    .run(completed ? 1 : 0, completed ? new Date().toISOString() : null, questId, campaignId);
  if (info.changes === 0) {
    throw new CivitaiCampaignError('Quest not found.', 404);
  }
  return getCampaignById(campaignId);
}

/** Removes a quest from an active campaign. */
export function deleteCampaignQuest(campaignId: number, questId: number): CivitaiCampaignRecord {
  const campaign = getCampaignById(campaignId);
  if (campaign.status !== 'active') {
    throw new CivitaiCampaignError('Cannot remove quests from an archived campaign.', 400);
  }
  db.prepare('DELETE FROM civitai_campaign_quests WHERE id = ? AND campaign_id = ?').run(
    questId,
    campaignId
  );
  return getCampaignById(campaignId);
}

/**
 * Completes & archives a campaign into the Hall of Fame, freezing final telemetry,
 * quest counts, MVP post highlights, and an optional LLM After-Action Debrief.
 */
export function finalizeCampaignArchive(params: {
  campaignId: number;
  debrief?: CivitaiCampaignDebrief | null;
  nowIso?: string;
}): CivitaiCampaignRecord {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const live = getCampaignById(params.campaignId, nowIso);
  if (live.status !== 'active') {
    return live;
  }

  let finalStatus: CivitaiCampaignStatus;
  if (live.overdrivePct >= 10) {
    finalStatus = 'overdrive';
  } else if (live.progressPct >= 100) {
    finalStatus = 'completed';
  } else if (live.isPastEndDate) {
    finalStatus = 'missed';
  } else {
    finalStatus = 'ended_early';
  }

  const mvpSummary = computeCampaignMvpSummary({
    startsAt: live.startsAt,
    endsAt: nowIso,
    targetModelName: live.targetModelName,
    deltaValue: live.deltaValue,
    unitLabel: live.unitLabel,
  });

  const tx = db.transaction(() => {
    for (const q of live.quests) {
      db.prepare(
        `UPDATE civitai_campaign_quests
         SET frozen_current_count = ?, completed_at = COALESCE(completed_at, ?)
         WHERE id = ?`
      ).run(q.currentCount, q.completed ? nowIso : null, q.id);
    }

    db.prepare(
      `UPDATE civitai_campaigns
       SET status = ?, final_value = ?, completed_at = ?,
           mvp_summary_json = ?, debrief_json = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      finalStatus,
      live.currentValue,
      nowIso,
      JSON.stringify(mvpSummary),
      params.debrief ? JSON.stringify(params.debrief) : null,
      params.campaignId
    );
  });

  tx();
  return getCampaignById(params.campaignId, nowIso);
}

/** Permanently deletes a campaign (active or archived) and its child quests/check-ins. */
export function deleteCampaign(campaignId: number): boolean {
  const info = db.prepare('DELETE FROM civitai_campaigns WHERE id = ?').run(campaignId);
  return info.changes > 0;
}
