import { db } from '../../../db.ts';
import type {
  CivitaiCampaignActionTab,
  CivitaiCampaignArchetype,
  CivitaiCampaignCreateQuestInput,
  CivitaiCampaignMvpSummary,
  CivitaiCampaignQuestParams,
  CivitaiCampaignQuestRecord,
  CivitaiCampaignQuestType,
} from '../../../../shared/civitaiCampaignTypes.ts';

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export interface RawCampaignQuestRow {
  id: number;
  campaign_id: number;
  quest_type: string;
  title: string;
  description: string | null;
  target_count: number;
  params_json: string;
  action_tab: string;
  source: string;
  manual_completed: number;
  frozen_current_count: number | null;
  completed_at: string | null;
  created_at: string;
}

export interface QuestEvalCampaignContext {
  id: number;
  status: string;
  startsAt: string;
  endsAt: string;
  targetModelId: string | null;
  baselineValue: number;
  metricKind: string;
}

export function defaultActionTabForQuestType(
  questType: CivitaiCampaignQuestType
): CivitaiCampaignActionTab {
  switch (questType) {
    case 'schedule_showcase_posts':
      return 'showcase';
    case 'publish_article':
      return 'articles';
    case 'model_milestone':
      return 'stats';
    case 'publish_posts':
    case 'post_in_peak_window':
    case 'beat_median_reactions':
    case 'posting_streak_days':
      return 'schedule';
    case 'custom_checklist':
      return 'advisor';
  }
}

export function verificationLabelForQuestType(questType: CivitaiCampaignQuestType): string {
  switch (questType) {
    case 'publish_posts':
      return 'Auto-verified via synced Civitai posts';
    case 'schedule_showcase_posts':
      return 'Auto-verified via Showcase & Schedule queue';
    case 'publish_article':
      return 'Verified via synced articles or manual check-off';
    case 'post_in_peak_window':
      return 'Auto-verified via peak weekday posting timestamps';
    case 'beat_median_reactions':
      return 'Auto-verified via post reaction counts';
    case 'posting_streak_days':
      return 'Auto-verified via consecutive posting days';
    case 'model_milestone':
      return 'Auto-verified via model metric snapshots';
    case 'custom_checklist':
      return 'Creator checklist item';
  }
}

function safeParseParams(raw: string): CivitaiCampaignQuestParams {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? (parsed as CivitaiCampaignQuestParams) : {};
  } catch {
    return {};
  }
}

function computeLongestConsecutiveDayStreak(days: string[]): number {
  if (days.length === 0) return 0;
  const uniqueSorted = Array.from(new Set(days)).sort();
  let best = 1;
  let current = 1;
  for (let i = 1; i < uniqueSorted.length; i++) {
    const prevMs = Date.parse(`${uniqueSorted[i - 1]}T00:00:00Z`);
    const curMs = Date.parse(`${uniqueSorted[i]}T00:00:00Z`);
    if (curMs - prevMs === 86_400_000) {
      current++;
      if (current > best) best = current;
    } else {
      current = 1;
    }
  }
  return best;
}

/** Evaluates a single quest's live count against local SQLite telemetry during the campaign window. */
export function evaluateQuestCurrentCount(
  questType: CivitaiCampaignQuestType,
  params: CivitaiCampaignQuestParams,
  ctx: QuestEvalCampaignContext,
  manualCompleted: boolean
): number {
  if (questType === 'custom_checklist') {
    return manualCompleted ? 1 : 0;
  }

  switch (questType) {
    case 'publish_posts': {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM civitai_account_posts
           WHERE COALESCE(post_created_at, stats_synced_at) >= ?
             AND COALESCE(post_created_at, stats_synced_at) <= ?`
        )
        .get(ctx.startsAt, ctx.endsAt) as { cnt: number } | undefined;
      return Number(row?.cnt ?? 0);
    }

    case 'schedule_showcase_posts': {
      const showcaseRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM civitai_showcase_schedules
           WHERE created_at >= ? AND status IN ('pending', 'completed')`
        )
        .get(ctx.startsAt) as { cnt: number } | undefined;
      const schedRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM civitai_schedule_history
           WHERE created_at >= ? AND status IN ('scheduled', 'published')`
        )
        .get(ctx.startsAt) as { cnt: number } | undefined;
      return Number(showcaseRow?.cnt ?? 0) + Number(schedRow?.cnt ?? 0);
    }

    case 'publish_article': {
      const row = db
        .prepare(
          `SELECT COUNT(DISTINCT entity_id) AS cnt FROM civitai_engagement_snapshots
           WHERE entity_type = 'article' AND captured_at >= ? AND captured_at <= ?`
        )
        .get(ctx.startsAt, ctx.endsAt) as { cnt: number } | undefined;
      const syncedCount = Number(row?.cnt ?? 0);
      return manualCompleted ? Math.max(1, syncedCount) : syncedCount;
    }

    case 'post_in_peak_window': {
      const targetDays =
        Array.isArray(params.peakWeekdays) && params.peakWeekdays.length > 0
          ? new Set(params.peakWeekdays.map((d) => d.slice(0, 3).toLowerCase()))
          : new Set(['thu', 'fri', 'sat']);
      const rows = db
        .prepare(
          `SELECT COALESCE(post_created_at, stats_synced_at) AS ts
           FROM civitai_account_posts
           WHERE COALESCE(post_created_at, stats_synced_at) >= ?
             AND COALESCE(post_created_at, stats_synced_at) <= ?`
        )
        .all(ctx.startsAt, ctx.endsAt) as Array<{ ts: string }>;
      let hits = 0;
      for (const r of rows) {
        const dt = new Date(r.ts);
        if (!Number.isNaN(dt.getTime())) {
          const dayShort = WEEKDAY_NAMES[dt.getUTCDay()].toLowerCase();
          if (targetDays.has(dayShort)) hits++;
        }
      }
      return hits;
    }

    case 'beat_median_reactions': {
      const threshold = Math.max(1, Number(params.minReactions ?? 10));
      const row = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM civitai_account_posts
           WHERE COALESCE(post_created_at, stats_synced_at) >= ?
             AND COALESCE(post_created_at, stats_synced_at) <= ?
             AND reaction_count >= ?`
        )
        .get(ctx.startsAt, ctx.endsAt, threshold) as { cnt: number } | undefined;
      return Number(row?.cnt ?? 0);
    }

    case 'posting_streak_days': {
      const rows = db
        .prepare(
          `SELECT substr(COALESCE(post_created_at, stats_synced_at), 1, 10) AS day
           FROM civitai_account_posts
           WHERE COALESCE(post_created_at, stats_synced_at) >= ?
             AND COALESCE(post_created_at, stats_synced_at) <= ?`
        )
        .all(ctx.startsAt, ctx.endsAt) as Array<{ day: string }>;
      return computeLongestConsecutiveDayStreak(rows.map((r) => r.day));
    }

    case 'model_milestone': {
      const modelId = params.modelId || ctx.targetModelId;
      if (!modelId) return 0;
      const col = params.metric === 'thumbs_up' ? 'thumbs_up_count' : 'download_count';
      const snaps = db
        .prepare(
          `SELECT ${col} AS val FROM civitai_model_metric_snapshots
           WHERE civitai_model_id = ? AND captured_at >= ? AND captured_at <= ?
           ORDER BY captured_at ASC`
        )
        .all(String(modelId), ctx.startsAt, ctx.endsAt) as Array<{ val: number }>;
      if (snaps.length < 2) return 0;
      return Math.max(0, Number(snaps[snaps.length - 1].val) - Number(snaps[0].val));
    }
  }
}

/** Hydrates a raw quest row into a complete record, freezing progress once archived. */
export function hydrateQuestRow(
  row: RawCampaignQuestRow,
  ctx: QuestEvalCampaignContext
): CivitaiCampaignQuestRecord {
  const questType = row.quest_type as CivitaiCampaignQuestType;
  const params = safeParseParams(row.params_json);
  const targetCount = Math.max(1, Number(row.target_count || 1));
  const isArchived = ctx.status !== 'active';

  const currentCount =
    isArchived && row.frozen_current_count !== null
      ? Number(row.frozen_current_count)
      : evaluateQuestCurrentCount(questType, params, ctx, Boolean(row.manual_completed));

  const completed = currentCount >= targetCount || Boolean(row.manual_completed);
  const autoVerified = questType !== 'custom_checklist';

  // Persist first completion timestamp on active campaigns
  let completedAt = row.completed_at;
  if (!isArchived && completed && !completedAt) {
    completedAt = new Date().toISOString();
    db.prepare('UPDATE civitai_campaign_quests SET completed_at = ? WHERE id = ?').run(
      completedAt,
      row.id
    );
  }

  return {
    id: Number(row.id),
    campaignId: Number(row.campaign_id),
    questType,
    title: row.title,
    description: row.description,
    targetCount,
    currentCount: Math.min(targetCount, Math.max(0, currentCount)),
    completed,
    autoVerified,
    verificationLabel: verificationLabelForQuestType(questType),
    params,
    actionTab: (row.action_tab || defaultActionTabForQuestType(questType)) as CivitaiCampaignActionTab,
    source: (row.source as 'template' | 'llm_coach' | 'user') || 'template',
    completedAt,
    createdAt: row.created_at,
  };
}

/** Provides smart default quests per campaign archetype so manual launches work immediately without LLM. */
export function buildDefaultQuestsForArchetype(opts: {
  archetype: CivitaiCampaignArchetype;
  durationDays: number;
  medianReactions: number;
  bestWeekdays: string[];
  targetModelId?: string | null;
  targetModelName?: string | null;
}): CivitaiCampaignCreateQuestInput[] {
  const postTarget = Math.max(3, Math.min(14, Math.round(opts.durationDays * 0.5)));
  const reactionBar = Math.max(5, Math.round(opts.medianReactions * 1.15));
  const peakDays = opts.bestWeekdays.length > 0 ? opts.bestWeekdays : ['Thu', 'Fri', 'Sat'];
  const peakLabel = peakDays.join(' / ');

  switch (opts.archetype) {
    case 'leaderboard_climb':
      return [
        {
          questType: 'publish_posts',
          title: `Publish ${postTarget} fresh showcase or gallery posts`,
          description: 'Steady publishing keeps leaderboard scoring velocity active throughout the run.',
          targetCount: postTarget,
          actionTab: 'schedule',
          source: 'template',
        },
        {
          questType: 'post_in_peak_window',
          title: `Land 2 posts on your peak weekdays (${peakLabel})`,
          description: 'Align your highest-rated images with your strongest historical engagement days.',
          targetCount: 2,
          actionTab: 'schedule',
          source: 'template',
          params: { peakWeekdays: peakDays },
        },
        {
          questType: 'beat_median_reactions',
          title: `Hit ${reactionBar}+ reactions on 2 campaign posts`,
          description: 'Outperform your 30-day median reaction rate to accelerate rank score gain.',
          targetCount: 2,
          actionTab: 'insights',
          source: 'template',
          params: { minReactions: reactionBar },
        },
      ];

    case 'model_push':
      return [
        {
          questType: 'schedule_showcase_posts',
          title: 'Queue 2 Showcase or Schedule promotions',
          description: `Keep ${opts.targetModelName || 'your target model'} visible on your profile and feed.`,
          targetCount: 2,
          actionTab: 'showcase',
          source: 'template',
        },
        {
          questType: 'publish_posts',
          title: `Publish ${Math.max(3, Math.round(postTarget * 0.8))} posts featuring the model`,
          description: 'Fresh image posts linked to your LoRA drive recurring download lift.',
          targetCount: Math.max(3, Math.round(postTarget * 0.8)),
          actionTab: 'schedule',
          source: 'template',
          params: { modelId: opts.targetModelId ?? null, modelName: opts.targetModelName ?? null },
        },
        {
          questType: 'publish_article',
          title: 'Publish 1 companion guide or showcase article',
          description: 'Walk through prompt recipes, settings, and best use-cases to convert viewers.',
          targetCount: 1,
          actionTab: 'articles',
          source: 'template',
        },
      ];

    case 'follower_sprint':
      return [
        {
          questType: 'publish_posts',
          title: `Publish ${postTarget} high-curated posts`,
          description: 'Consistent quality posts convert casual viewers into repeat followers.',
          targetCount: postTarget,
          actionTab: 'schedule',
          source: 'template',
        },
        {
          questType: 'posting_streak_days',
          title: `Hold a ${Math.min(5, Math.max(3, Math.floor(opts.durationDays / 3)))}-day posting streak`,
          description: 'Back-to-back daily visibility builds creator recognition across feeds.',
          targetCount: Math.min(5, Math.max(3, Math.floor(opts.durationDays / 3))),
          actionTab: 'schedule',
          source: 'template',
        },
        {
          questType: 'beat_median_reactions',
          title: `Score ${reactionBar}+ reactions on 2 standout posts`,
          description: 'High-performing posts generate the largest follower conversion spikes.',
          targetCount: 2,
          actionTab: 'insights',
          source: 'template',
          params: { minReactions: reactionBar },
        },
      ];

    case 'buzz_run':
      return [
        {
          questType: 'schedule_showcase_posts',
          title: 'Pin or schedule 2 high-generating models in Showcase',
          description: 'Highlight on-site generator-friendly LoRAs to maximize daily Buzz compensation.',
          targetCount: 2,
          actionTab: 'showcase',
          source: 'template',
        },
        {
          questType: 'publish_posts',
          title: `Publish ${Math.max(3, Math.round(postTarget * 0.7))} generator-ready posts`,
          description: 'Posts with complete workflow metadata invite on-site remixes and tips.',
          targetCount: Math.max(3, Math.round(postTarget * 0.7)),
          actionTab: 'schedule',
          source: 'template',
        },
        {
          questType: 'post_in_peak_window',
          title: `Post twice during peak days (${peakLabel})`,
          description: 'Capture maximum tip & generation traffic during top engagement windows.',
          targetCount: 2,
          actionTab: 'buzz',
          source: 'template',
          params: { peakWeekdays: peakDays },
        },
      ];

    case 'consistency_engagement':
      return [
        {
          questType: 'posting_streak_days',
          title: `Build a ${Math.min(7, Math.max(3, Math.floor(opts.durationDays / 2)))}-day posting streak`,
          description: 'Ship at least one curated post on consecutive days.',
          targetCount: Math.min(7, Math.max(3, Math.floor(opts.durationDays / 2))),
          actionTab: 'schedule',
          source: 'template',
        },
        {
          questType: 'schedule_showcase_posts',
          title: 'Pre-schedule 3 upcoming drops',
          description: 'Queue posts ahead of time so your cadence stays effortless.',
          targetCount: 3,
          actionTab: 'schedule',
          source: 'template',
        },
        {
          questType: 'beat_median_reactions',
          title: `Beat ${reactionBar} reactions on 2 posts`,
          description: 'Keep quality rising alongside publishing consistency.',
          targetCount: 2,
          actionTab: 'insights',
          source: 'template',
          params: { minReactions: reactionBar },
        },
      ];
  }
}

/** Computes MVP highlights (top post & reaction totals) inside a campaign's active window. */
export function computeCampaignMvpSummary(params: {
  startsAt: string;
  endsAt: string;
  targetModelName?: string | null;
  deltaValue: number;
  unitLabel: string;
}): CivitaiCampaignMvpSummary {
  const rows = db
    .prepare(
      `SELECT civitai_post_id, published_url, reaction_count
       FROM civitai_account_posts
       WHERE COALESCE(post_created_at, stats_synced_at) >= ?
         AND COALESCE(post_created_at, stats_synced_at) <= ?
       ORDER BY reaction_count DESC`
    )
    .all(params.startsAt, params.endsAt) as Array<{
    civitai_post_id: number;
    published_url: string;
    reaction_count: number;
  }>;

  const top = rows[0] ?? null;
  const totalReactions = rows.reduce((sum, r) => sum + Number(r.reaction_count || 0), 0);

  return {
    topPostId: top ? Number(top.civitai_post_id) : null,
    topPostUrl: top?.published_url ?? null,
    topPostReactions: top ? Number(top.reaction_count || 0) : 0,
    postsPublishedInWindow: rows.length,
    totalReactionsInWindow: totalReactions,
    modelDeltaLabel: params.targetModelName
      ? `${params.targetModelName}: ${params.deltaValue >= 0 ? '+' : ''}${params.deltaValue} ${params.unitLabel}`
      : null,
  };
}
