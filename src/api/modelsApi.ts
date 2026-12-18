import type {
  CharacterDownloadAutomation,
  ExternalModelFileOption,
  ExternalModelSearchResult,
  LoraCategory,
  LoraExplorerItem,
  LoraMentionAutomation,
  LoraPreset,
  LoraPresetPayload,
  ModelInventoryItem,
  WorkflowLibraryItem,
} from '../shared/types.ts';
import type {
  CivitaiCommentRecord,
  CivitaiModelStatsSummary,
  CivitaiMyUploadModelItem,
  DownloadJobRecord,
  ModelImpactReport,
  WorkflowDetailRecord,
} from '../shared/apiTypes.ts';
import { requestJson } from './http.ts';

/**
 * LoRAs, base model inventory, presets, external search/downloads, and workflow library endpoints.
 */
export const modelsApi = {
  // LoRA Explorer & Config
  listLoras: (opts?: { mode?: 'compact' | 'full' }) =>
    requestJson<{ items: LoraExplorerItem[] }>(
      opts?.mode === 'compact' ? '/api/loras?mode=compact' : '/api/loras'
    ),

  suggestLoraTriggerWord: (filename: string) =>
    requestJson<{ triggerWord: string; source: 'stored' | 'header' | 'filename' | 'none' }>(
      `/api/loras/suggest-trigger?filename=${encodeURIComponent(filename)}`
    ),

  classifyLora: (loraName: string, loraCategory: LoraCategory, userNotes?: string) =>
    requestJson<{ ok: boolean; items: LoraExplorerItem[] }>('/api/loras/classify', {
      method: 'PATCH',
      body: JSON.stringify({ loraName, loraCategory, userNotes }),
    }),

  updateLoraVisibility: (
    loraName: string,
    isHidden: boolean,
    options?: { deleteDownloadedFile?: boolean }
  ) =>
    requestJson<{
      ok: boolean;
      deletedFile?: boolean;
      freedBytes?: number;
      stillInstalledInComfy?: boolean;
      items: LoraExplorerItem[];
    }>('/api/loras/visibility', {
      method: 'PATCH',
      body: JSON.stringify({
        loraName,
        isHidden,
        ...(options?.deleteDownloadedFile ? { deleteDownloadedFile: true } : {}),
      }),
    }),

  redownloadLora: (loraName: string) =>
    requestJson<{
      ok: boolean;
      queuedCount: number;
      jobs: DownloadJobRecord[];
      items: LoraExplorerItem[];
    }>('/api/loras/redownload', {
      method: 'POST',
      body: JSON.stringify({ loraName }),
    }),

  updateLoraMentionConfig: (payload: {
    loraName: string;
    name?: string;
    mentionEnabled?: boolean;
    nickname?: string | null;
    defaultModelStrength?: number;
    defaultClipStrength?: number;
    triggerWord?: string | null;
    llmDescription?: string | null;
  }) =>
    requestJson<{ ok: boolean; items: LoraExplorerItem[] }>('/api/loras/mention-config', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  // Base Models & LoRA Presets
  listModelInventory: (opts?: { mode?: 'compact' | 'full' }) =>
    requestJson<{ items: ModelInventoryItem[] }>(
      opts?.mode === 'compact' ? '/api/models/inventory?mode=compact' : '/api/models/inventory'
    ),

  listPresets: () => requestJson<{ items: LoraPreset[] }>('/api/presets'),

  createPreset: (payload: LoraPresetPayload) =>
    requestJson<{ preset: LoraPreset; items: LoraPreset[] }>('/api/presets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updatePreset: (id: number, payload: LoraPresetPayload) =>
    requestJson<{ preset: LoraPreset; items: LoraPreset[] }>(`/api/presets/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deletePreset: (id: number) =>
    requestJson<{ ok: boolean; items: LoraPreset[] }>(`/api/presets/${id}`, {
      method: 'DELETE',
    }),

  updateModelVisibility: (modelId: number, isHidden: boolean) =>
    requestJson<{ ok: boolean; items: ModelInventoryItem[] }>(`/api/models/${modelId}/visibility`, {
      method: 'PATCH',
      body: JSON.stringify({ isHidden }),
    }),

  updateModelConfig: (
    modelId: number,
    payload: {
      name?: string;
      mentionEnabled?: boolean;
      nickname?: string | null;
      llmDescription?: string | null;
      userNotes?: string | null;
    }
  ) =>
    requestJson<{ ok: boolean; items: ModelInventoryItem[] }>(`/api/models/${modelId}/config`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  syncModelInventory: () =>
    requestJson<{ items: ModelInventoryItem[] }>('/api/models/sync', { method: 'POST' }),

  // Civitai & HuggingFace Enrichment / Linking
  fetchModelFromCivitai: (modelId: number) =>
    requestJson<{
      ok: boolean;
      provider?: 'civitai' | 'huggingface';
      hfRepoId?: string | null;
      filledTriggerWord: boolean;
      filledDefaultStrength: boolean;
      civitaiUrl: string | null;
      baseModel: string | null;
      recommendedWeight: number | null;
      previewCount: number;
    }>(`/api/models/${modelId}/civitai-fetch`, { method: 'POST' }),

  healCivitaiLinks: () =>
    requestJson<{
      ok: boolean;
      checked: number;
      healed: number;
      redCount: number;
    }>('/api/models/civitai-heal', { method: 'POST' }),

  listMyCivitaiUploads: (refresh = false) =>
    requestJson<{
      username: string | null;
      hasCivitaiKey: boolean;
      items: CivitaiMyUploadModelItem[];
    }>(`/api/models/civitai-uploads${refresh ? '?refresh=1' : ''}`),

  linkModelToCivitai: (
    modelId: number,
    payload: {
      input?: string;
      versionId?: string;
      modelId?: string;
      domain?: 'civitai.com' | 'civitai.red';
    }
  ) =>
    requestJson<{
      ok: boolean;
      civitaiUrl: string | null;
      civitaiId: string | null;
      civitaiVersionId: string | null;
      baseModel: string | null;
      creatorUsername: string | null;
      isOwnUpload: boolean;
      stats: CivitaiModelStatsSummary | null;
      filledTriggerWord: boolean;
      filledDefaultStrength: boolean;
    }>(`/api/models/${modelId}/civitai-link`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  refreshModelCivitaiStats: (modelId: number) =>
    requestJson<{
      ok: boolean;
      checkedModels: number;
      stats: CivitaiModelStatsSummary | null;
      comments: CivitaiCommentRecord[];
      creatorUsername: string | null;
      isOwnUpload: boolean;
      syncedAt: string | null;
    }>(`/api/models/${modelId}/civitai-stats-refresh`, { method: 'POST' }),

  getModelImpact: (name: string) =>
    requestJson<ModelImpactReport>(`/api/models/${encodeURIComponent(name)}/impact`),

  // External Search & Downloads
  searchModels: (q: string, type = '') =>
    requestJson<{ items: ExternalModelSearchResult[]; notice?: string | null }>(
      `/api/models/search?q=${encodeURIComponent(q)}&type=${encodeURIComponent(type)}`
    ),

  searchCivitai: (q: string, type = '') =>
    requestJson<{ items: ExternalModelSearchResult[] }>(
      `/api/models/search/civitai?q=${encodeURIComponent(q)}&type=${encodeURIComponent(type)}`
    ),

  searchHuggingFace: (q: string) =>
    requestJson<{ items: ExternalModelSearchResult[] }>(
      `/api/models/search/huggingface?q=${encodeURIComponent(q)}`
    ),

  listHuggingFaceRepoFiles: (repo: string) =>
    requestJson<{
      repoId: string;
      tags: string[];
      downloads: number;
      files: ExternalModelFileOption[];
    }>(`/api/models/huggingface/files?repo=${encodeURIComponent(repo)}`),

  resolveModelUrl: (url: string) =>
    requestJson<{ item: ExternalModelSearchResult }>('/api/models/resolve-url', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  startModelDownload: (payload: {
    provider: 'civitai' | 'huggingface' | 'direct';
    modelName: string;
    filename: string;
    modelType: string;
    sourceUrl: string;
    expectedHash?: string | null;
    subfolder?: string;
    allowOverwrite?: boolean;
    userConfirmed: boolean;
    hfRepoId?: string | null;
    civitaiMeta?: Record<string, unknown> | null;
    loraCategory?: LoraCategory | null;
    characterAutomation?: CharacterDownloadAutomation | null;
    mentionAutomation?: LoraMentionAutomation | null;
    scheduledFor?: string | null;
  }) =>
    requestJson<{ job: DownloadJobRecord }>('/api/downloads/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runScheduledDownloadNow: (id: number) =>
    requestJson<{ job: DownloadJobRecord }>(`/api/downloads/${id}/run-now`, { method: 'POST' }),

  rescheduleFailedDownload: (id: number, scheduledFor?: string | null) =>
    requestJson<{ job: DownloadJobRecord }>(`/api/downloads/${id}/reschedule`, {
      method: 'POST',
      body: JSON.stringify({ scheduledFor: scheduledFor || null }),
    }),

  cancelScheduledDownload: (id: number) =>
    requestJson<{ ok: boolean; deletedId: number }>(`/api/downloads/${id}`, {
      method: 'DELETE',
    }),

  cancelDownload: (id: number) =>
    requestJson<{ ok: boolean; deletedId: number }>(`/api/downloads/${id}`, {
      method: 'DELETE',
    }),

  cancelAllDownloads: () =>
    requestJson<{ ok: boolean; cancelledCount: number }>('/api/downloads/cancel-all', {
      method: 'POST',
    }),

  listDownloads: () =>
    requestJson<{ items: DownloadJobRecord[]; missingCount?: number }>('/api/downloads'),

  redownloadMissingModels: (payload?: { jobId?: number | null; filename?: string | null }) =>
    requestJson<{
      queuedCount: number;
      jobs: DownloadJobRecord[];
      missingCount: number;
    }>('/api/downloads/redownload-missing', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  // Workflow Library
  listWorkflows: (opts?: { scope?: 'saved' | 'all' }) =>
    requestJson<{ items: WorkflowLibraryItem[] }>(
      opts?.scope === 'saved' ? '/api/workflows?scope=saved' : '/api/workflows'
    ),

  getWorkflow: (id: number) =>
    requestJson<{ workflow: WorkflowDetailRecord }>(`/api/workflows/${id}`),

  saveWorkflow: (payload: {
    id?: number;
    name: string;
    description?: string;
    visualWorkflowJson?: string | null;
    apiWorkflowJson?: string | null;
    isDefault?: boolean;
  }) =>
    requestJson<{ workflow: WorkflowDetailRecord }>('/api/workflows', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  setDefaultWorkflow: (id: number) =>
    requestJson<{ ok: boolean; workflow: WorkflowDetailRecord }>(
      `/api/workflows/${id}/set-default`,
      {
        method: 'POST',
      }
    ),
};
