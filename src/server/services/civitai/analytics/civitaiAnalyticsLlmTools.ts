import { db } from '../../../db.ts';
import type { LlmToolDefinition } from '../../llm/llmClientService.ts';
import { buildModelMetadataLookup } from './civitaiAnalyticsDigestModels.ts';
import {
  getPostDetailsForLlm,
  loadInsightsPostCatalog,
  searchPostsForLlm,
  type InsightsToolContext,
} from './civitaiAnalyticsLlmPostTools.ts';
import {
  formatLocalDateYmd,
  parseUtcTimestampMs,
  resolveSafeTimeZone,
} from './civitaiAnalyticsTimeContext.ts';
import { buildAdvisorChartFromSqlite } from './civitaiAdvisorChartBuilder.ts';
import { getActiveCampaignsAdvisorSnapshot } from '../campaigns/civitaiCampaignService.ts';
import { round1 } from '../core/civitaiParseUtils.ts';

const DAY_MS = 86_400_000;

/**
 * Curated read-only SQLite tools exposed to the Civitai Insights Local LLM during follow-up chat.
 */
export const INSIGHTS_LLM_TOOL_DEFINITIONS: LlmToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'get_active_campaign_status',
      description:
        'Fetch live status, pace vs target, remaining days, and open auto-verified quests for the creator\'s active Civitai Campaigns (Primary Campaign and Side Quest).',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_posts',
      description:
        'Search all locally tracked published Civitai photo posts (including posts published today not yet in top/bottom digest lists) by character name, keyword/tag, local date range (YYYY-MM-DD), domain, minimum image count, or max reactions.',
      parameters: {
        type: 'object',
        properties: {
          character: {
            type: 'string',
            description: 'Optional character name or alias to match (e.g. "Mira", "Clara", "Julie").',
          },
          query: {
            type: 'string',
            description: 'Optional keyword to match against post title, character, model name, or visual tags.',
          },
          dateFrom: {
            type: 'string',
            description: 'Optional inclusive start date in local YYYY-MM-DD format.',
          },
          dateTo: {
            type: 'string',
            description: 'Optional inclusive end date in local YYYY-MM-DD format.',
          },
          domain: {
            type: 'string',
            enum: ['civitai.com', 'civitai.red'],
            description: 'Optional domain filter.',
          },
          minImages: {
            type: 'integer',
            description: 'Optional minimum image count (e.g. 2 for multi-image sets).',
          },
          maxReactions: {
            type: 'integer',
            description: 'Optional maximum reaction count (e.g. 0 to find zero-reaction posts).',
          },
          sortBy: {
            type: 'string',
            enum: ['newest', 'reactions', 'reactions_per_image'],
            description: 'Sort order (default "newest").',
          },
          limit: {
            type: 'integer',
            description: 'Maximum rows to return (1-15, default 8).',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_post_details',
      description:
        'Fetch full details for a single Civitai post ID: exact reaction breakdown, visual tags, linked characters/models, prompt snippets, comments, and historical metric snapshots.',
      parameters: {
        type: 'object',
        properties: {
          postId: {
            type: 'integer',
            description: 'Numeric Civitai post ID.',
          },
        },
        required: ['postId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_model_history',
      description:
        'Look up a specific Civitai LoRA/model by name, character name, or numeric model ID to inspect download/thumbs-up/generation deltas, version breakdown, Buzz compensation, and recent snapshot history.',
      parameters: {
        type: 'object',
        properties: {
          modelQuery: {
            type: 'string',
            description: 'Model name, linked character name, or numeric Civitai model ID.',
          },
          days: {
            type: 'integer',
            description: 'Lookback window in days (default 30, max 365).',
          },
        },
        required: ['modelQuery'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_portfolio_period',
      description:
        'Summarize creator portfolio activity for a custom local date range (YYYY-MM-DD to YYYY-MM-DD): posts published, average reactions, follower/download/generation deltas, and Buzz earned/gained/spent.',
      parameters: {
        type: 'object',
        properties: {
          dateFrom: {
            type: 'string',
            description: 'Inclusive start date in local YYYY-MM-DD format.',
          },
          dateTo: {
            type: 'string',
            description: 'Optional inclusive end date in local YYYY-MM-DD format (defaults to today).',
          },
        },
        required: ['dateFrom'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'render_chart',
      description:
        'Render an inline SVG chart backed by real local SQLite data inside your chat reply. Use only when a visual trend or comparison genuinely clarifies the answer or when the user asks for a chart (max 1 per reply).',
      parameters: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['creator_score', 'growth', 'model_trend', 'bar_compare'],
            description:
              'creator_score (Creator Score over time), growth (creator followers/downloads/reactions/generations over time), model_trend (single model history), or bar_compare (ranked bar comparison).',
          },
          days: {
            type: 'integer',
            description: 'Lookback window in days (7, 30, 90, or 365; default 30).',
          },
          modelQuery: {
            type: 'string',
            description: 'For model_trend: model name, character name, or numeric model ID.',
          },
          metric: {
            type: 'string',
            enum: ['downloads', 'reactions', 'thumbsUp', 'followers', 'creatorScore', 'generations'],
            description: 'Metric to plot for growth or model_trend charts.',
          },
          compareBy: {
            type: 'string',
            enum: [
              'models_downloads',
              'models_buzz',
              'models_reactions',
              'tags_reactions',
              'posts_reactions',
              'domains',
            ],
            description: 'Comparison axis for bar_compare charts.',
          },
          title: {
            type: 'string',
            description: 'Optional short human-friendly chart title.',
          },
        },
        required: ['kind'],
      },
    },
  },
];

function getModelHistoryForLlm(
  args: Record<string, unknown>,
  ctx: InsightsToolContext
): Record<string, unknown> {
  const modelQuery = typeof args.modelQuery === 'string' ? args.modelQuery.trim() : '';
  if (!modelQuery) {
    return { error: 'modelQuery is required.' };
  }

  const days = Math.min(365, Math.max(1, Number(args.days) || 30));
  const timeZone = resolveSafeTimeZone(ctx.timeZone);
  const nowMs = parseUtcTimestampMs(ctx.nowIso) || Date.now();
  const cutoffIso = new Date(nowMs - days * DAY_MS).toISOString();
  const cutoffDateYmd = formatLocalDateYmd(nowMs - days * DAY_MS, timeZone) || cutoffIso.slice(0, 10);

  const { byModelId } = buildModelMetadataLookup();
  const q = modelQuery.toLowerCase();
  const matches = Array.from(byModelId.entries()).filter(([id, meta]) => {
    if (id === modelQuery) return true;
    if (meta.name.toLowerCase().includes(q)) return true;
    if (meta.characterName && meta.characterName.toLowerCase().includes(q)) return true;
    return false;
  });

  if (matches.length === 0) {
    return { error: `No Civitai model matched "${modelQuery}".` };
  }

  const [civitaiModelId, meta] = matches[0];
  const snaps = db
    .prepare(
      `SELECT captured_at, download_count, thumbs_up_count, collected_count,
              generation_count, tipped_amount_count, photo_reaction_count
       FROM civitai_model_metric_snapshots
       WHERE civitai_model_id = ? AND captured_at >= ?
       ORDER BY captured_at ASC, id ASC`
    )
    .all(civitaiModelId, cutoffIso) as Array<Record<string, any>>;

  const latest =
    snaps[snaps.length - 1] ??
    (db
      .prepare(
        `SELECT captured_at, download_count, thumbs_up_count, collected_count,
                generation_count, tipped_amount_count, photo_reaction_count
         FROM civitai_model_metric_snapshots
         WHERE civitai_model_id = ?
         ORDER BY captured_at DESC, id DESC
         LIMIT 1`
      )
      .get(civitaiModelId) as Record<string, any> | undefined);
  const baseline = snaps[0] ?? latest;

  // Latest per-version metrics
  const versionRows = db
    .prepare(
      `SELECT v.civitai_version_id, v.version_name, v.base_model, v.download_count, v.thumbs_up_count
       FROM civitai_model_version_metric_snapshots v
       JOIN (
         SELECT civitai_version_id, MAX(id) AS max_id
         FROM civitai_model_version_metric_snapshots
         WHERE civitai_model_id = ?
         GROUP BY civitai_version_id
       ) latest_v ON latest_v.max_id = v.id
       ORDER BY v.download_count DESC`
    )
    .all(civitaiModelId) as Array<Record<string, any>>;

  const versionIds = Array.from(
    new Set([
      ...Array.from(meta.versionIds),
      ...versionRows.map((v) => String(v.civitai_version_id)),
    ])
  );

  let buzzCompEarnedBuzz = 0;
  if (versionIds.length > 0) {
    const placeholders = versionIds.map(() => '?').join(', ');
    const compRow = db
      .prepare(
        `SELECT COALESCE(SUM(total_buzz), 0) AS total
         FROM civitai_buzz_compensation_daily
         WHERE civitai_version_id IN (${placeholders}) AND comp_date >= ? AND account_type != 'cash_cents'`
      )
      .get(...versionIds, cutoffDateYmd) as { total: number } | undefined;
    buzzCompEarnedBuzz = Number(compRow?.total || 0);
  }

  // Keep up to 12 evenly sampled snapshot points so payloads stay compact
  const step = Math.max(1, Math.ceil(snaps.length / 12));
  const sampledHistory = snaps
    .filter((_, idx) => idx % step === 0 || idx === snaps.length - 1)
    .map((s) => ({
      localDate: formatLocalDateYmd(s.captured_at, timeZone),
      downloads: Number(s.download_count || 0),
      thumbsUp: Number(s.thumbs_up_count || 0),
      onSiteGenerations: Number(s.generation_count || 0),
    }));

  return {
    civitaiModelId,
    name: meta.name,
    characterName: meta.characterName,
    baseModel: meta.baseModel,
    windowDays: days,
    otherMatchedModels: matches.slice(1, 5).map(([id, m]) => ({ id, name: m.name })),
    totals: latest
      ? {
          downloads: Number(latest.download_count || 0),
          thumbsUp: Number(latest.thumbs_up_count || 0),
          collected: Number(latest.collected_count || 0),
          onSiteGenerations: Number(latest.generation_count || 0),
          tippedBuzz: Number(latest.tipped_amount_count || 0),
          photoReactions: Number(latest.photo_reaction_count || 0),
        }
      : null,
    windowDeltas:
      latest && baseline
        ? {
            downloadsDelta: Math.max(0, Number(latest.download_count || 0) - Number(baseline.download_count || 0)),
            thumbsUpDelta: Math.max(0, Number(latest.thumbs_up_count || 0) - Number(baseline.thumbs_up_count || 0)),
            onSiteGenerationsDelta: Math.max(
              0,
              Number(latest.generation_count || 0) - Number(baseline.generation_count || 0)
            ),
            buzzCompEarnedBuzz,
          }
        : null,
    versions: versionRows.slice(0, 6).map((v) => ({
      versionId: String(v.civitai_version_id),
      versionName: v.version_name,
      baseModel: v.base_model,
      downloads: Number(v.download_count || 0),
      thumbsUp: Number(v.thumbs_up_count || 0),
    })),
    snapshotHistory: sampledHistory,
  };
}

function getPortfolioPeriodForLlm(
  args: Record<string, unknown>,
  ctx: InsightsToolContext
): Record<string, unknown> {
  const timeZone = resolveSafeTimeZone(ctx.timeZone);
  const todayYmd = formatLocalDateYmd(ctx.nowIso, timeZone) || new Date().toISOString().slice(0, 10);
  const dateFrom = typeof args.dateFrom === 'string' ? args.dateFrom.trim().slice(0, 10) : '';
  const dateTo =
    typeof args.dateTo === 'string' && args.dateTo.trim()
      ? args.dateTo.trim().slice(0, 10)
      : todayYmd;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
    return { error: 'dateFrom and dateTo must be valid YYYY-MM-DD dates.' };
  }

  const postsInPeriod = loadInsightsPostCatalog(timeZone).filter(
    (p) => p.localDate && p.localDate >= dateFrom && p.localDate <= dateTo
  );
  const postCount = postsInPeriod.length;
  const totalReactions = postsInPeriod.reduce((s, p) => s + p.reactionCount, 0);
  const avgReactions = postCount > 0 ? round1(totalReactions / postCount) : 0;
  const avgReactionsPerImage =
    postCount > 0
      ? round1(postsInPeriod.reduce((s, p) => s + p.reactionsPerImage, 0) / postCount)
      : 0;

  // Creator snapshot delta over the period (match local date via JS filter over snapshots)
  const creatorSnaps = (
    db
      .prepare(
        `SELECT captured_at, follower_count, download_count, generation_count, thumbs_up_count
         FROM civitai_creator_metric_snapshots
         ORDER BY captured_at ASC, id ASC`
      )
      .all() as Array<Record<string, any>>
  ).filter((s) => {
    const ymd = formatLocalDateYmd(s.captured_at, timeZone);
    return Boolean(ymd && ymd >= dateFrom && ymd <= dateTo);
  });

  const firstCreator = creatorSnaps[0] ?? null;
  const lastCreator = creatorSnaps[creatorSnaps.length - 1] ?? null;

  const buzzCompRow = db
    .prepare(
      `SELECT COALESCE(SUM(total_buzz), 0) AS total
       FROM civitai_buzz_compensation_daily
       WHERE comp_date >= ? AND comp_date <= ? AND account_type != 'cash_cents'`
    )
    .get(dateFrom, dateTo) as { total: number } | undefined;

  const buzzBuckets = db
    .prepare(
      `SELECT COALESCE(SUM(gained_buzz), 0) AS gained, COALESCE(SUM(spent_buzz), 0) AS spent
       FROM civitai_buzz_report_buckets
       WHERE window_type = 'day' AND bucket_date >= ? AND bucket_date <= ?`
    )
    .get(dateFrom, dateTo) as { gained: number; spent: number } | undefined;

  return {
    timeZone,
    dateFrom,
    dateTo,
    postsSummary: {
      postCount,
      showcaseCount: postsInPeriod.filter((p) => p.isModelShowcase).length,
      standaloneCount: postsInPeriod.filter((p) => !p.isModelShowcase).length,
      totalReactions,
      avgReactions,
      avgReactionsPerImage,
      recentPosts: postsInPeriod.slice(0, 6).map((p) => ({
        postId: p.postId,
        title: p.title,
        localDate: p.localDate,
        imageCount: p.imageCount,
        characterNames: p.characterNames,
        reactionCount: p.reactionCount,
      })),
    },
    creatorDeltas:
      firstCreator && lastCreator
        ? {
            snapshotCount: creatorSnaps.length,
            followersDelta: Number(lastCreator.follower_count || 0) - Number(firstCreator.follower_count || 0),
            downloadsDelta: Number(lastCreator.download_count || 0) - Number(firstCreator.download_count || 0),
            onSiteGenerationsDelta:
              Number(lastCreator.generation_count || 0) - Number(firstCreator.generation_count || 0),
            thumbsUpDelta: Number(lastCreator.thumbs_up_count || 0) - Number(firstCreator.thumbs_up_count || 0),
          }
        : null,
    buzz: {
      buzzCompEarnedBuzz: Number(buzzCompRow?.total || 0),
      buzzGainedBuzz: Number(buzzBuckets?.gained || 0),
      buzzSpentBuzz: Number(buzzBuckets?.spent || 0),
    },
  };
}

/**
 * Executes one of the read-only Insights DB lookup tools safely, returning a JSON-serializable object.
 */
export function executeInsightsLlmTool(
  name: string,
  rawArgsJson: string,
  ctx: InsightsToolContext
): Record<string, unknown> {
  let args: Record<string, unknown> = {};
  if (rawArgsJson && rawArgsJson.trim()) {
    try {
      const parsed = JSON.parse(rawArgsJson);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>;
      }
    } catch {
      return { error: `Invalid JSON arguments for tool "${name}".` };
    }
  }

  try {
    switch (name) {
      case 'get_active_campaign_status':
        return getActiveCampaignsAdvisorSnapshot(ctx.nowIso);
      case 'search_posts':
        return searchPostsForLlm(args, ctx);
      case 'get_post_details':
        return getPostDetailsForLlm(args, ctx);
      case 'get_model_history':
        return getModelHistoryForLlm(args, ctx);
      case 'get_portfolio_period':
        return getPortfolioPeriodForLlm(args, ctx);
      case 'render_chart': {
        const built = buildAdvisorChartFromSqlite(args as any, { nowIso: ctx.nowIso });
        if (!built.chart) {
          return { ok: false, error: built.error || 'Could not build chart from local data.' };
        }
        return {
          ok: true,
          chartId: built.chart.id,
          title: built.chart.title,
          subtitle: built.chart.subtitle ?? null,
          _chart: built.chart,
        };
      }
      default:
        return { error: `Unknown tool "${name}".` };
    }
  } catch (err: unknown) {
    return {
      error: `Tool "${name}" failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
    };
  }
}
