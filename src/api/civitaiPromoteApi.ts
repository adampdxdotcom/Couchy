import type {
  CivitaiPromoteBatchJob,
  CivitaiPromoteBatchStartRequest,
  CivitaiPromotePoolResponse,
} from '../shared/civitaiPromoteTypes.ts';
import { requestJson } from './http.ts';

/**
 * Frontend API client for Civitai Batch Promote Model (Drip Scheduler) endpoints.
 */
export const civitaiPromoteApi = {
  getCivitaiPromotePool: (params?: {
    modelVersionId?: number | null;
    civitaiModelId?: string | null;
    minRating?: number;
    unsharedOnly?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.modelVersionId && params.modelVersionId > 0) {
      qs.set('modelVersionId', String(params.modelVersionId));
    }
    if (params?.civitaiModelId) {
      qs.set('civitaiModelId', params.civitaiModelId);
    }
    if (params?.minRating !== undefined) {
      qs.set('minRating', String(params.minRating));
    }
    if (params?.unsharedOnly !== undefined) {
      qs.set('unsharedOnly', params.unsharedOnly ? '1' : '0');
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<CivitaiPromotePoolResponse>(`/api/civitai/promote/pool${suffix}`);
  },

  listCivitaiPromoteJobs: () =>
    requestJson<{ activeJob: CivitaiPromoteBatchJob | null; jobs: CivitaiPromoteBatchJob[] }>(
      '/api/civitai/promote/jobs'
    ),

  getCivitaiPromoteJob: (jobId: string) =>
    requestJson<{ job: CivitaiPromoteBatchJob }>(
      `/api/civitai/promote/jobs/${encodeURIComponent(jobId)}`
    ),

  startCivitaiPromoteJob: (payload: CivitaiPromoteBatchStartRequest) =>
    requestJson<{ job: CivitaiPromoteBatchJob }>('/api/civitai/promote/jobs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  cancelCivitaiPromoteJob: (jobId: string) =>
    requestJson<{ job: CivitaiPromoteBatchJob }>(
      `/api/civitai/promote/jobs/${encodeURIComponent(jobId)}/cancel`,
      { method: 'POST' }
    ),
};
