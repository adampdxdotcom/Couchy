import type {
  CivitaiCampaignActionTab,
  CivitaiCampaignArchetype,
  CivitaiCampaignCheckinAction,
  CivitaiCampaignMetricKind,
  CivitaiCampaignPaceStatus,
  CivitaiCampaignRecord,
} from '../../../../shared/civitaiCampaignTypes.ts';
import type {
  CivitaiStrategySignal,
  CivitaiStrategySignalLens,
} from '../../../../shared/civitaiAnalyticsDigestTypes.ts';
import { buildCivitaiAnalyticsDigest } from '../analytics/civitaiAnalyticsDigestService.ts';
import { selectStrategySignalsForFocus } from '../analytics/civitaiAnalyticsStrategySignals.ts';

type LeaderboardCategory = 'writers' | 'images' | 'models_90d' | 'models_standard';

/** Classifies a Civitai leaderboard ID/title into its actual scoring category. */
export function classifyLeaderboardCategory(
  leaderboardId?: string | null,
  leaderboardTitle?: string | null
): LeaderboardCategory {
  const text = `${leaderboardId ?? ''} ${leaderboardTitle ?? ''}`.toLowerCase();
  if (/writer|guide|story|article|community.?builder/.test(text)) {
    return 'writers';
  }
  if (/image|master.?generator|comedian|daily.?challenge|video|photo/.test(text)) {
    return 'images';
  }
  if (/90.?day|all.?time|overall/.test(text)) {
    return 'models_90d';
  }
  return 'models_standard';
}

/**
 * Maps a campaign archetype (and optional leaderboard category) to the best Insights strategy lens.
 */
export function strategyLensForArchetype(
  archetype: CivitaiCampaignArchetype,
  leaderboardId?: string | null,
  leaderboardTitle?: string | null
): CivitaiStrategySignalLens {
  if (archetype === 'leaderboard_climb') {
    const cat = classifyLeaderboardCategory(leaderboardId, leaderboardTitle);
    if (cat === 'images') return 'posts';
    if (cat === 'writers') return 'overall';
    return 'models';
  }
  switch (archetype) {
    case 'model_push':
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
 * Returns Civitai platform-specific tactical rules tailored to the campaign archetype,
 * metric, and (for Leaderboard Climb) the specific Civitai leaderboard category.
 */
export function getArchetypeTacticalPlaybook(
  archetype: CivitaiCampaignArchetype,
  metricKind: CivitaiCampaignMetricKind,
  leaderboardId?: string | null,
  leaderboardTitle?: string | null
): string[] {
  const header = `CIVITAI PLATFORM TACTICAL PLAYBOOK (${archetype.toUpperCase()} / ${metricKind}):`;

  switch (archetype) {
    case 'leaderboard_climb': {
      const boardCategory = classifyLeaderboardCategory(leaderboardId, leaderboardTitle);
      const boardLabel = leaderboardTitle || leaderboardId || 'Model Creators';

      if (boardCategory === 'writers') {
        return [
          header,
          `- Board focus (${boardLabel}): Writers / Guide Writers / Community Builders boards score article views, bookmarks, reactions, and active reader discussion—NOT model download formulas.`,
          '- High-leverage Article plays: Publish practical workflow/prompting guides or character-roster indexes that cross-link your top LoRAs, and reply quickly to reader comments to sustain discussion depth.',
          '- Profile Showcase pinning: Pin your flagship guide Articles into a Profile Showcase section (up to 32 items) so model visitors discover and bookmark them.',
          '- Cadence: Pair each new Article with a PG/PG-13 companion image post on your strongest weekdays to drive steady reader traffic.',
        ];
      }

      if (boardCategory === 'images') {
        return [
          header,
          `- Board focus (${boardLabel}): Image leaderboards (such as Master Generators, Comedians, and Daily Challenges) score SFW/PG-13 image engagement—keep entries PG/PG-13 for full civitai.com eligibility.`,
          '- Prevent reaction splitting: Curate posts down to 5–8 standout frames (distinct poses, outfits, lighting) instead of 10+ image dumps so reactions concentrate per image.',
          '- Visual themes & Remixability: Double down on top-performing WD-ViT visual themes from Insights and retain clean generation metadata so viewers engage and remix.',
          '- Cadence: Pre-schedule peak-weekday posts (only trusting weekdays with 3+ posts) so daily/weekly momentum does not stall.',
        ];
      }

      const windowNote =
        boardCategory === 'models_90d'
          ? '- 90-day rolling window: Both fresh releases and well-timed v1.1 updates to recent (<90d) winners contribute—focus on sustained thumbs-up velocity and on-site generation adoption across multiple strong listings.'
          : '- 30-day Season window & diminishing returns: Season model leaderboards score models published inside the active 30-day window (with square-root per-model scaling and diminishing returns up to 120 entries). Prefer fresh, spaced releases (3–5 days apart) over minor v1.1 edits on older (>30d) pages when pushing a 30-day rank.';

      return [
        header,
        `- Board scoring (${boardLabel}): Civitai Top Model Creators uses sqrt((downloads/10) + (likes*3) + (generations/100)) — thumbs-up (~3x) outweighs raw downloads (~0.1x, ~30 downloads per thumbs-up). Prioritize clear trigger words, recommended weights, and crisp showcase prompts so downloaders return to thumbs-up.`,
        '- Cover eligibility: Mature cover images are excluded from Top Model Creators scoring and civitai.com discovery. Keep primary model covers PG/PG-13, and route mature follow-ups to standalone civitai.red posts.',
        windowNote,
        '- Profile Showcase spotlight: Pin your active 30-day/90-day push models at the top of your Profile Showcase sections (up to 32 items/section) to concentrate profile traffic.',
      ];
    }

    case 'model_push':
      return [
        header,
        '- Canonical listing & v1.1 updates: Adding a refined v1.1/v2 version onto a proven model page notifies existing followers/collectors and preserves accumulated thumbs-up on one canonical listing (ideal for Model Push, unlike 30-day Season leaderboard sprints where fresh releases reset the recency window).',
        '- Single Model Showcase rule: Creators only get ONE Model Showcase post per version upload. Curate 5–8 standout frames (distinct poses, outfits, lighting) with clean one-click Remix metadata rather than dumping 10+ near-duplicate images that split reactions.',
        '- First-24h Trending protection: Space new LoRA drops 3–5 days apart so follower attention is not split during the first-24h Newest/Trending window.',
        '- On-site generator & Profile Showcase: Verify the model is enabled on Civitai\'s on-site generator, pin trigger/weight presets in the description or top comment, and pin the model in a Profile Showcase section.',
        '- Batch Promote Model drip: When you have unshared 4★–5★ renders for this model, use Couchy\'s Promote Model drip scheduler to stagger attributed 4-image posts across peak weekdays so the model keeps resurfacing in feeds and its gallery over the campaign window.',
      ];

    case 'follower_sprint':
      return [
        header,
        '- Dual-domain front door: PG/PG-13 posts and model covers appear on both civitai.com (Green/Blue Buzz SFW audience) and civitai.red; follow up with linked civitai.red posts for high-intent mature fans.',
        '- Profile Showcase & roster cross-pollination: Pin your top-converting characters, models, and guides into Profile Showcase sections (up to 32 items/section) and cross-link sibling LoRAs in descriptions or a roster Article.',
        '- High-density stacks beat dumps: 5–8 curated images per post concentrate reactions per image and surface higher in Trending than 9+ image dumps.',
        '- Reliable schedule beats random bursts: Pre-schedule posts across proven highest-reaction weekdays (3+ posts sample) using Couchy\'s Promote Model drip scheduler with unshared 4★/5★ gallery images.',
      ];

    case 'buzz_run':
      return [
        header,
        '- Paid on-site generations drive Buzz comp: Civitai Buzz generation compensation ONLY pays out from on-site generation jobs (NOT raw downloads). Focus promotion on models enabled for on-site generation with clean one-click Remix metadata.',
        '- 3-color Buzz mechanics: Blue Buzz is free organic SFW currency, Green Buzz is card/membership SFW currency on civitai.com, and Yellow Buzz powers civitai.red mature generations, tips, and bounties. Pair PG/PG-13 model pages for .com Green/Blue reach with linked .red gallery posts that invite Yellow Buzz remixes and tips.',
        '- Creator Score tiers (10K vs 40K): 10,000 Creator Score unlocks basic monetization (Early Access, Price Steps that auto-step down to free over time/purchases, licensing fees), while 40,000 Creator Score PLUS an active paid Membership (Bronze/Silver/Gold) unlocks Creator Program Buzz banking/payouts.',
        '- Auction discipline: Only test Daily Additional Resource Auctions on proven high gen-per-download, SFW-covered models using spare Buzz reserves—never on unproven launches.',
      ];

    case 'consistency_engagement':
      return [
        header,
        '- Prevent reaction splitting: Keep multi-image posts tightly curated (5–8 distinct poses, outfits, and lighting setups) so reactions concentrate per image and lift Trending placement.',
        '- Visual themes over hashtags: WD-ViT visual tags reflect what is visually depicted in the pixels, not caption hashtags—double down on top-performing visual compositions, framing, and lighting from Insights.',
        '- Peak weekday anchoring: Lock recurring scheduled drops onto historically strongest weekdays (only trusting weekdays with 3+ posts) and pre-queue upcoming posts in Schedule so streaks do not break.',
        '- Profile Showcase rotation: Refresh pinned Profile Showcase sections (up to 32 items/section) with your highest-performing recent posts and models so profile visitors keep discovering your best work.',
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
      return 'PACE DIRECTIVE (Overdrive): Target is already cleared. Recommend how to lock in durable gains (e.g., converting traffic into followers, thumbs-up, Profile Showcase pins, or on-site gen comp) and optionally propose 1 stretch quest.';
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
  targetLeaderboardId?: string | null;
  targetLeaderboardTitle?: string | null;
  nowIso?: string;
  maxCount?: number;
}): CivitaiStrategySignal[] {
  try {
    const digest = buildCivitaiAnalyticsDigest({
      windowDays: 30,
      modelIdFilter: params.targetModelId ?? null,
      nowIso: params.nowIso,
    });
    const lens = strategyLensForArchetype(
      params.archetype,
      params.targetLeaderboardId,
      params.targetLeaderboardTitle
    );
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
    case 'profile_showcase_curation':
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
  signals: CivitaiStrategySignal[],
  unsharedModelBacklogCount = 0
): CivitaiCampaignCheckinAction[] {
  const actions: CivitaiCampaignCheckinAction[] = [];

  if (campaign.targetModelId && unsharedModelBacklogCount >= 4) {
    const sets = Math.floor(unsharedModelBacklogCount / 4);
    actions.push({
      title: `Schedule a ${sets}-post Promote Model drip`,
      detail: `You have ${unsharedModelBacklogCount} unshared 4★–5★ images linked to ${campaign.targetModelName || 'your target model'}. Use Start Drip to queue staggered 4-image posts on Civitai across your remaining campaign window.`,
      actionTab: 'schedule',
    });
  }

  for (const sig of signals.slice(0, 2)) {
    if (actions.length >= 3) break;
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
