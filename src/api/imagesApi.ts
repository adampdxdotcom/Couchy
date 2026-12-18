import type {
  GalleryFilterState,
  ImageRecord,
  SavedSearchPreset,
  VisualTagItem,
} from '../shared/types.ts';
import type {
  CivitaiPostDeleteResponse,
  CivitaiPostEditDetailsResponse,
  CivitaiPostEditSaveRequest,
  CivitaiPostEditSaveResponse,
  CivitaiPostPublishRequest,
  CivitaiPostPublishResponse,
  CivitaiShareBatchCheckResponse,
  CivitaiShareDraftRequest,
  CivitaiShareDraftResponse,
  CivitaiShareEligibilityResponse,
  CivitaiUnseenActivityItem,
} from '../shared/apiTypes.ts';
import { requestJson } from './http.ts';

/**
 * Gallery queries, image annotations, collections/tags, exports, upscaling, and Civitai image sharing.
 */
export const imagesApi = {
  // Organization Metadata (Tags, Collections, Saved Searches)
  getOrganizationMeta: () =>
    requestJson<{
      tags: { id: number; name: string; color: string; imageCount: number }[];
      collections: { id: number; name: string; description: string; imageCount: number }[];
      checkpoints: string[];
      savedSearches: SavedSearchPreset[];
    }>('/api/organization/meta'),

  createCollection: (name: string, description = '') =>
    requestJson<{ id: number; name: string }>('/api/organization/collections', {
      method: 'POST',
      body: JSON.stringify({ name, description }),
    }),

  renameCollection: (id: number, name: string) =>
    requestJson<{ id: number; name: string }>(`/api/organization/collections/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),

  deleteCollection: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/organization/collections/${id}`, { method: 'DELETE' }),

  createTag: (name: string, color = '#6366f1') =>
    requestJson<{ id: number; name: string }>('/api/organization/tags', {
      method: 'POST',
      body: JSON.stringify({ name, color }),
    }),

  saveSearchPreset: (name: string, queryString: string, filterJson: Partial<GalleryFilterState>) =>
    requestJson<{ ok: boolean }>('/api/organization/saved-searches', {
      method: 'POST',
      body: JSON.stringify({ name, queryString, filterJson }),
    }),

  deleteSearchPreset: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/organization/saved-searches/${id}`, { method: 'DELETE' }),

  // Gallery Queries & Single-Image Hydration
  queryImages: (
    filters: Partial<GalleryFilterState> & { page?: number; pageSize?: number },
    options?: { signal?: AbortSignal }
  ) =>
    requestJson<{
      items: ImageRecord[];
      total: number;
      page?: number;
      pageSize?: number;
      totalPages?: number;
    }>('/api/images/query', {
      method: 'POST',
      body: JSON.stringify(filters),
      signal: options?.signal,
    }),

  getImageDetail: (id: number, seriesId?: number | null) =>
    requestJson<{
      image: ImageRecord;
      rawMetadata: Record<string, string>;
      visualWorkflowJson: string | null;
      apiWorkflowJson: string | null;
    }>(`/api/images/${id}${seriesId ? `?seriesId=${seriesId}` : ''}`),

  // Civitai Image Sharing & Activity Notifications
  getImageCivitaiShareStatus: (id: number, seriesId?: number | null, refresh = false) => {
    const params = new URLSearchParams();
    if (seriesId) params.set('seriesId', String(seriesId));
    if (refresh) params.set('refresh', '1');
    const qs = params.toString();
    return requestJson<CivitaiShareEligibilityResponse>(
      `/api/images/${id}/civitai-share${qs ? `?${qs}` : ''}`
    );
  },

  shareImageCivitaiDraft: (id: number, payload: CivitaiShareDraftRequest) =>
    requestJson<CivitaiShareDraftResponse>(`/api/images/${id}/civitai-share`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  checkCivitaiShareBatch: (imageIds: number[], options?: { signal?: AbortSignal }) =>
    requestJson<CivitaiShareBatchCheckResponse>('/api/images/civitai-share/check-batch', {
      method: 'POST',
      body: JSON.stringify({ imageIds }),
      signal: options?.signal,
    }),

  publishOrScheduleCivitaiPost: (postId: number, payload: CivitaiPostPublishRequest) =>
    requestJson<CivitaiPostPublishResponse>(
      `/api/images/civitai-posts/${encodeURIComponent(String(postId))}/publish`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  getCivitaiPostEditDetails: (postId: number) =>
    requestJson<CivitaiPostEditDetailsResponse>(
      `/api/images/civitai-posts/${encodeURIComponent(String(postId))}/edit`
    ),

  updateCivitaiPostEdit: (postId: number, payload: CivitaiPostEditSaveRequest) =>
    requestJson<CivitaiPostEditSaveResponse>(
      `/api/images/civitai-posts/${encodeURIComponent(String(postId))}/edit`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  deleteCivitaiPost: (postId: number) =>
    requestJson<CivitaiPostDeleteResponse>(
      `/api/images/civitai-posts/${encodeURIComponent(String(postId))}`,
      {
        method: 'DELETE',
      }
    ),

  markImageCivitaiShareSeen: (id: number) =>
    requestJson<{ ok: boolean; updated: boolean }>(`/api/images/${id}/civitai-share/seen`, {
      method: 'POST',
    }),

  getUnseenCivitaiActivity: () =>
    requestJson<{
      items: CivitaiUnseenActivityItem[];
    }>('/api/images/civitai-share/unseen'),

  markAllCivitaiShareSeen: () =>
    requestJson<{ ok: boolean; updatedCount: number }>('/api/images/civitai-share/seen-all', {
      method: 'POST',
    }),

  markCivitaiAccountPostSeen: (postId: number) =>
    requestJson<{ ok: boolean; updated: boolean }>(
      `/api/images/civitai-share/account-posts/${encodeURIComponent(String(postId))}/seen`,
      {
        method: 'POST',
      }
    ),

  // Annotations, Bulk Actions, Visual Tags & Upscaling
  updateImageAnnotations: (
    id: number,
    payload: {
      rating?: number;
      isFavorite?: boolean;
      isRejected?: boolean;
      isArchived?: boolean;
      notes?: string;
      seriesId?: number | null;
    }
  ) =>
    requestJson<{ ok: boolean }>(`/api/images/${id}/annotations`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  bulkUpdateImages: (payload: {
    imageIds: number[];
    rating?: number;
    isFavorite?: boolean;
    isRejected?: boolean;
    isArchived?: boolean;
    addTagName?: string;
    removeTagId?: number;
    addCollectionId?: number;
    removeCollectionId?: number;
    addCharacterId?: number;
    appearanceLabel?: string;
  }) =>
    requestJson<{ ok: boolean; count: number }>('/api/images/bulk', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  rescanImageVisualTags: (imageId: number) =>
    requestJson<{ ok: boolean; visualTags: VisualTagItem[] }>(
      `/api/images/${imageId}/visual-tags/rescan`,
      { method: 'POST' }
    ),

  removeImageVisualTag: (imageId: number, tag: string) =>
    requestJson<{ ok: boolean; visualTags: VisualTagItem[] }>(
      `/api/images/${imageId}/visual-tags/${encodeURIComponent(tag)}`,
      { method: 'DELETE' }
    ),

  upscaleImage: (imageId: number, targetMegapixels: number) =>
    requestJson<{
      ok: boolean;
      promptId: string;
      targetMegapixels: number;
      sourceFilename: string;
    }>(`/api/images/${imageId}/upscale`, {
      method: 'POST',
      body: JSON.stringify({ targetMegapixels }),
    }),

  exportImagesZip: async (params: {
    imageIds?: number[];
    filters?: Partial<GalleryFilterState>;
    archiveName?: string;
  }) => {
    const res = await fetch('/api/images/export-zip', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'Couchy',
      },
      body: JSON.stringify(params),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'ZIP export failed' }));
      if (res.status === 401 && err?.code === 'AUTH_REQUIRED' && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('couchy:auth-required'));
      }
      throw new Error(err.error || 'ZIP export failed');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${params.archiveName || 'couchy-export'}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
