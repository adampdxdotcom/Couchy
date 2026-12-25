import type {
  CivitaiCampaignActionTab,
  CivitaiCampaignArchetype,
  CivitaiCampaignCalibrationResponse,
  CivitaiCampaignMetricKind,
  CivitaiCampaignPaceStatus,
  CivitaiCampaignRecord,
  CivitaiCampaignStatus,
} from '../../../shared/civitaiCampaignTypes.ts';

export interface ArchetypeMeta {
  id: CivitaiCampaignArchetype;
  label: string;
  shortTag: string;
  summary: string;
  defaultDurationDays: number;
  defaultMetricKind: CivitaiCampaignMetricKind;
}

export const CAMPAIGN_ARCHETYPES: ArchetypeMeta[] = [
  {
    id: 'leaderboard_climb',
    label: 'Leaderboard Climb',
    shortTag: 'Rank Push',
    summary: 'Climb to a target leaderboard rank using timed showcase posts and engagement spikes.',
    defaultDurationDays: 14,
    defaultMetricKind: 'leaderboard_rank',
  },
  {
    id: 'model_push',
    label: 'Model / LoRA Push',
    shortTag: 'Release Boost',
    summary: 'Drive downloads or thumbs up on a featured model with fresh showcase imagery and guides.',
    defaultDurationDays: 14,
    defaultMetricKind: 'model_downloads',
  },
  {
    id: 'follower_sprint',
    label: 'Follower Sprint',
    shortTag: 'Audience Growth',
    summary: 'Grow creator followers over a focused sprint backed by peak-window showcase releases.',
    defaultDurationDays: 30,
    defaultMetricKind: 'followers_delta',
  },
  {
    id: 'buzz_run',
    label: 'Buzz Run',
    shortTag: 'Earnings Sprint',
    summary: 'Hit a net Buzz earnings target via consistent posting, model visibility, and articles.',
    defaultDurationDays: 14,
    defaultMetricKind: 'buzz_earned',
  },
  {
    id: 'consistency_engagement',
    label: 'Consistency & Engagement',
    shortTag: 'Cadence & Reactions',
    summary: 'Build a repeatable posting rhythm and push average reactions above your 30-day median.',
    defaultDurationDays: 14,
    defaultMetricKind: 'posts_published',
  },
];

export const ACTION_TAB_LABELS: Record<CivitaiCampaignActionTab, string> = {
  showcase: 'Open Showcase',
  schedule: 'Open Schedule',
  articles: 'Open Articles',
  stats: 'Open Model Stats',
  upload: 'Open Upload',
  buzz: 'Open Buzz',
  insights: 'Open Insights',
  advisor: 'Ask Advisor',
};

export function getArchetypeLabel(archetype: CivitaiCampaignArchetype): string {
  return CAMPAIGN_ARCHETYPES.find((a) => a.id === archetype)?.label ?? archetype;
}

export function formatCampaignMetricValue(
  value: number,
  metricKind: CivitaiCampaignMetricKind,
  unitLabel?: string
): string {
  const rounded = Math.round(value);
  if (metricKind === 'leaderboard_rank') {
    return `#${rounded.toLocaleString()}`;
  }
  const formatted = rounded.toLocaleString();
  return unitLabel ? `${formatted} ${unitLabel}` : formatted;
}

export function formatCampaignDelta(campaign: CivitaiCampaignRecord): string {
  const delta = Math.round(campaign.deltaValue);
  if (campaign.lowerIsBetter) {
    if (delta > 0) return `↑${delta.toLocaleString()} ranks`;
    if (delta < 0) return `↓${Math.abs(delta).toLocaleString()} ranks`;
    return 'No rank change';
  }
  const sign = delta > 0 ? '+' : '';
  return `${sign}${delta.toLocaleString()} ${campaign.unitLabel}`;
}

export function getPaceMeta(pace: CivitaiCampaignPaceStatus): {
  label: string;
  textClass: string;
  barClass: string;
  dotClass: string;
} {
  switch (pace) {
    case 'overdrive':
      return {
        label: 'Overdrive',
        textClass: 'text-amber-300',
        barClass: 'bg-amber-400',
        dotClass: 'bg-amber-400',
      };
    case 'ahead':
      return {
        label: 'Ahead of Pace',
        textClass: 'text-emerald-400',
        barClass: 'bg-emerald-500',
        dotClass: 'bg-emerald-400',
      };
    case 'on_pace':
      return {
        label: 'On Pace',
        textClass: 'text-indigo-300',
        barClass: 'bg-indigo-500',
        dotClass: 'bg-indigo-400',
      };
    case 'behind':
    default:
      return {
        label: 'Behind Pace',
        textClass: 'text-rose-400',
        barClass: 'bg-rose-500',
        dotClass: 'bg-rose-400',
      };
  }
}

export function getArchiveStatusMeta(status: CivitaiCampaignStatus): {
  label: string;
  textClass: string;
} {
  switch (status) {
    case 'overdrive':
      return { label: 'Overdrive Cleared', textClass: 'text-amber-300' };
    case 'completed':
      return { label: 'Cleared', textClass: 'text-emerald-400' };
    case 'ended_early':
      return { label: 'Ended Early', textClass: 'text-zinc-400' };
    case 'missed':
      return { label: 'Missed Target', textClass: 'text-rose-400' };
    default:
      return { label: 'Active', textClass: 'text-indigo-300' };
  }
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Validates external URLs before rendering them as anchor hrefs. */
export function getSafeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/** Computes a calibrated starting baseline and suggested target for the setup modal. */
export function computeCalibratedDefaults(
  calibration: CivitaiCampaignCalibrationResponse | null,
  archetype: CivitaiCampaignArchetype,
  metricKind: CivitaiCampaignMetricKind,
  durationDays: number,
  leaderboardId?: string | null,
  modelId?: string | null
): { baseline: number; suggestedTarget: number; hint: string } {
  const scale = Math.max(0.25, durationDays / 30);

  if (metricKind === 'leaderboard_rank') {
    const lb =
      calibration?.leaderboards.find((l) => l.leaderboardId === leaderboardId) ??
      calibration?.leaderboards[0];
    const current = lb ? lb.currentPosition : 100;
    const step = current <= 25 ? Math.max(2, Math.round(current * 0.2)) : Math.max(5, Math.round(current * 0.25));
    const target = Math.max(1, current - step);
    return {
      baseline: current,
      suggestedTarget: target,
      hint: lb
        ? `Currently #${current.toLocaleString()} on ${lb.leaderboardTitle}`
        : 'Enter a target rank lower than your current position',
    };
  }

  if (metricKind === 'model_downloads' || metricKind === 'model_thumbs_up') {
    const model =
      calibration?.models.find((m) => m.civitaiModelId === modelId) ?? calibration?.models[0];
    if (metricKind === 'model_downloads') {
      const current = model?.currentDownloads ?? 0;
      const base30 = Math.max(25, model?.downloads30dDelta ?? 50);
      const gain = Math.max(15, Math.round(base30 * scale * 1.25));
      return {
        baseline: current,
        suggestedTarget: current + gain,
        hint: model
          ? `Now ${current.toLocaleString()} (+${model.downloads30dDelta.toLocaleString()} in 30d)`
          : 'Total downloads target for this model',
      };
    }
    const current = model?.currentThumbsUp ?? 0;
    const base30 = Math.max(10, model?.thumbsUp30dDelta ?? 20);
    const gain = Math.max(5, Math.round(base30 * scale * 1.25));
    return {
      baseline: current,
      suggestedTarget: current + gain,
      hint: model
        ? `Now ${current.toLocaleString()} (+${model.thumbsUp30dDelta.toLocaleString()} in 30d)`
        : 'Total thumbs up target for this model',
    };
  }

  if (metricKind === 'followers_delta') {
    const current = calibration?.baselines.followersCurrent ?? 0;
    const base30 = Math.max(10, calibration?.baselines.followers30dDelta ?? 15);
    const gain = Math.max(5, Math.round(base30 * scale * 1.25));
    return {
      baseline: current,
      suggestedTarget: current + gain,
      hint: `Currently ${current.toLocaleString()} followers (+${(calibration?.baselines.followers30dDelta ?? 0).toLocaleString()} in 30d)`,
    };
  }

  if (metricKind === 'buzz_earned') {
    const base30 = Math.max(500, calibration?.baselines.buzz30dEarned ?? 1000);
    const target = Math.max(250, Math.round((base30 * scale * 1.2) / 50) * 50);
    return {
      baseline: 0,
      suggestedTarget: target,
      hint: `Earned ${(calibration?.baselines.buzz30dEarned ?? 0).toLocaleString()} Buzz over the last 30d`,
    };
  }

  if (metricKind === 'post_reactions') {
    const median = Math.max(5, calibration?.baselines.medianPostReactions30d ?? 15);
    const posts = Math.max(3, Math.round((calibration?.baselines.posts30dCount ?? 6) * scale));
    const target = Math.max(30, Math.round(median * posts * 1.25));
    return {
      baseline: 0,
      suggestedTarget: target,
      hint: `30d median is ${median.toLocaleString()} reactions/post`,
    };
  }

  // posts_published
  const basePosts = Math.max(3, Math.round((calibration?.baselines.posts30dCount ?? 6) * scale * 1.25));
  return {
    baseline: 0,
    suggestedTarget: Math.max(archetype === 'consistency_engagement' ? 4 : 3, basePosts),
    hint: `Published ${(calibration?.baselines.posts30dCount ?? 0).toLocaleString()} posts over the last 30d`,
  };
}
