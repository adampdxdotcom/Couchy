import { db } from '../../../db.ts';
import { postChatCompletion } from '../../llm/llmClientService.ts';
import { resolveDefaultLlmInfo } from '../analytics/civitaiAnalyticsBriefService.ts';
import { buildCivitaiAnalyticsDigest } from '../analytics/civitaiAnalyticsDigestService.ts';
import {
  CIVITAI_DOMAIN_RULES,
  buildCompactDigestForLlm,
} from '../analytics/civitaiAnalyticsBriefPrompt.ts';
import {
  buildOfflineTacticalActions,
  getArchetypeTacticalPlaybook,
  getPaceTacticalDirective,
  selectCampaignStrategySignals,
  strategyLensForArchetype,
} from './civitaiCampaignPlaybook.ts';
import {
  buildCampaignCalibrationData,
  defaultMetricKindForArchetype,
  readCurrentMetricBaseline,
} from './civitaiCampaignMetrics.ts';
import {
  buildDefaultQuestsForArchetype,
  defaultActionTabForQuestType,
} from './civitaiCampaignQuests.ts';
import { countUnsharedHighRatedForModel } from '../schedule/civitaiPromoteCandidatesService.ts';
import {
  CivitaiCampaignError,
  addCampaignQuest,
  getCampaignById,
} from './civitaiCampaignService.ts';
import type {
  CivitaiCampaignActionTab,
  CivitaiCampaignArchetype,
  CivitaiCampaignCheckinAction,
  CivitaiCampaignCheckinRecord,
  CivitaiCampaignCoachTone,
  CivitaiCampaignDebrief,
  CivitaiCampaignMetricKind,
  CivitaiCampaignPlanDraftRequest,
  CivitaiCampaignPlanDraftResponse,
  CivitaiCampaignProposedQuest,
  CivitaiCampaignRecord,
} from '../../../../shared/civitaiCampaignTypes.ts';

const LLM_COACH_TIMEOUT_MS = 60_000;

const ALLOWED_AUTO_QUEST_TYPES = new Set<CivitaiCampaignProposedQuest['questType']>([
  'publish_posts',
  'schedule_showcase_posts',
  'publish_article',
  'post_in_peak_window',
  'beat_median_reactions',
  'posting_streak_days',
  'model_milestone',
]);

const ALLOWED_ACTION_TABS = new Set<CivitaiCampaignActionTab>([
  'showcase',
  'schedule',
  'articles',
  'stats',
  'upload',
  'buzz',
  'insights',
  'advisor',
]);

export interface CampaignCoachDeps {
  statusFn?: () => Promise<{ online: boolean; baseUrl: string; selectedModel: string | null }>;
  completionFn?: typeof postChatCompletion;
  nowIso?: string;
}

function toneInstruction(tone: CivitaiCampaignCoachTone): string {
  if (tone === 'arcade') {
    return 'COACH VOICE (Arcade Commander): Energetic, motivating RPG mission-briefing style (use crisp tactical energy like "Mission Briefing", "Checkpoint", "Stretch Push"), while keeping EVERY number, date, model name, and action 100% factual and grounded in the JSON data. Never invent fake XP or fake stats.';
  }
  return 'COACH VOICE (Tactical Strategist): Crisp, calm, analytical creator strategist. Direct, practical, zero fluff, grounded strictly in observed metrics.';
}

/** Extracts outermost JSON object from raw LLM text or ```json fences. */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const candidates: string[] = [trimmed];
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) candidates.unshift(fenceMatch[1].trim());
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) {
    candidates.push(trimmed.slice(first, last + 1));
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

function sanitizeProposedQuests(raw: unknown): CivitaiCampaignProposedQuest[] {
  if (!Array.isArray(raw)) return [];
  const out: CivitaiCampaignProposedQuest[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const qt = String(obj.questType || '').trim() as CivitaiCampaignProposedQuest['questType'];
    if (!ALLOWED_AUTO_QUEST_TYPES.has(qt)) continue;
    const title = String(obj.title || '').trim().slice(0, 140);
    if (!title) continue;
    const rawTab = String(obj.actionTab || '').trim() as CivitaiCampaignActionTab;
    const actionTab = ALLOWED_ACTION_TABS.has(rawTab)
      ? rawTab
      : defaultActionTabForQuestType(qt);
    out.push({
      questType: qt,
      title,
      description: String(obj.description || '').trim().slice(0, 240),
      targetCount: Math.max(1, Math.min(500, Math.round(Number(obj.targetCount) || 1))),
      actionTab,
      params:
        obj.params && typeof obj.params === 'object' && !Array.isArray(obj.params)
          ? (obj.params as CivitaiCampaignProposedQuest['params'])
          : undefined,
    });
    if (out.length >= 6) break;
  }
  return out;
}

function sanitizeCheckinActions(raw: unknown): CivitaiCampaignCheckinAction[] {
  if (!Array.isArray(raw)) return [];
  const out: CivitaiCampaignCheckinAction[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const title = String(obj.title || '').trim().slice(0, 120);
    const detail = String(obj.detail || '').trim().slice(0, 260);
    if (!title || !detail) continue;
    const rawTab = String(obj.actionTab || '').trim() as CivitaiCampaignActionTab;
    out.push({
      title,
      detail,
      actionTab: ALLOWED_ACTION_TABS.has(rawTab) ? rawTab : 'schedule',
    });
    if (out.length >= 4) break;
  }
  return out;
}

/** Computes a realistic deterministic target from local 30-day baselines. */
function computeDeterministicTarget(params: {
  archetype: CivitaiCampaignArchetype;
  metricKind: CivitaiCampaignMetricKind;
  baselineValue: number;
  durationDays: number;
  calibration: ReturnType<typeof buildCampaignCalibrationData>;
  targetModelId?: string | null;
}): { title: string; targetValue: number; rationale: string; scheduleNotes: string } {
  const { archetype, metricKind, baselineValue, durationDays, calibration } = params;
  const scale = durationDays / 30;
  const peakDays =
    calibration.baselines.bestWeekdays.length > 0
      ? calibration.baselines.bestWeekdays.join(' & ')
      : 'Thu & Fri';

  switch (metricKind) {
    case 'leaderboard_rank': {
      const climb = Math.max(5, Math.min(50, Math.round(baselineValue * 0.18)));
      const target = Math.max(1, baselineValue - climb);
      return {
        title: `${durationDays}-Day Leaderboard Push to Top ${target}`,
        targetValue: target,
        rationale: `Calibrated for a ${climb}-rank climb from #${baselineValue} over ${durationDays} days.`,
        scheduleNotes: `Concentrate strongest showcase posts on ${peakDays} and maintain steady cadence across the window.`,
      };
    }
    case 'model_downloads':
    case 'model_thumbs_up': {
      const model = calibration.models.find((m) => m.civitaiModelId === params.targetModelId);
      const rate30 =
        metricKind === 'model_downloads'
          ? model?.downloads30dDelta ?? 120
          : model?.thumbsUp30dDelta ?? 12;
      const gain = Math.max(metricKind === 'model_downloads' ? 50 : 5, Math.round(rate30 * scale * 1.25));
      const label = metricKind === 'model_downloads' ? 'Downloads' : 'Thumbs-Up';
      return {
        title: `${model?.name || 'Model'} ${durationDays}-Day ${label} Push`,
        targetValue: baselineValue + gain,
        rationale: `Targets +${gain} ${label.toLowerCase()} (~25% above recent 30-day pace) for ${model?.name || 'your selected model'}.`,
        scheduleNotes: `Pair a Showcase pin on ${peakDays} with fresh sample posts and a companion guide article.`,
      };
    }
    case 'followers_delta': {
      const gain = Math.max(15, Math.round(calibration.baselines.followers30dDelta * scale * 1.25));
      return {
        title: `${durationDays}-Day Follower Sprint (+${gain})`,
        targetValue: baselineValue + gain,
        rationale: `Pushes +25% above your 30-day follower pace (${calibration.baselines.followers30dDelta}/30d) using ${calibration.baselines.unsharedHighRatedImages} unshared 4★+ images ready in your library.`,
        scheduleNotes: `Post 3–4 times per week with peak-day anchors on ${peakDays}.`,
      };
    }
    case 'buzz_earned': {
      const target = Math.max(500, Math.round(calibration.baselines.buzz30dEarned * scale * 1.2));
      return {
        title: `${durationDays}-Day Buzz Run (${target.toLocaleString()} Buzz)`,
        targetValue: target,
        rationale: `Targets ${target.toLocaleString()} Buzz earned (~20% stretch over your recent ${calibration.baselines.buzz30dEarned.toLocaleString()} Buzz/30d pace).`,
        scheduleNotes: `Spotlight generator-friendly LoRAs on ${peakDays} and publish metadata-complete posts.`,
      };
    }
    case 'posts_published':
    case 'post_reactions': {
      const target =
        metricKind === 'posts_published'
          ? Math.max(4, Math.round(Math.max(6, calibration.baselines.posts30dCount) * scale * 1.15))
          : Math.max(
              50,
              Math.round(
                Math.max(6, calibration.baselines.posts30dCount) *
                  Math.max(10, calibration.baselines.medianPostReactions30d) *
                  scale *
                  1.2
              )
            );
      return {
        title:
          metricKind === 'posts_published'
            ? `${durationDays}-Day Consistency Run (${target} Posts)`
            : `${durationDays}-Day Engagement Push (${target} Reactions)`,
        targetValue: target,
        rationale: `Built from your recent 30-day output (${calibration.baselines.posts30dCount} posts, median ${calibration.baselines.medianPostReactions30d} reactions/post).`,
        scheduleNotes: `Pre-schedule drops in advance and protect your ${peakDays} prime slots.`,
      };
    }
  }
}

/**
 * Drafts a calibrated Campaign Plan (target, schedule notes, and auto-verifiable quests)
 * using the Local LLM when online, falling back cleanly to deterministic calibration if offline.
 */
export async function generateCampaignPlanDraft(
  payload: CivitaiCampaignPlanDraftRequest,
  deps?: CampaignCoachDeps
): Promise<CivitaiCampaignPlanDraftResponse> {
  const archetype = payload.archetype;
  const metricKind = payload.metricKind || defaultMetricKindForArchetype(archetype);
  const durationDays = Math.min(90, Math.max(3, Math.round(Number(payload.durationDays) || 14)));
  const coachTone: CivitaiCampaignCoachTone = payload.coachTone === 'arcade' ? 'arcade' : 'tactical';
  const nowIso = deps?.nowIso ?? new Date().toISOString();

  const llmInfo = await (deps?.statusFn ?? resolveDefaultLlmInfo)();
  const calibration = buildCampaignCalibrationData({
    online: llmInfo.online,
    selectedModel: llmInfo.selectedModel,
  });

  const baselineValue = readCurrentMetricBaseline({
    archetype,
    metricKind,
    targetDomain: payload.targetDomain ?? null,
    targetLeaderboardId: payload.targetLeaderboardId ?? null,
    targetModelId: payload.targetModelId ?? null,
  });

  const det = computeDeterministicTarget({
    archetype,
    metricKind,
    baselineValue,
    durationDays,
    calibration,
    targetModelId: payload.targetModelId ?? null,
  });

  const selectedModel = calibration.models.find((m) => m.civitaiModelId === payload.targetModelId);
  const defaultQuests: CivitaiCampaignProposedQuest[] = buildDefaultQuestsForArchetype({
    archetype,
    durationDays,
    medianReactions: calibration.baselines.medianPostReactions30d,
    bestWeekdays: calibration.baselines.bestWeekdays,
    targetModelId: payload.targetModelId ?? null,
    targetModelName: selectedModel?.name ?? null,
  }).map((q) => ({
    questType: q.questType as CivitaiCampaignProposedQuest['questType'],
    title: q.title,
    description: q.description || '',
    targetCount: q.targetCount,
    actionTab: q.actionTab || defaultActionTabForQuestType(q.questType),
    params: q.params,
  }));

  if (!llmInfo.online) {
    return {
      title: det.title,
      archetype,
      metricKind,
      durationDays,
      baselineValue,
      recommendedTargetValue: det.targetValue,
      rationale: det.rationale,
      scheduleNotes: det.scheduleNotes,
      quests: defaultQuests,
      coachTone,
      llmModel: null,
      usedFallback: true,
    };
  }

  const selectedLeaderboard = calibration.leaderboards.find(
    (l) => l.leaderboardId === payload.targetLeaderboardId
  );

  let compactDigest: unknown = null;
  try {
    const digest = buildCivitaiAnalyticsDigest({
      windowDays: 30,
      modelIdFilter: payload.targetModelId ?? null,
      nowIso,
    });
    compactDigest = buildCompactDigestForLlm(
      digest,
      strategyLensForArchetype(
        archetype,
        payload.targetLeaderboardId ?? null,
        selectedLeaderboard?.leaderboardTitle ?? null
      )
    );
  } catch {
    compactDigest = null;
  }

  const systemPrompt = [
    'You are designing a strategic, telemetry-backed Civitai creator Campaign plan.',
    toneInstruction(coachTone),
    'STRICT RULES:',
    '1. Base targets ONLY on the provided calibration numbers, digest, and triggered Civitai strategy signals. Never invent metrics or fake stats.',
    '2. Write in plain creator-facing English — NEVER paste raw camelCase JSON field names into titles, rationale, schedule notes, or quests.',
    '3. For `leaderboard_rank`, `recommendedTargetValue` MUST be strictly LESS than `baselineValue` (e.g. rank 120 -> 95).',
    '4. For `followers_delta`, `model_downloads`, or `model_thumbs_up`, `recommendedTargetValue` MUST be strictly GREATER than `baselineValue`.',
    '5. Every quest MUST use one of these exact `questType` values: "publish_posts", "schedule_showcase_posts", "publish_article", "post_in_peak_window", "beat_median_reactions", "posting_streak_days", "model_milestone".',
    '6. Every quest `actionTab` MUST be one of: "showcase", "schedule", "articles", "stats", "buzz", "insights", "advisor".',
    '7. Weave concrete Civitai platform tactics from the playbook and any `triggeredStrategySignals` into `rationale`, `scheduleNotes`, and quest descriptions (never give generic social-media advice).',
    '',
    ...getArchetypeTacticalPlaybook(
      archetype,
      metricKind,
      payload.targetLeaderboardId ?? null,
      selectedLeaderboard?.leaderboardTitle ?? null
    ),
    '',
    ...CIVITAI_DOMAIN_RULES,
    '',
    'Respond with ONLY valid JSON (no markdown fences):',
    '{',
    '  "title": "Punchy campaign title (max 70 chars)",',
    '  "recommendedTargetValue": 123,',
    '  "rationale": "2 concise sentences explaining why this target fits recent baseline pace and Civitai mechanics",',
    '  "scheduleNotes": "1-2 concise sentences specifying weekly cadence, best posting days, and platform tactic",',
    '  "quests": [',
    '    { "questType": "publish_posts", "title": "...", "description": "...", "targetCount": 4, "actionTab": "schedule" }',
    '  ]',
    '}',
    'Include 3 to 5 concrete, auto-verifiable quests.',
  ].join('\n');

  const userPrompt = JSON.stringify({
    requestedArchetype: archetype,
    requestedMetricKind: metricKind,
    durationDays,
    baselineValue,
    deterministicSuggestion: det.targetValue,
    targetModel: selectedModel ?? null,
    targetLeaderboardId: payload.targetLeaderboardId ?? null,
    customGoalHint: payload.customGoalHint?.trim().slice(0, 240) || null,
    calibrationBaselines: calibration.baselines,
    digestSummary: compactDigest,
  });

  try {
    const completion = await (deps?.completionFn ?? postChatCompletion)({
      baseUrl: llmInfo.baseUrl,
      model: llmInfo.selectedModel || 'local-model',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: coachTone === 'arcade' ? 0.55 : 0.3,
      maxTokens: 900,
      timeoutMs: LLM_COACH_TIMEOUT_MS,
    });

    const parsed = extractJsonObject(completion.content);
    if (!parsed) {
      throw new Error('Non-JSON response');
    }

    const rawTarget = Number(parsed.recommendedTargetValue);
    let recommendedTargetValue = det.targetValue;
    if (Number.isFinite(rawTarget) && rawTarget > 0) {
      if (metricKind === 'leaderboard_rank') {
        if (rawTarget < baselineValue || baselineValue <= 1) {
          recommendedTargetValue = Math.max(1, Math.round(rawTarget));
        }
      } else if (
        metricKind === 'followers_delta' ||
        metricKind === 'model_downloads' ||
        metricKind === 'model_thumbs_up'
      ) {
        if (rawTarget > baselineValue) recommendedTargetValue = Math.round(rawTarget);
      } else {
        recommendedTargetValue = Math.round(rawTarget);
      }
    }

    const parsedQuests = sanitizeProposedQuests(parsed.quests);

    return {
      title: String(parsed.title || '').trim().slice(0, 120) || det.title,
      archetype,
      metricKind,
      durationDays,
      baselineValue,
      recommendedTargetValue,
      rationale: String(parsed.rationale || '').trim().slice(0, 400) || det.rationale,
      scheduleNotes: String(parsed.scheduleNotes || '').trim().slice(0, 400) || det.scheduleNotes,
      quests: parsedQuests.length >= 2 ? parsedQuests : defaultQuests,
      coachTone,
      llmModel: completion.modelUsed || llmInfo.selectedModel,
      usedFallback: false,
    };
  } catch {
    return {
      title: det.title,
      archetype,
      metricKind,
      durationDays,
      baselineValue,
      recommendedTargetValue: det.targetValue,
      rationale: det.rationale,
      scheduleNotes: det.scheduleNotes,
      quests: defaultQuests,
      coachTone,
      llmModel: llmInfo.selectedModel,
      usedFallback: true,
    };
  }
}

/**
 * Runs an on-demand Coach Check-In for an active campaign, persisting the briefing & optional
 * halftime quest proposals in `civitai_campaign_checkins`.
 */
export async function runCampaignCheckin(
  campaignId: number,
  options?: { coachTone?: CivitaiCampaignCoachTone; deps?: CampaignCoachDeps }
): Promise<{ checkin: CivitaiCampaignCheckinRecord; campaign: CivitaiCampaignRecord }> {
  const nowIso = options?.deps?.nowIso ?? new Date().toISOString();
  const campaign = getCampaignById(campaignId, nowIso);
  if (campaign.status !== 'active') {
    throw new CivitaiCampaignError('Coach check-ins can only be run on active campaigns.', 400);
  }

  const tone: CivitaiCampaignCoachTone = options?.coachTone || campaign.coachTone;
  const llmInfo = await (options?.deps?.statusFn ?? resolveDefaultLlmInfo)();

  const triggeredSignals = selectCampaignStrategySignals({
    archetype: campaign.archetype,
    targetModelId: campaign.targetModelId,
    targetLeaderboardId: campaign.targetLeaderboardId,
    targetLeaderboardTitle: campaign.targetLeaderboardTitle,
    nowIso,
    maxCount: 4,
  });

  // Deterministic fallback briefing so check-in works cleanly even if Local LLM is offline
  const openQuests = campaign.quests.filter((q) => !q.completed);
  let headline =
    campaign.paceStatus === 'overdrive'
      ? `Target cleared — Overdrive active (+${campaign.overdrivePct}%)`
      : campaign.paceStatus === 'ahead'
        ? `Ahead of pace at ${campaign.progressPct}% (${campaign.daysRemaining}d left)`
        : campaign.paceStatus === 'behind'
          ? `Behind pace at ${campaign.progressPct}% vs ${campaign.expectedPacePct}% target`
          : `On pace at ${campaign.progressPct}% (Day ${campaign.daysElapsed} of ${campaign.durationDays})`;
  let summary =
    campaign.paceStatus === 'behind'
      ? `Current progress is ${campaign.progressPct}% with ${campaign.daysRemaining} days left. Closing your ${openQuests.length} remaining quest(s) and applying your top Civitai platform lever will help recover momentum.`
      : `You have moved ${campaign.deltaValue >= 0 ? '+' : ''}${campaign.deltaValue} ${campaign.unitLabel} since launch (${campaign.quests.filter((q) => q.completed).length}/${campaign.quests.length} quests cleared).`;
  const unsharedModelBacklogCount = campaign.targetModelId
    ? countUnsharedHighRatedForModel({ civitaiModelId: campaign.targetModelId })
    : 0;

  let actions: CivitaiCampaignCheckinAction[] = buildOfflineTacticalActions(
    campaign,
    triggeredSignals,
    unsharedModelBacklogCount
  );
  let proposedQuests: CivitaiCampaignProposedQuest[] = [];
  let llmModel: string | null = null;

  if (llmInfo.online) {
    const systemPrompt = [
      'You are delivering a mid-campaign Civitai Coach Check-In grounded strictly in live SQLite telemetry and Civitai platform mechanics.',
      toneInstruction(tone),
      getPaceTacticalDirective(campaign.paceStatus),
      'GROUNDING RULES:',
      '- Cite ONLY real numbers, models, quests, and triggered strategy signals from the JSON payload. Never invent metrics.',
      '- Write in plain creator-facing English — NEVER paste raw camelCase JSON keys into headlines, summaries, actions, or quests.',
      '- Make every recommended action specific to Civitai mechanics (e.g., thumbs-up leverage, PG/PG-13 cover reach vs civitai.red follow-ups, curated 5–8 image stacks, Profile Showcase pinning, Price Steps, one-click Remix metadata for on-site Buzz comp, spacing launches 3–5d apart, or v1.1 updates) rather than generic social-media tips.',
      '',
      ...getArchetypeTacticalPlaybook(
        campaign.archetype,
        campaign.metricKind,
        campaign.targetLeaderboardId,
        campaign.targetLeaderboardTitle
      ),
      '',
      ...CIVITAI_DOMAIN_RULES,
      '',
      'Respond with ONLY valid JSON (no markdown fences):',
      '{',
      '  "headline": "Short punchy check-in headline (8-14 words)",',
      '  "summary": "2-3 concise sentences diagnosing pace, quest progress, and Civitai momentum",',
      '  "actions": [',
      '    { "title": "Concrete Civitai next move", "detail": "1-2 practical sentences citing exact numbers/models", "actionTab": "showcase" | "schedule" | "articles" | "stats" | "buzz" | "insights" | "advisor" }',
      '  ],',
      '  "proposedQuests": [',
      '    { "questType": "publish_posts" | "schedule_showcase_posts" | "publish_article" | "post_in_peak_window" | "beat_median_reactions" | "posting_streak_days" | "model_milestone", "title": "...", "description": "...", "targetCount": 2, "actionTab": "schedule" }',
      '  ]',
      '}',
      'Provide 2-3 actions and 0-1 optional halftime bonus/recovery quest.',
    ].join('\n');

    const recentPosts = db
      .prepare(
        `SELECT civitai_post_id, domain, image_count, reaction_count, comment_count, post_created_at
         FROM civitai_account_posts
         WHERE COALESCE(post_created_at, stats_synced_at) >= ?
         ORDER BY COALESCE(post_created_at, stats_synced_at) DESC LIMIT 8`
      )
      .all(campaign.startsAt);

    try {
      const completion = await (options?.deps?.completionFn ?? postChatCompletion)({
        baseUrl: llmInfo.baseUrl,
        model: llmInfo.selectedModel || 'local-model',
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: JSON.stringify({
              campaign: {
                title: campaign.title,
                archetype: campaign.archetype,
                metricKind: campaign.metricKind,
                targetLeaderboardTitle: campaign.targetLeaderboardTitle,
                targetModelName: campaign.targetModelName,
                baselineValue: campaign.baselineValue,
                currentValue: campaign.currentValue,
                targetValue: campaign.targetValue,
                deltaValue: campaign.deltaValue,
                unitLabel: campaign.unitLabel,
                progressPct: campaign.progressPct,
                overdrivePct: campaign.overdrivePct,
                expectedPacePct: campaign.expectedPacePct,
                paceStatus: campaign.paceStatus,
                daysElapsed: campaign.daysElapsed,
                daysRemaining: campaign.daysRemaining,
                projectedFinishValue: campaign.projectedFinishValue,
                scheduleNotes: campaign.scheduleNotes,
              },
              quests: campaign.quests.map((q) => ({
                questType: q.questType,
                title: q.title,
                currentCount: q.currentCount,
                targetCount: q.targetCount,
                completed: q.completed,
              })),
              postsSinceLaunch: recentPosts,
              unsharedModelBacklogCount,
              triggeredStrategySignals: triggeredSignals.map((s) => ({
                title: s.title,
                priority: s.priority,
                evidence: s.evidence,
                play: s.play,
              })),
            }),
          },
        ],
        temperature: tone === 'arcade' ? 0.55 : 0.3,
        maxTokens: 700,
        timeoutMs: LLM_COACH_TIMEOUT_MS,
      });

      const parsed = extractJsonObject(completion.content);
      if (parsed) {
        headline = String(parsed.headline || '').trim().slice(0, 140) || headline;
        summary = String(parsed.summary || '').trim().slice(0, 600) || summary;
        const parsedActions = sanitizeCheckinActions(parsed.actions);
        if (parsedActions.length > 0) actions = parsedActions;
        proposedQuests = sanitizeProposedQuests(parsed.proposedQuests).slice(0, 2);
        llmModel = completion.modelUsed || llmInfo.selectedModel;
      }
    } catch {
      // Keep deterministic fallback check-in
    }
  }

  const info = db
    .prepare(
      `INSERT INTO civitai_campaign_checkins
        (campaign_id, coach_tone, pace_status, progress_pct, headline, summary, actions_json, proposed_quests_json, llm_model)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      campaignId,
      tone,
      campaign.paceStatus,
      campaign.progressPct,
      headline,
      summary,
      JSON.stringify(actions),
      JSON.stringify(proposedQuests),
      llmModel
    );

  const updated = getCampaignById(campaignId, nowIso);
  const checkin = updated.checkins.find((c) => c.id === Number(info.lastInsertRowid)) ?? updated.latestCheckin!;
  return { checkin, campaign: updated };
}

/** Accepts one proposed halftime quest from a check-in and appends it to the active campaign. */
export function acceptCheckinProposedQuest(
  campaignId: number,
  checkinId: number,
  questIndex: number
): CivitaiCampaignRecord {
  const row = db
    .prepare('SELECT proposed_quests_json FROM civitai_campaign_checkins WHERE id = ? AND campaign_id = ?')
    .get(checkinId, campaignId) as { proposed_quests_json: string } | undefined;
  if (!row) {
    throw new CivitaiCampaignError('Coach check-in not found.', 404);
  }

  let proposed: CivitaiCampaignProposedQuest[] = [];
  try {
    proposed = JSON.parse(row.proposed_quests_json || '[]');
  } catch {
    proposed = [];
  }

  const target = proposed[questIndex];
  if (!target) {
    throw new CivitaiCampaignError('Proposed quest not found.', 404);
  }
  if (target.accepted) {
    return getCampaignById(campaignId);
  }

  target.accepted = true;
  db.prepare('UPDATE civitai_campaign_checkins SET proposed_quests_json = ? WHERE id = ?').run(
    JSON.stringify(proposed),
    checkinId
  );

  return addCampaignQuest(campaignId, {
    questType: target.questType,
    title: target.title,
    description: target.description,
    targetCount: target.targetCount,
    actionTab: target.actionTab,
    source: 'llm_coach',
    params: target.params,
  });
}

/** Generates a concise After-Action Debrief for a campaign entering the Hall of Fame. */
export async function generateCampaignAfterActionDebrief(
  campaign: CivitaiCampaignRecord,
  deps?: CampaignCoachDeps
): Promise<CivitaiCampaignDebrief> {
  const nowIso = deps?.nowIso ?? new Date().toISOString();
  const clearedQuests = campaign.quests.filter((q) => q.completed).length;

  const fallback: CivitaiCampaignDebrief = {
    headline:
      campaign.progressPct >= 100
        ? `Mission Cleared: ${campaign.deltaValue >= 0 ? '+' : ''}${campaign.deltaValue} ${campaign.unitLabel}`
        : `Campaign Archived at ${campaign.progressPct}% of Target`,
    takeaways: [
      `Moved from ${campaign.baselineValue} to ${campaign.currentValue} (${campaign.deltaValue >= 0 ? '+' : ''}${campaign.deltaValue} ${campaign.unitLabel}) across ${campaign.daysElapsed} day(s).`,
      `Completed ${clearedQuests} of ${campaign.quests.length} tracked campaign quests.`,
    ],
    nextStepHint: 'Use this run as your baseline when launching your next sprint.',
    coachTone: campaign.coachTone,
    llmModel: null,
    generatedAt: nowIso,
  };

  const llmInfo = await (deps?.statusFn ?? resolveDefaultLlmInfo)();
  if (!llmInfo.online) return fallback;

  const triggeredSignals = selectCampaignStrategySignals({
    archetype: campaign.archetype,
    targetModelId: campaign.targetModelId,
    targetLeaderboardId: campaign.targetLeaderboardId,
    targetLeaderboardTitle: campaign.targetLeaderboardTitle,
    nowIso,
    maxCount: 3,
  });

  try {
    const completion = await (deps?.completionFn ?? postChatCompletion)({
      baseUrl: llmInfo.baseUrl,
      model: llmInfo.selectedModel || 'local-model',
      messages: [
        {
          role: 'system',
          content: [
            'You are writing a concise After-Action Debrief for a completed Civitai creator campaign.',
            toneInstruction(campaign.coachTone),
            'Write in plain creator-facing English (no raw camelCase field names) and ground takeaways & nextStepHint in real Civitai platform mechanics and the provided numbers.',
            '',
            ...getArchetypeTacticalPlaybook(
              campaign.archetype,
              campaign.metricKind,
              campaign.targetLeaderboardId,
              campaign.targetLeaderboardTitle
            ),
            '',
            'Respond with ONLY valid JSON (no markdown fences):',
            '{ "headline": "Short verdict (6-12 words)", "takeaways": ["bullet 1", "bullet 2", "bullet 3"], "nextStepHint": "1 concrete Civitai-specific suggestion for the next campaign" }',
          ].join('\n'),
        },
        {
          role: 'user',
          content: JSON.stringify({
            title: campaign.title,
            archetype: campaign.archetype,
            metricKind: campaign.metricKind,
            targetLeaderboardTitle: campaign.targetLeaderboardTitle,
            targetModelName: campaign.targetModelName,
            baselineValue: campaign.baselineValue,
            finalValue: campaign.currentValue,
            targetValue: campaign.targetValue,
            deltaValue: campaign.deltaValue,
            unitLabel: campaign.unitLabel,
            progressPct: campaign.progressPct,
            overdrivePct: campaign.overdrivePct,
            clearedQuests,
            totalQuests: campaign.quests.length,
            triggeredStrategySignals: triggeredSignals.map((s) => ({
              title: s.title,
              evidence: s.evidence,
              play: s.play,
            })),
          }),
        },
      ],
      temperature: campaign.coachTone === 'arcade' ? 0.5 : 0.3,
      maxTokens: 420,
      timeoutMs: LLM_COACH_TIMEOUT_MS,
    });

    const parsed = extractJsonObject(completion.content);
    if (!parsed) return fallback;
    const takeaways = Array.isArray(parsed.takeaways)
      ? parsed.takeaways.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 4)
      : [];
    return {
      headline: String(parsed.headline || '').trim().slice(0, 120) || fallback.headline,
      takeaways: takeaways.length > 0 ? takeaways : fallback.takeaways,
      nextStepHint: String(parsed.nextStepHint || '').trim().slice(0, 220) || fallback.nextStepHint,
      coachTone: campaign.coachTone,
      llmModel: completion.modelUsed || llmInfo.selectedModel,
      generatedAt: nowIso,
    };
  } catch {
    return fallback;
  }
}
