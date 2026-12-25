import type {
  CivitaiCampaignActionTab,
  CivitaiCampaignArchetype,
  CivitaiCampaignCheckinAction,
  CivitaiCampaignMetricKind,
  CivitaiCampaignPaceStatus,
  CivitaiCampaignRecord,
} from '../../../shared/civitaiCampaignTypes.ts';
import type {
  CivitaiStrategySignal,
  CivitaiStrategySignalLens,
} from '../../../shared/civitaiAnalyticsDigestTypes.ts';
import { buildCivitaiAnalyticsDigest } from './civitaiAnalyticsDigestService.ts';
import { selectStrategySignalsForFocus } from './civitaiAnalyticsStrategySignals.ts';

/**
 * Maps a campaign archetype to the most relevant Insights strategy-signal lens.
 */
export function strategyLensForArchetype(
  archetype: CivitaiCampaignArchetype
): CivitaiStrategySignalLens {
  switch (archetype) {
    case 'model_push':
    case 'leaderboard_climb':
      return 'models';
    case 'buzz_run':
      return 'monetization';
    case 'consistency_engagement':
      return 'posts';
    case 'follower_sprint':
    default:
      return 'overall';
  }
}

/**
 * Returns Civitai platform-specific tactical rules tailored to the campaign archetype
 * and metric, grounded in Civitai's actual ranking, discovery, and Buzz mechanics.
 */
export function getArchetypeTacticalPlaybook(
  archetype: CivitaiCampaignArchetype,
  metricKind: CivitaiCampaignMetricKind
): string[] {
  const header = `CIVITAI PLATFORM TACTICAL PLAYBOOK (${archetype.toUpperCase()} / ${metricKind}):`;

  switch (archetype) {
    case 'leaderboard_climb':
      return [
        header,
        '- Thumbs-up leverage: Civitai Top Model Creators scoring weights thumbs-up (~3x) far higher than raw downloads (~0.1x — roughly 1 thumbs-up ≈ 30 downloads). Prioritize clear trigger words, default weight guidance, and clean showcase prompts that motivate downloaders to return and thumbs-up.',
        '- Cover & discovery eligibility: Mature cover images are excluded from Top Model Creators scoring and civitai.com feeds. Keep primary model covers PG/PG-13 for dual-domain discovery, and route mature follow-ups to standalone civitai.red posts.',
        '- Rolling window cadence: Leaderboard rankings reward sustained multi-week engagement rather than a single burst. Space new model launches 3–5 days apart so each gets an unobstructed first-24h Trending window, and publish curated 5–8 image showcase stacks on peak weekdays.',
        '- Uncrowded Writer & Character paths: If targeting Creator Score or niche boards, a companion prompting/roster guide Article cross-linking top models earns independent score on the far less crowded Writers Leaderboard.',
      ];

    case 'model_push':
      return [
        header,
        '- Canonical listing & version updates: Rather than fragmenting downloads across duplicate listings, publishing a refined v1.1/v2 version onto a proven model page notifies existing followers/collectors and preserves accumulated thumbs-up.',
        '- Single Model Showcase rule: Creators only get ONE Model Showcase post per version upload. Curate 5–8 standout frames (distinct poses, outfits, lighting) with clean one-click Remix metadata rather than dumping 10+ near-duplicate images that split reactions.',
        '- First-24h Trending protection: Avoid launching another model within 48 hours of this push so follower attention is not split during the crucial Newest/Trending window.',
        '- On-site generator conversion: Ensure the model is enabled in Civitai\'s on-site generator and pin recommended trigger words/weights in the description or top comment to convert showcase viewers into generators and thumbs-up voters.',
      ];

    case 'follower_sprint':
      return [
        header,
        '- Dual-domain front door: PG/PG-13 posts and model covers appear on both civitai.com and civitai.red, maximizing top-of-funnel reach; follow up with linked civitai.red posts for high-intent fans.',
        '- Roster cross-pollination: Pin your highest-converting characters/models in Showcase sections and link sibling character LoRAs in descriptions or a roster guide Article so one-time viewers follow your full lineup.',
        '- High-density stacks beat dumps: 5–8 curated images per post concentrate reactions per image and surface higher in Trending than 10+ image dumps.',
        '- Reliable schedule beats random bursts: Pre-schedule posts across your proven highest-reaction weekdays using unshared 4★/5★ gallery images rather than posting sporadically.',
      ];

    case 'buzz_run':
      return [
        header,
        '- Paid on-site generations drive Buzz comp: Civitai Buzz generation compensation ONLY pays out from paid on-site generation jobs (NOT raw downloads). Focus promotion on models enabled for on-site generation with clean one-click Remix metadata so viewers can generate immediately.',
        '- 40,000 Creator Score gate: Below 40K Creator Score, stay in Growth Mode (free public launches, PG/PG-13 covers, active posting) to unlock Creator Program eligibility faster; at 40K+, selectively use 3–5 day Early Access, Buzz banking, and opt-in licensing on high-demand drops.',
        '- Yellow Buzz on civitai.red: Users on civitai.red spend Yellow Buzz that directly feeds creator comp—pair PG/PG-13 model pages for .com reach with linked .red gallery posts that invite on-site remixes.',
        '- Auction discipline: Only test Daily Additional Resource Auctions on proven high gen-per-download, SFW-covered models using spare Buzz reserves—never on unproven launches.',
      ];

    case 'consistency_engagement':
      return [
        header,
        '- Prevent reaction splitting: Keep multi-image posts tightly curated (5–8 distinct poses, outfits, and lighting setups) so reactions concentrate per image and lift Trending placement.',
        '- Visual themes over hashtags: WD-ViT visual tags reflect what is visually depicted in the pixels, not caption hashtags—double down on top-performing visual compositions, framing, and lighting from Insights.',
        '- Peak weekday anchoring: Lock recurring scheduled drops onto your historically strongest weekdays (only trusting weekdays with 3+ posts) and pre-queue upcoming posts in Schedule so streaks do not break.',
        '- Quality floor: Measure reactions per image (not raw post totals across mismatched image counts) and review bottom-performing posts to spot repetitive framing or weak cover images.',
      ];
  }
}

/**
 * Returns a short pace-aware tactical directive for mid-campaign check-ins.
 */
export function getPaceTacticalDirective(paceStatus: CivitaiCampaignPaceStatus): string {
  switch (paceStatus) {
    case 'behind':
      return 'PACE DIRECTIVE (Behind Pace): Diagnose the specific bottleneck from telemetry and triggered signals, recommend 2–3 high-leverage Civitai recovery moves for the remaining days, and propose 1 crisp recovery quest that directly moves the target metric.';
    case 'overdrive':
      return 'PACE DIRECTIVE (Overdrive): Target is already cleared. Recommend how to lock in durable gains (e.g., converting traffic into followers, thumbs-up, or on-site gen comp) and optionally propose 1 stretch quest.';
    case 'ahead':
      return 'PACE DIRECTIVE (Ahead of Pace): Reinforce what is working without burning out or bunching releases too closely (avoid <48h launch cannibalization). Suggest 1 optimization to widen the lead.';
    case 'on_pace':
    default:
      return 'PACE DIRECTIVE (On Pace): Keep cadence steady, protect peak-weekday slots, and highlight the single highest-leverage Civitai tactic from the triggered signals to push ahead of pace.';
  }
}

/**
 * Computes triggered deterministic Civitai strategy signals for a campaign context.
 */
export function selectCampaignStrategySignals(params: {
  archetype: CivitaiCampaignArchetype;
  targetModelId?: string | null;
  nowIso?: string;
  maxCount?: number;
}): CivitaiStrategySignal[] {
  try {
    const digest = buildCivitaiAnalyticsDigest({
      windowDays: 30,
      modelIdFilter: params.targetModelId ?? null,
      nowIso: params.nowIso,
    });
    const lens = strategyLensForArchetype(params.archetype);
    const matched = selectStrategySignalsForFocus(digest.strategySignals, lens, params.maxCount ?? 4);
    if (matched.length > 0) return matched;
    return selectStrategySignalsForFocus(digest.strategySignals, 'overall', params.maxCount ?? 3);
  } catch {
    return [];
  }
}

function actionTabForSignal(signal: CivitaiStrategySignal): CivitaiCampaignActionTab {
  switch (signal.id) {
    case 'creator_score_milestone':
    case 'monetization_readiness':
      return 'buzz';
    case 'articles_roster_multiplier':
      return 'articles';
    case 'peer_onsite_conversion_gap':
    case 'leaderboard_thumbs_leverage':
    case 'quality_outlier':
    case 'version_update_opportunity':
    case 'release_cadence_bunching':
      return 'stats';
    case 'domain_funnel_split':
    case 'reaction_splitting':
      return 'showcase';
    default:
      return 'insights';
  }
}

/**
 * Builds deterministic, Civitai-specific fallback actions when the Local LLM is offline
 * by combining triggered platform strategy signals with open campaign quests.
 */
export function buildOfflineTacticalActions(
  campaign: CivitaiCampaignRecord,
  signals: CivitaiStrategySignal[]
): CivitaiCampaignCheckinAction[] {
  const actions: CivitaiCampaignCheckinAction[] = [];

  for (const sig of signals.slice(0, 2)) {
    actions.push({
      title: sig.title.slice(0, 120),
      detail: sig.play.slice(0, 260),
      actionTab: actionTabForSignal(sig),
    });
  }

  const openQuests = campaign.quests.filter((q) => !q.completed);
  for (const q of openQuests) {
    if (actions.length >= 3) break;
    actions.push({
      title: q.title.slice(0, 120),
      detail: `At ${q.currentCount}/${q.targetCount}. Jump into ${q.actionTab} to advance this quest and maintain campaign pace.`,
      actionTab: q.actionTab,
    });
  }

  return actions;
}
