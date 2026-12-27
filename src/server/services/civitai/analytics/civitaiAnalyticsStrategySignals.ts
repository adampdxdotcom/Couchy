import type {
  CivitaiAnalyticsDigestResponse,
  CivitaiDigestModelRow,
  CivitaiStrategySignal,
  CivitaiStrategySignalLens,
} from '../../../../shared/civitaiAnalyticsDigestTypes.ts';

const CREATOR_MONETIZATION_TOOLS_GATE = 10_000;
const CREATOR_PROGRAM_SCORE_GATE = 40_000;
const DAY_MS = 86_400_000;

export interface StackBucketSummary {
  postCount: number;
  avgReactionsPerImage: number;
}

export interface StrategySignalInputs {
  portfolio: CivitaiAnalyticsDigestResponse['portfolio'];
  models: CivitaiDigestModelRow[];
  formatBreakdown: CivitaiAnalyticsDigestResponse['formatBreakdown'];
  modelPublishedMsById: Map<string, number>;
  curatedMultiStack: StackBucketSummary;
  largeMultiStack: StackBucketSummary;
  nowMs: number;
  creatorJourney?: CivitaiAnalyticsDigestResponse['creatorJourney'];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function pct(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

const PRIORITY_RANK: Record<CivitaiStrategySignal['priority'], number> = {
  high: 0,
  medium: 1,
  low: 2,
};

/**
 * Evaluates deterministic, research-backed Civitai creator growth rules against local telemetry.
 * Only rules whose exact numerical thresholds trigger are returned, keeping LLM briefs grounded
 * in concrete platform levers rather than generic advice.
 */
export function computeCivitaiStrategySignals(
  input: StrategySignalInputs
): CivitaiStrategySignal[] {
  const {
    portfolio,
    models,
    formatBreakdown,
    modelPublishedMsById,
    curatedMultiStack,
    largeMultiStack,
    nowMs,
    creatorJourney,
  } = input;
  const signals: CivitaiStrategySignal[] = [];

  const thumbsRates = models
    .map((m) => m.thumbsUpRate)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const medianThumbsRate = median(thumbsRates);

  const scoreBreakdown = creatorJourney?.breakdown ?? null;
  const breakdownSummary = scoreBreakdown
    ? ` Breakdown: Models ${scoreBreakdown.models.toLocaleString()}, Images ${scoreBreakdown.images.toLocaleString()}, Articles ${scoreBreakdown.articles.toLocaleString()}, Users ${scoreBreakdown.users.toLocaleString()}.`
    : '';

  // 1. Creator Score Tiers: <10K Growth Mode, 10K-39.9K Intermediate Tools, 40K+ Creator Program Gate
  if (portfolio.creatorScore !== null) {
    if (portfolio.creatorScore < CREATOR_MONETIZATION_TOOLS_GATE) {
      const to10k = CREATOR_MONETIZATION_TOOLS_GATE - portfolio.creatorScore;
      const to40k = CREATOR_PROGRAM_SCORE_GATE - portfolio.creatorScore;
      signals.push({
        id: 'creator_score_milestone',
        title: 'Creator Score Growth Mode (Building Toward 10K Tools & 40K Program)',
        priority: 'high',
        lenses: ['overall', 'monetization', 'models'],
        evidence: `Creator Score is ${portfolio.creatorScore.toLocaleString()} (${to10k.toLocaleString()} to 10K monetization tools; ${to40k.toLocaleString()} to 40K Creator Program).${breakdownSummary}`,
        play: 'Focus on free public releases, PG/PG-13 cover images for dual-domain discovery, active posting, and thumbs-up reviews to clear 10,000 (basic Early Access/licensing) and build steadily toward the 40,000 Creator Program gate.',
      });
    } else if (portfolio.creatorScore < CREATOR_PROGRAM_SCORE_GATE) {
      const remaining = CREATOR_PROGRAM_SCORE_GATE - portfolio.creatorScore;
      const progressPct = Math.round((portfolio.creatorScore / CREATOR_PROGRAM_SCORE_GATE) * 100);
      signals.push({
        id: 'creator_score_milestone',
        title: 'Creator Score Intermediate Tier (10K+ Tools Unlocked, Climbing to 40K Program)',
        priority: 'high',
        lenses: ['overall', 'monetization', 'models'],
        evidence: `Creator Score is ${portfolio.creatorScore.toLocaleString()} (${progressPct}% of the 40,000 Creator Program threshold; ${remaining.toLocaleString()} remaining).${breakdownSummary}`,
        play: 'Basic monetization tools (Early Access, Price Steps, licensing fees) are unlocked at 10K+, while Creator Program Buzz banking/cash-out requires 40,000 Creator Score plus an active paid Membership. Keep most drops public—or use short Price Steps that auto-open to free—so reach stays high while pushing to 40K.',
      });
    } else {
      signals.push({
        id: 'creator_score_milestone',
        title: 'Creator Program Threshold Met (40K+ Creator Score)',
        priority: 'medium',
        lenses: ['overall', 'monetization'],
        evidence: `Creator Score is ${portfolio.creatorScore.toLocaleString()} (above the 40,000 Creator Program score gate).${breakdownSummary}`,
        play: 'With 40K+ Creator Score (paired with an active paid Bronze/Silver/Gold Membership for monthly banking caps), you can lean into Creator Program banking, short 3–5 day Early Access or Price Steps on proven high-demand launches, and opt-in licensing while keeping core winners public for long-tail generation comp.',
      });
    }
  }

  // 2. Peer-Matched On-Site Conversion Gap (Remix -> On-Site Gen -> Buzz Comp Flywheel)
  const modelsByBase = new Map<string, CivitaiDigestModelRow[]>();
  for (const m of models) {
    const base = m.baseModel?.trim() || 'Unknown';
    const list = modelsByBase.get(base) || [];
    list.push(m);
    modelsByBase.set(base, list);
  }
  for (const [base, peers] of modelsByBase.entries()) {
    const strongPeers = peers.filter((m) => (m.genPerDownload ?? 0) >= 0.25);
    if (strongPeers.length === 0) continue;

    const laggingMature = peers.filter(
      (m) =>
        m.downloadsTotal >= 50 &&
        (m.genPerDownload === null || m.genPerDownload < 0.1) &&
        (m.daysSincePublished === null || m.daysSincePublished === undefined || m.daysSincePublished >= 7)
    );
    const warmingNew = peers.filter(
      (m) =>
        m.downloadsTotal >= 40 &&
        (m.genPerDownload === null || m.genPerDownload < 0.1) &&
        m.daysSincePublished !== null &&
        m.daysSincePublished !== undefined &&
        m.daysSincePublished < 7
    );

    if (laggingMature.length > 0) {
      const topPeerNames = strongPeers
        .slice(0, 2)
        .map((m) => `${m.name} (${m.genPerDownload} gens/DL)`)
        .join(', ');
      const lagNames = laggingMature
        .slice(0, 3)
        .map((m) => `${m.name} (${m.downloadsTotal} DLs, ${m.generationTotal} gens)`)
        .join(', ');
      const warmingNote =
        warmingNew.length > 0
          ? ` Newer <7d uploads (${warmingNew.map((m) => m.name).join(', ')}) are still warming up.`
          : '';
      signals.push({
        id: 'peer_onsite_conversion_gap',
        title: `On-Site Generation Conversion Gap Across ${base} Peers`,
        priority: 'high',
        lenses: ['overall', 'monetization', 'models'],
        evidence: `${topPeerNames} prove ${base} converts well on-site, while mature peers ${lagNames} lag on paid generations.${warmingNote}`,
        play: `Do not blame ${base} compatibility—check that lagging models are enabled in Civitai's on-site generator, ensure showcase images carry clean one-click Remix metadata, and pin recommended trigger words/weights in the description or top comment.`,
      });
      break;
    }
  }

  // 3. Top Model Creators Leaderboard Thumbs-Up Leverage (Likes x3 vs Downloads /10)
  const recentHighDl = models.filter(
    (m) =>
      m.downloadsDelta >= 20 &&
      (m.daysSincePublished === null || m.daysSincePublished === undefined || m.daysSincePublished <= 30) &&
      m.thumbsUpRate !== null &&
      m.thumbsUpRate < 0.055
  );
  if (recentHighDl.length > 0) {
    const sample = recentHighDl
      .slice(0, 3)
      .map((m) => `${m.name} (+${m.downloadsDelta} DLs, ${pct(m.thumbsUpRate!)} thumbs-up)`)
      .join(', ');
    signals.push({
      id: 'leaderboard_thumbs_leverage',
      title: 'Leaderboard Thumbs-Up Leverage on Recent Releases',
      priority: 'medium',
      lenses: ['models', 'overall'],
      evidence: `Active releases with mid-band thumbs-up rates: ${sample}.`,
      play: 'Civitai Top Model Creators scoring weights thumbs-up (~3x) far above raw downloads (~0.1x, roughly 1 thumbs-up ≈ 30 downloads) and excludes mature cover images—keep cover images PG/PG-13 and include crisp recommended prompts so downloaders return to thumbs-up.',
    });
  }

  // 4. Below-Baseline Quality Outlier (<2% Thumbs-Up with >=50 Downloads)
  const qualityOutliers = models.filter(
    (m) => m.downloadsTotal >= 50 && m.thumbsUpRate !== null && m.thumbsUpRate < 0.02
  );
  if (qualityOutliers.length > 0 && medianThumbsRate >= 0.03) {
    const names = qualityOutliers
      .slice(0, 3)
      .map((m) => `${m.name} (${pct(m.thumbsUpRate!)} across ${m.downloadsTotal} DLs)`)
      .join(', ');
    signals.push({
      id: 'quality_outlier',
      title: 'Below-Baseline Thumbs-Up Outlier Needs Diagnosis',
      priority: 'medium',
      lenses: ['models', 'overall', 'monetization'],
      evidence: `${names} trails the portfolio median thumbs-up rate (${pct(medianThumbsRate)}).`,
      play: 'Audit trigger clarity, default weight guidance, dataset likeness, and showcase prompt accuracy—and ship a clean v1.1 revision rather than spending promotion effort on an underperforming version.',
    });
  }

  // 5. Proven Winner Ready for Version Update (v1.1 / v2) vs. Abandoning
  const refreshCandidates = models.filter(
    (m) =>
      m.downloadsTotal >= 100 &&
      m.downloadsPerDay <= 4.0 &&
      ((m.thumbsUpRate ?? 0) >= 0.06 || (m.genPerDownload ?? 0) >= 0.3)
  );
  if (refreshCandidates.length > 0) {
    const names = refreshCandidates
      .slice(0, 3)
      .map(
        (m) =>
          `${m.name} (${m.downloadsTotal} DLs, ${m.downloadsPerDay}/d${m.genPerDownload ? `, ${m.genPerDownload} gens/DL` : ''})`
      )
      .join(', ');
    signals.push({
      id: 'version_update_opportunity',
      title: 'Proven Winners Ready for a Version Update or Fresh Gallery Push',
      priority: 'medium',
      lenses: ['models', 'overall'],
      evidence: `High-stickiness models with cooled daily velocity: ${names}.`,
      play: 'For Model Push or Follower growth, adding a refined v1.1/v2 onto a proven character page notifies existing followers/collectors and preserves accumulated thumbs-up on one canonical listing. Note: for a 30-day Season leaderboard push, a fresh release captures the full recency window without hitting per-model square-root diminishing returns.',
    });
  }

  // 6. Release Cadence Bunching (First-24h Trending Window Cannibalization)
  const recentPublished = Array.from(modelPublishedMsById.entries())
    .filter(([, ms]) => nowMs - ms <= 30 * DAY_MS)
    .sort((a, b) => a[1] - b[1]);
  const bunchedPairs: string[] = [];
  for (let i = 1; i < recentPublished.length; i++) {
    const diffHours = (recentPublished[i][1] - recentPublished[i - 1][1]) / 3_600_000;
    if (diffHours <= 48) {
      const aName = models.find((m) => m.civitaiModelId === recentPublished[i - 1][0])?.name;
      const bName = models.find((m) => m.civitaiModelId === recentPublished[i][0])?.name;
      if (aName && bName) bunchedPairs.push(`${aName} & ${bName} (${Math.round(diffHours)}h apart)`);
    }
  }
  if (bunchedPairs.length > 0) {
    signals.push({
      id: 'release_cadence_bunching',
      title: 'Back-to-Back Launches May Split First-24h Trending Velocity',
      priority: 'medium',
      lenses: ['models', 'overall'],
      evidence: `Recent releases published within 48h of each other: ${bunchedPairs.slice(0, 2).join('; ')}.`,
      play: 'Space new LoRA launches 3–5 days apart so each drop gets its own clean first-24h Trending window instead of splitting follower attention across simultaneous releases.',
    });
  }

  // 7. Dual-Domain Funnel Split (civitai.com Green/Blue SFW Reach vs. civitai.red Yellow Buzz)
  const comGroup = formatBreakdown.byDomain.find((g) => g.key === 'civitai.com');
  const redGroup = formatBreakdown.byDomain.find((g) => g.key === 'civitai.red');
  if (comGroup && redGroup && comGroup.postCount >= 3 && redGroup.postCount >= 3) {
    const comRpi = comGroup.avgReactionsPerImage;
    const redRpi = redGroup.avgReactionsPerImage;
    if (comRpi > 0 && redRpi > 0 && Math.abs(comRpi - redRpi) / Math.max(comRpi, redRpi) >= 0.2) {
      const leader = comRpi > redRpi ? 'civitai.com' : 'civitai.red';
      signals.push({
        id: 'domain_funnel_split',
        title: `Two-Front-Door Engagement Split (${leader} Leads Per Image)`,
        priority: 'high',
        lenses: ['posts', 'overall'],
        evidence: `civitai.com averages ${comRpi} reactions/image (${comGroup.postCount} posts) vs. civitai.red at ${redRpi} reactions/image (${redGroup.postCount} posts).`,
        play:
          leader === 'civitai.com'
            ? 'PG/PG-13 content appears on both civitai.com (Green/Blue Buzz SFW reach) and civitai.red—keep model showcase covers PG/PG-13 to capture dual-domain discovery, then use civitai.red standalone posts for mature follow-ups.'
            : 'civitai.red is converting deeper engagement (where users spend Yellow Buzz for mature gens and tips)—pair PG/PG-13 model covers for .com Green/Blue discovery with linked .red gallery posts to capture high-intent fans.',
      });
    }
  }

  // 8. Showcase Reaction Splitting (Tight 2-8 Curated Stacks vs. 9+ Image Dumps; require >=3 posts per bucket)
  if (
    curatedMultiStack.postCount >= 3 &&
    largeMultiStack.postCount >= 3 &&
    largeMultiStack.avgReactionsPerImage < curatedMultiStack.avgReactionsPerImage * 0.85
  ) {
    signals.push({
      id: 'reaction_splitting',
      title: 'Large Image Stacks Show Reaction Splitting',
      priority: 'high',
      lenses: ['posts', 'overall'],
      evidence: `Curated 2–8 image posts average ${curatedMultiStack.avgReactionsPerImage} reactions/image (${curatedMultiStack.postCount} posts) vs. ${largeMultiStack.avgReactionsPerImage} reactions/image on 9+ image dumps (${largeMultiStack.postCount} posts).`,
      play: 'Avoid dumping 10+ similar frames into one post—curate down to 5–8 distinct poses, outfits, and lighting setups so reactions concentrate on standout images and push posts higher in Trending.',
    });
  }

  // 9. Daily Resource Auction / Early Access Readiness (Only When Proven)
  const strongMonetizers = models.filter(
    (m) => (m.genPerDownload ?? 0) >= 0.25 && (m.thumbsUpRate ?? 0) >= 0.05
  );
  if (
    (portfolio.creatorScore !== null && portfolio.creatorScore >= CREATOR_PROGRAM_SCORE_GATE) ||
    (portfolio.buzzCompWindow >= 200 && strongMonetizers.length >= 2)
  ) {
    const names = strongMonetizers
      .slice(0, 2)
      .map((m) => `${m.name} (${m.buzzCompWindow} Buzz, ${m.genPerDownload} gens/DL)`)
      .join(', ');
    signals.push({
      id: 'monetization_readiness',
      title: 'Proven On-Site Converters Can Test Resource Auctions',
      priority: 'low',
      lenses: ['monetization'],
      evidence: `Strongest on-site converters: ${names || `${portfolio.buzzCompWindow} Buzz earned in window`}.`,
      play: 'Once you have spare Buzz reserves, consider testing a modest Daily Additional Resource Auction bid on a proven high-gen/DL, SFW-covered model (not an unproven launch) to reach the Generator Featured picker.',
    });
  }

  // 10. Articles as an Uncrowded Creator Score & Roster Cross-Link Multiplier
  if (
    models.length >= 5 &&
    portfolio.creatorScore !== null &&
    portfolio.creatorScore < CREATOR_PROGRAM_SCORE_GATE
  ) {
    signals.push({
      id: 'articles_roster_multiplier',
      title: 'Use a Roster Guide Article as an Uncrowded Creator Score Lever',
      priority: 'low',
      lenses: ['overall', 'monetization'],
      evidence: `Portfolio spans ${models.length} models while Creator Score (${portfolio.creatorScore.toLocaleString()}) is still climbing toward 40,000.`,
      play: 'Publish an occasional prompting or character-roster guide Article cross-linking your top LoRAs—Articles earn independent Creator Score via views, bookmarks, and discussion on the far less crowded Writers / Guide Writers leaderboards.',
    });
  }

  // 11. Profile Showcase Curation (Pin top converters into up-to-32-item profile showcase sections)
  if (models.length >= 4) {
    const showcaseLeaders = [...models]
      .sort(
        (a, b) =>
          (b.genPerDownload ?? 0) * 100 +
          (b.thumbsUpRate ?? 0) * 200 +
          b.downloadsDelta -
          ((a.genPerDownload ?? 0) * 100 + (a.thumbsUpRate ?? 0) * 200 + a.downloadsDelta)
      )
      .slice(0, 3);
    if (showcaseLeaders.length >= 2) {
      const names = showcaseLeaders.map((m) => m.name).join(', ');
      signals.push({
        id: 'profile_showcase_curation',
        title: 'Pin Top-Converting Models in Profile Showcase Sections',
        priority: 'low',
        lenses: ['overall', 'models'],
        evidence: `Top portfolio anchors across ${models.length} models: ${names}.`,
        play: 'Use Civitai Profile Showcase sections (up to 32 curated models, images, or articles per section) to feature your highest-converting releases and best PG/PG-13 imagery at the top of your profile so visitors follow your full roster.',
      });
    }
  }

  return signals.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
}

/**
 * Selects up to `maxCount` triggered strategy signals relevant to the active analysis lens.
 */
export function selectStrategySignalsForFocus(
  signals: CivitaiStrategySignal[] | undefined,
  focus: CivitaiStrategySignalLens,
  maxCount = 4
): CivitaiStrategySignal[] {
  if (!Array.isArray(signals) || signals.length === 0) return [];
  return signals.filter((s) => s.lenses.includes(focus)).slice(0, maxCount);
}
