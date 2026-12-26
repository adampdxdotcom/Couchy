import type {
  CivitaiArticleDetail,
  CivitaiArticlesListResponse,
  CivitaiArticleUploadImageResponse,
  CivitaiArticleUpsertRequest,
  CivitaiArticleUpsertResponse,
  CivitaiCreatorGrowthResponse,
  CivitaiDraftModelItem,
  CivitaiModelEditDetailsResponse,
  CivitaiModelPerformanceHistoryResponse,
  CivitaiModelUpdateRequest,
  CivitaiModelUpdateResponse,
  CivitaiModelUploadContextResponse,
  CivitaiModelUploadJob,
  CivitaiModelUploadRequest,
  CivitaiPerformancePeriod,
  CivitaiPublishActionRequest,
  CivitaiScheduledImagePostItem,
  CivitaiUploadedModelsPerformanceResponse,
  CivitaiUserProfileResponse,
} from '../shared/apiTypes.ts';
import type { CivitaiPastScheduledEventItem } from '../shared/civitaiUploadTypes.ts';
import type { CivitaiTelemetryStatusResponse } from '../shared/civitaiPerformanceTypes.ts';
import type {
  CivitaiAnalyticsDigestResponse,
  CivitaiDigestWindowDays,
} from '../shared/civitaiAnalyticsDigestTypes.ts';
import type {
  CivitaiAdvisorArticleDraft,
  CivitaiAdvisorArticleDraftRequest,
  CivitaiAdvisorChatAskRequest,
  CivitaiAdvisorChatListResponse,
  CivitaiAdvisorChatTurn,
  CivitaiAnalyticsBriefGenerateRequest,
  CivitaiAnalyticsBriefListResponse,
  CivitaiAnalyticsBriefRecord,
} from '../shared/civitaiAnalyticsBriefTypes.ts';
import type {
  CivitaiTrendsDomain,
  CivitaiTrendsModelType,
  CivitaiTrendsPeriod,
  CivitaiTrendsSummaryResponse,
} from '../shared/civitaiTrendsTypes.ts';
import type {
  CivitaiBuzzAccountFilter,
  CivitaiBuzzDashboardResponse,
  CivitaiBuzzDirection,
  CivitaiBuzzPeriod,
  CivitaiBuzzSyncResponse,
  CivitaiBuzzTransactionsResponse,
} from '../shared/civitaiBuzzTypes.ts';
import type {
  AddItemToCivitaiShowcaseRequest,
  AddItemToCivitaiShowcaseResponse,
  CivitaiShowcaseScheduleRecord,
  CivitaiShowcaseStateResponse,
  CreateCivitaiShowcaseScheduleRequest,
  SaveCivitaiShowcaseSectionsRequest,
  UpdateCivitaiShowcaseScheduleRequest,
} from '../shared/civitaiShowcaseTypes.ts';
import { requestJson } from './http.ts';
import { civitaiCampaignsApi } from './civitaiCampaignsApi.ts';
import { civitaiPromoteApi } from './civitaiPromoteApi.ts';

/**
 * Civitai creator profile, model upload/edit jobs, drafts, performance stats, growth, and articles.
 */
export const civitaiApi = {
  getCivitaiUserProfile: (opts?: { refresh?: boolean }) =>
    requestJson<CivitaiUserProfileResponse>(
      opts?.refresh ? '/api/system/civitai-profile?refresh=1' : '/api/system/civitai-profile'
    ),

  // Model Upload, Drafts & Editing
  getCivitaiModelUploadContext: () =>
    requestJson<CivitaiModelUploadContextResponse>('/api/civitai/models/upload-context'),

  listCivitaiDraftAndScheduledModels: () =>
    requestJson<{
      hasCivitaiKey: boolean;
      items: CivitaiDraftModelItem[];
      scheduledImages?: CivitaiScheduledImagePostItem[];
      pastScheduledEvents?: CivitaiPastScheduledEventItem[];
    }>('/api/civitai/models/drafts'),

  listCivitaiScheduledImagePosts: () =>
    requestJson<{
      items: CivitaiScheduledImagePostItem[];
      pastScheduledEvents?: CivitaiPastScheduledEventItem[];
    }>('/api/civitai/models/scheduled-images'),

  listCivitaiModelUploadJobs: () =>
    requestJson<{ items: CivitaiModelUploadJob[] }>('/api/civitai/models/upload-jobs'),

  startCivitaiModelUploadJob: (payload: CivitaiModelUploadRequest) =>
    requestJson<{ job: CivitaiModelUploadJob }>('/api/civitai/models/upload-jobs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getCivitaiModelUploadJob: (jobId: string) =>
    requestJson<{ job: CivitaiModelUploadJob }>(
      `/api/civitai/models/upload-jobs/${encodeURIComponent(jobId)}`
    ),

  retryCivitaiModelUploadJob: (jobId: string) =>
    requestJson<{ job: CivitaiModelUploadJob }>(
      `/api/civitai/models/upload-jobs/${encodeURIComponent(jobId)}/retry`,
      { method: 'POST' }
    ),

  publishOrRescheduleCivitaiModel: (payload: CivitaiPublishActionRequest) =>
    requestJson<{ status: 'Scheduled' | 'Published'; publishedAt: string; url: string }>(
      '/api/civitai/models/publish-action',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  getCivitaiModelEditDetails: (civitaiModelId: number, versionId?: number | null) => {
    const qs = versionId ? `?versionId=${encodeURIComponent(String(versionId))}` : '';
    return requestJson<CivitaiModelEditDetailsResponse>(
      `/api/civitai/models/${encodeURIComponent(String(civitaiModelId))}/edit-details${qs}`
    );
  },

  updateCivitaiExistingModel: (
    civitaiModelId: number,
    payload: Omit<CivitaiModelUpdateRequest, 'civitaiModelId'>
  ) =>
    requestJson<CivitaiModelUpdateResponse>(
      `/api/civitai/models/${encodeURIComponent(String(civitaiModelId))}/update`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  // Model Stats & Creator Growth
  getCivitaiUploadedModelsPerformance: (opts?: { refresh?: boolean }) =>
    requestJson<CivitaiUploadedModelsPerformanceResponse>(
      opts?.refresh ? '/api/civitai/models/performance?refresh=1' : '/api/civitai/models/performance'
    ),

  getCivitaiModelPerformanceHistory: (
    civitaiModelId: string,
    period: CivitaiPerformancePeriod
  ) =>
    requestJson<CivitaiModelPerformanceHistoryResponse>(
      `/api/civitai/models/${encodeURIComponent(civitaiModelId)}/history?period=${encodeURIComponent(period)}`
    ),

  getCivitaiCreatorGrowth: (params: {
    period: CivitaiPerformancePeriod;
    leaderboardKey?: string | null;
    overlayModelIds?: string[];
    refresh?: boolean;
  }) => {
    const qs = new URLSearchParams({ period: params.period });
    if (params.leaderboardKey) qs.set('leaderboardKey', params.leaderboardKey);
    if (params.overlayModelIds && params.overlayModelIds.length > 0) {
      qs.set('overlayModelIds', params.overlayModelIds.slice(0, 3).join(','));
    }
    if (params.refresh) qs.set('refresh', '1');
    return requestJson<CivitaiCreatorGrowthResponse>(
      `/api/civitai/models/growth?${qs.toString()}`
    );
  },

  getCivitaiTelemetryStatus: () =>
    requestJson<CivitaiTelemetryStatusResponse>('/api/civitai/models/telemetry/status'),

  collectCivitaiTelemetryNow: () =>
    requestJson<{
      sweep: { ranSources: string[]; insertedTotal: number; errors: string[] };
      status: CivitaiTelemetryStatusResponse;
    }>('/api/civitai/models/telemetry/collect', { method: 'POST' }),

  getCivitaiAnalyticsDigest: (params?: {
    days?: CivitaiDigestWindowDays;
    modelId?: string | null;
  }) => {
    const qs = new URLSearchParams();
    if (params?.days) qs.set('days', String(params.days));
    if (params?.modelId) qs.set('modelId', params.modelId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<CivitaiAnalyticsDigestResponse>(
      `/api/civitai/models/analytics/digest${suffix}`
    );
  },

  listCivitaiAnalyticsBriefs: (limit = 15) =>
    requestJson<CivitaiAnalyticsBriefListResponse>(
      `/api/civitai/models/analytics/briefs?limit=${encodeURIComponent(String(limit))}`
    ),

  generateCivitaiAnalyticsBrief: (payload: CivitaiAnalyticsBriefGenerateRequest) =>
    requestJson<{ brief: CivitaiAnalyticsBriefRecord }>('/api/civitai/models/analytics/brief', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  askCivitaiAnalyticsBriefFollowup: (briefId: number, question: string, timeZone?: string | null) =>
    requestJson<{ brief: CivitaiAnalyticsBriefRecord }>(
      `/api/civitai/models/analytics/briefs/${encodeURIComponent(String(briefId))}/followup`,
      {
        method: 'POST',
        body: JSON.stringify({ question, timeZone: timeZone ?? null }),
      }
    ),

  deleteCivitaiAnalyticsBrief: (briefId: number) =>
    requestJson<{ deleted: boolean }>(
      `/api/civitai/models/analytics/briefs/${encodeURIComponent(String(briefId))}`,
      { method: 'DELETE' }
    ),

  listCivitaiAdvisorChat: (limit = 60) =>
    requestJson<CivitaiAdvisorChatListResponse>(
      `/api/civitai/models/analytics/chat?limit=${encodeURIComponent(String(limit))}`
    ),

  askCivitaiAdvisorChat: (payload: CivitaiAdvisorChatAskRequest) =>
    requestJson<{ turn: CivitaiAdvisorChatTurn }>('/api/civitai/models/analytics/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  clearCivitaiAdvisorChat: () =>
    requestJson<{ cleared: number }>('/api/civitai/models/analytics/chat', {
      method: 'DELETE',
    }),

  draftCivitaiArticleFromChat: (payload: CivitaiAdvisorArticleDraftRequest) =>
    requestJson<{ draft: CivitaiAdvisorArticleDraft }>(
      '/api/civitai/models/analytics/chat/article-draft',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  getCivitaiTrends: (params?: {
    period?: CivitaiTrendsPeriod;
    modelType?: CivitaiTrendsModelType;
    domain?: CivitaiTrendsDomain;
    refresh?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.period) qs.set('period', params.period);
    if (params?.modelType) qs.set('modelType', params.modelType);
    if (params?.domain) qs.set('domain', params.domain);
    if (params?.refresh) qs.set('refresh', '1');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<CivitaiTrendsSummaryResponse>(
      `/api/civitai/models/analytics/trends${suffix}`
    );
  },

  // Civitai Articles
  listCivitaiArticles: () =>
    requestJson<CivitaiArticlesListResponse>('/api/civitai/articles'),

  getCivitaiArticleDetail: (articleId: number) =>
    requestJson<{ article: CivitaiArticleDetail }>(
      `/api/civitai/articles/${encodeURIComponent(String(articleId))}`
    ),

  uploadCivitaiArticleImage: (localImageId: number) =>
    requestJson<CivitaiArticleUploadImageResponse>('/api/civitai/articles/upload-image', {
      method: 'POST',
      body: JSON.stringify({ localImageId }),
    }),

  uploadCivitaiArticleChartPng: (base64Png: string) =>
    requestJson<CivitaiArticleUploadImageResponse>('/api/civitai/articles/upload-chart-png', {
      method: 'POST',
      body: JSON.stringify({ base64Png }),
    }),

  upsertCivitaiArticle: (payload: CivitaiArticleUpsertRequest) =>
    requestJson<CivitaiArticleUpsertResponse>('/api/civitai/articles/upsert', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Civitai Buzz Analytics & Ledger
  getCivitaiBuzzDashboard: (params: {
    period: CivitaiBuzzPeriod;
    accountType?: CivitaiBuzzAccountFilter;
  }) => {
    const qs = new URLSearchParams({ period: params.period });
    if (params.accountType) qs.set('accountType', params.accountType);
    return requestJson<CivitaiBuzzDashboardResponse>(`/api/civitai/buzz/dashboard?${qs.toString()}`);
  },

  syncCivitaiBuzz: (payload?: {
    backfillDays?: number;
    forceFullRange?: boolean;
    onlyIfStale?: boolean;
  }) =>
    requestJson<CivitaiBuzzSyncResponse>('/api/civitai/buzz/sync', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),

  listCivitaiBuzzTransactions: (params: {
    period: CivitaiBuzzPeriod;
    accountType?: CivitaiBuzzAccountFilter;
    direction?: 'all' | CivitaiBuzzDirection;
    category?: string | null;
    search?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams({ period: params.period });
    if (params.accountType) qs.set('accountType', params.accountType);
    if (params.direction && params.direction !== 'all') qs.set('direction', params.direction);
    if (params.category && params.category !== 'all') qs.set('category', params.category);
    if (params.search?.trim()) qs.set('search', params.search.trim());
    if (params.limit != null) qs.set('limit', String(params.limit));
    if (params.offset != null) qs.set('offset', String(params.offset));
    return requestJson<CivitaiBuzzTransactionsResponse>(
      `/api/civitai/buzz/transactions?${qs.toString()}`
    );
  },

  // Civitai Profile Showcase Sections
  getCivitaiShowcase: () =>
    requestJson<CivitaiShowcaseStateResponse>('/api/civitai/showcase'),

  saveCivitaiShowcaseSections: (payload: SaveCivitaiShowcaseSectionsRequest) =>
    requestJson<CivitaiShowcaseStateResponse>('/api/civitai/showcase/sections', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  addItemToCivitaiShowcase: (payload: AddItemToCivitaiShowcaseRequest) =>
    requestJson<AddItemToCivitaiShowcaseResponse>('/api/civitai/showcase/add-item', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listCivitaiShowcaseSchedules: () =>
    requestJson<{ items: CivitaiShowcaseScheduleRecord[] }>('/api/civitai/showcase/schedules'),

  createCivitaiShowcaseSchedule: (payload: CreateCivitaiShowcaseScheduleRequest) =>
    requestJson<{ items: CivitaiShowcaseScheduleRecord[] }>('/api/civitai/showcase/schedules', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCivitaiShowcaseSchedule: (id: number, payload: UpdateCivitaiShowcaseScheduleRequest) =>
    requestJson<{ item: CivitaiShowcaseScheduleRecord }>(
      `/api/civitai/showcase/schedules/${encodeURIComponent(String(id))}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  runCivitaiShowcaseScheduleNow: (id: number) =>
    requestJson<{ item: CivitaiShowcaseScheduleRecord }>(
      `/api/civitai/showcase/schedules/${encodeURIComponent(String(id))}/run`,
      { method: 'POST' }
    ),

  deleteCivitaiShowcaseSchedule: (id: number) =>
    requestJson<{ deleted: boolean }>(
      `/api/civitai/showcase/schedules/${encodeURIComponent(String(id))}`,
      { method: 'DELETE' }
    ),

  ...civitaiCampaignsApi,
  ...civitaiPromoteApi,
};
