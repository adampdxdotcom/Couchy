export type CivitaiCampaignSlot = 'primary' | 'side_quest';

export type CivitaiCampaignArchetype =
  | 'leaderboard_climb'
  | 'model_push'
  | 'follower_sprint'
  | 'buzz_run'
  | 'consistency_engagement';

export type CivitaiCampaignMetricKind =
  | 'leaderboard_rank'
  | 'model_downloads'
  | 'model_thumbs_up'
  | 'followers_delta'
  | 'buzz_earned'
  | 'posts_published'
  | 'post_reactions';

export type CivitaiCampaignCoachTone = 'tactical' | 'arcade';

export type CivitaiCampaignStatus =
  | 'active'
  | 'completed'
  | 'overdrive'
  | 'ended_early'
  | 'missed';

export type CivitaiCampaignPaceStatus = 'overdrive' | 'ahead' | 'on_pace' | 'behind';

export type CivitaiCampaignActionTab =
  | 'showcase'
  | 'schedule'
  | 'articles'
  | 'stats'
  | 'upload'
  | 'buzz'
  | 'insights'
  | 'advisor';

export type CivitaiCampaignQuestType =
  | 'publish_posts'
  | 'schedule_showcase_posts'
  | 'publish_article'
  | 'post_in_peak_window'
  | 'beat_median_reactions'
  | 'posting_streak_days'
  | 'model_milestone'
  | 'custom_checklist';

export interface CivitaiCampaignQuestParams {
  modelId?: string | null;
  modelName?: string | null;
  characterName?: string | null;
  minReactions?: number | null;
  metric?: 'downloads' | 'thumbs_up' | null;
  peakWeekdays?: string[] | null;
}

export interface CivitaiCampaignQuestRecord {
  id: number;
  campaignId: number;
  questType: CivitaiCampaignQuestType;
  title: string;
  description: string | null;
  targetCount: number;
  currentCount: number;
  completed: boolean;
  autoVerified: boolean;
  verificationLabel: string;
  params: CivitaiCampaignQuestParams;
  actionTab: CivitaiCampaignActionTab;
  source: 'template' | 'llm_coach' | 'user';
  completedAt: string | null;
  createdAt: string;
}

export interface CivitaiCampaignProposedQuest {
  questType: Exclude<CivitaiCampaignQuestType, 'custom_checklist'>;
  title: string;
  description: string;
  targetCount: number;
  actionTab: CivitaiCampaignActionTab;
  params?: CivitaiCampaignQuestParams;
  accepted?: boolean;
}

export interface CivitaiCampaignCheckinAction {
  title: string;
  detail: string;
  actionTab: CivitaiCampaignActionTab;
}

export interface CivitaiCampaignCheckinRecord {
  id: number;
  campaignId: number;
  coachTone: CivitaiCampaignCoachTone;
  paceStatus: CivitaiCampaignPaceStatus;
  progressPct: number;
  headline: string;
  summary: string;
  actions: CivitaiCampaignCheckinAction[];
  proposedQuests: CivitaiCampaignProposedQuest[];
  llmModel: string | null;
  createdAt: string;
}

export interface CivitaiCampaignPacePoint {
  date: string;
  label: string;
  actualValue: number | null;
  targetPaceValue: number;
}

export interface CivitaiCampaignMvpSummary {
  topPostId: number | null;
  topPostUrl: string | null;
  topPostReactions: number;
  postsPublishedInWindow: number;
  totalReactionsInWindow: number;
  modelDeltaLabel: string | null;
}

export interface CivitaiCampaignDebrief {
  headline: string;
  takeaways: string[];
  nextStepHint: string;
  coachTone: CivitaiCampaignCoachTone;
  llmModel: string | null;
  generatedAt: string;
}

export interface CivitaiCampaignRecord {
  id: number;
  slot: CivitaiCampaignSlot;
  title: string;
  archetype: CivitaiCampaignArchetype;
  metricKind: CivitaiCampaignMetricKind;
  coachTone: CivitaiCampaignCoachTone;
  status: CivitaiCampaignStatus;
  targetDomain: 'civitai.com' | 'civitai.red' | null;
  targetLeaderboardId: string | null;
  targetLeaderboardTitle: string | null;
  targetModelId: string | null;
  targetModelName: string | null;
  targetCharacterName: string | null;
  baselineValue: number;
  currentValue: number;
  targetValue: number;
  deltaValue: number;
  unitLabel: string;
  lowerIsBetter: boolean;
  progressPct: number;
  overdrivePct: number;
  paceStatus: CivitaiCampaignPaceStatus;
  expectedPacePct: number;
  projectedFinishValue: number | null;
  durationDays: number;
  daysElapsed: number;
  daysRemaining: number;
  isPastEndDate: boolean;
  startsAt: string;
  endsAt: string;
  completedAt: string | null;
  scheduleNotes: string | null;
  paceSeries: CivitaiCampaignPacePoint[];
  quests: CivitaiCampaignQuestRecord[];
  latestCheckin: CivitaiCampaignCheckinRecord | null;
  checkins: CivitaiCampaignCheckinRecord[];
  mvpSummary: CivitaiCampaignMvpSummary | null;
  debrief: CivitaiCampaignDebrief | null;
  createdAt: string;
}

export interface CivitaiCampaignLeaderboardOption {
  domain: 'civitai.com' | 'civitai.red';
  leaderboardId: string;
  leaderboardTitle: string;
  currentPosition: number;
  currentScore: number | null;
  capturedAt: string;
}

export interface CivitaiCampaignModelOption {
  civitaiModelId: string;
  name: string;
  currentDownloads: number;
  currentThumbsUp: number;
  downloads30dDelta: number;
  thumbsUp30dDelta: number;
}

export interface CivitaiCampaignCalibrationResponse {
  generatedAt: string;
  llmOnline: boolean;
  llmModel: string | null;
  activeSlots: {
    hasPrimary: boolean;
    hasSideQuest: boolean;
  };
  baselines: {
    followersCurrent: number;
    followers30dDelta: number;
    buzz30dEarned: number;
    posts30dCount: number;
    medianPostReactions30d: number;
    bestWeekdays: string[];
    unsharedHighRatedImages: number;
  };
  leaderboards: CivitaiCampaignLeaderboardOption[];
  models: CivitaiCampaignModelOption[];
}

export interface CivitaiCampaignCreateQuestInput {
  questType: CivitaiCampaignQuestType;
  title: string;
  description?: string | null;
  targetCount: number;
  actionTab?: CivitaiCampaignActionTab;
  source?: 'template' | 'llm_coach' | 'user';
  params?: CivitaiCampaignQuestParams;
}

export interface CivitaiCampaignCreateRequest {
  slot: CivitaiCampaignSlot;
  title: string;
  archetype: CivitaiCampaignArchetype;
  metricKind: CivitaiCampaignMetricKind;
  coachTone?: CivitaiCampaignCoachTone;
  durationDays: number;
  targetValue: number;
  targetDomain?: 'civitai.com' | 'civitai.red' | null;
  targetLeaderboardId?: string | null;
  targetLeaderboardTitle?: string | null;
  targetModelId?: string | null;
  targetModelName?: string | null;
  targetCharacterName?: string | null;
  scheduleNotes?: string | null;
  quests?: CivitaiCampaignCreateQuestInput[];
}

export interface CivitaiCampaignUpdateRequest {
  title?: string;
  targetValue?: number;
  coachTone?: CivitaiCampaignCoachTone;
  durationDays?: number;
  scheduleNotes?: string | null;
}

export interface CivitaiCampaignPlanDraftRequest {
  slot?: CivitaiCampaignSlot;
  archetype: CivitaiCampaignArchetype;
  metricKind?: CivitaiCampaignMetricKind;
  durationDays?: number;
  coachTone?: CivitaiCampaignCoachTone;
  targetLeaderboardId?: string | null;
  targetDomain?: 'civitai.com' | 'civitai.red' | null;
  targetModelId?: string | null;
  customGoalHint?: string | null;
}

export interface CivitaiCampaignPlanDraftResponse {
  title: string;
  archetype: CivitaiCampaignArchetype;
  metricKind: CivitaiCampaignMetricKind;
  durationDays: number;
  baselineValue: number;
  recommendedTargetValue: number;
  rationale: string;
  scheduleNotes: string;
  quests: CivitaiCampaignProposedQuest[];
  coachTone: CivitaiCampaignCoachTone;
  llmModel: string | null;
  usedFallback: boolean;
}

export interface CivitaiCampaignListResponse {
  activePrimary: CivitaiCampaignRecord | null;
  activeSideQuest: CivitaiCampaignRecord | null;
  archived: CivitaiCampaignRecord[];
  llmOnline: boolean;
  llmModel: string | null;
}
