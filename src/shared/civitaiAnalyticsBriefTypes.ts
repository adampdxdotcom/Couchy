import type { CivitaiAdvisorChartSpec } from './civitaiAdvisorChartTypes.ts';
import type { CivitaiDigestWindowDays } from './civitaiAnalyticsDigestTypes.ts';

export type CivitaiAnalyticsBriefFocus = 'overall' | 'models' | 'posts' | 'monetization';

export interface CivitaiAnalyticsBriefFinding {
  title: string;
  detail: string;
  evidence: string | null;
  sentiment: 'positive' | 'neutral' | 'warning';
}

export interface CivitaiAnalyticsBriefAction {
  title: string;
  rationale: string;
  impact: 'high' | 'medium' | 'low';
}

export interface CivitaiAnalyticsBriefContent {
  headline: string;
  summary: string;
  findings: CivitaiAnalyticsBriefFinding[];
  recommendations: CivitaiAnalyticsBriefAction[];
  caveats: string[];
  rawFallbackText?: string | null;
}

export interface CivitaiAnalyticsBriefFollowup {
  id: string;
  question: string;
  answer: string;
  createdAt: string;
  llmModel: string;
}

export interface CivitaiAnalyticsBriefRecord {
  id: number;
  createdAt: string;
  windowDays: CivitaiDigestWindowDays;
  modelIdFilter: string | null;
  modelNameFilter: string | null;
  focus: CivitaiAnalyticsBriefFocus;
  customQuestion: string | null;
  llmModel: string;
  durationMs: number;
  brief: CivitaiAnalyticsBriefContent;
  followups: CivitaiAnalyticsBriefFollowup[];
}

export interface CivitaiAnalyticsBriefLlmInfo {
  online: boolean;
  selectedModel: string;
  baseUrl: string;
  error: string | null;
}

export interface CivitaiAnalyticsBriefInFlightState {
  generating: boolean;
  customQuestion: string | null;
  pendingFollowup: {
    briefId: number;
    question: string;
  } | null;
}

export interface CivitaiAnalyticsBriefListResponse {
  llm: CivitaiAnalyticsBriefLlmInfo;
  items: CivitaiAnalyticsBriefRecord[];
  inFlight?: CivitaiAnalyticsBriefInFlightState;
}

export interface CivitaiAnalyticsBriefGenerateRequest {
  days?: CivitaiDigestWindowDays;
  modelId?: string | null;
  focus?: CivitaiAnalyticsBriefFocus;
  customQuestion?: string | null;
  timeZone?: string | null;
}

export interface CivitaiAdvisorChatTurn {
  id: number;
  question: string;
  answer: string;
  windowDays: CivitaiDigestWindowDays;
  modelIdFilter: string | null;
  llmModel: string;
  createdAt: string;
  charts?: CivitaiAdvisorChartSpec[];
}

export interface CivitaiAdvisorChatListResponse {
  llm: CivitaiAnalyticsBriefLlmInfo;
  items: CivitaiAdvisorChatTurn[];
  inFlight?: {
    pendingQuestion: string | null;
  };
}

export interface CivitaiAdvisorChatAskRequest {
  question: string;
  days?: CivitaiDigestWindowDays;
  modelId?: string | null;
  timeZone?: string | null;
}

export type CivitaiAdvisorArticleTone = 'musing' | 'breakdown' | 'recap';

export interface CivitaiAdvisorArticleDraftRequest {
  turnId?: number | null;
  tone?: CivitaiAdvisorArticleTone;
  angleNote?: string | null;
  includeChartIds?: string[];
  allowNewCharts?: boolean;
}

export interface CivitaiAdvisorArticleDraft {
  title: string;
  tags: string[];
  contentHtml: string;
  llmModel: string;
  turnsUsed: number;
  createdAt: string;
  charts: CivitaiAdvisorChartSpec[];
}


