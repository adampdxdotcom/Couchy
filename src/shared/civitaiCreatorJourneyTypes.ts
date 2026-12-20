/**
 * Shared types for Civitai Creator Score category breakdowns, score tiers,
 * score unlocks, and Creator Journey milestones.
 */

export interface CivitaiCreatorScoreBreakdown {
  models: number;
  images: number;
  articles: number;
  users: number;
  reportsActioned: number;
  reportsAgainst: number;
  staffAwarded: number;
}

export interface CivitaiCreatorScoreTier {
  key: string;
  name: string;
  threshold: number;
  earned: boolean;
  rarity: number | null;
  accent: string;
}

export interface CivitaiCreatorScoreUnlock {
  key: string;
  minScore: number;
  label: string;
  surface: string;
  scoreKind: 'total' | 'aggregate';
  reached: boolean;
}

export interface CivitaiCreatorMilestoneItem {
  key: string;
  track: string;
  measure: string | null;
  name: string;
  description: string | null;
  hint: string | null;
  threshold: number | null;
  current: number | null;
  progressPct: number | null;
  earned: boolean;
  achievedAt: string | null;
  rarity: number | null;
  isSecret: boolean;
}

export interface CivitaiCreatorScoreHistoryPoint {
  /** Calendar day key (YYYY-MM-DD). */
  date: string;
  capturedAt: string;
  totalScore: number;
  breakdown: CivitaiCreatorScoreBreakdown | null;
}

export interface CivitaiCreatorJourneyDigest {
  totalScore: number;
  aggregateScore: number;
  breakdown: CivitaiCreatorScoreBreakdown | null;
  breakdownDelta: Partial<CivitaiCreatorScoreBreakdown> | null;
  history: CivitaiCreatorScoreHistoryPoint[];
  /** Latest snapshot immediately prior to the selected window cutoff, used to compute day-1 gains. */
  historyBaseline: CivitaiCreatorScoreHistoryPoint | null;
  currentTier: CivitaiCreatorScoreTier | null;
  nextTier: CivitaiCreatorScoreTier | null;
  tiers: CivitaiCreatorScoreTier[];
  nextUnlocks: CivitaiCreatorScoreUnlock[];
  earnedCount: number;
  closestMilestones: CivitaiCreatorMilestoneItem[];
  earnedMilestones: CivitaiCreatorMilestoneItem[];
  unearnedSecretHints: Array<{ key: string; hint: string | null }>;
  winBreakdown: { challenges: number; crucibles: number } | null;
  hasFullJourneyData: boolean;
  syncedAt: string | null;
}
