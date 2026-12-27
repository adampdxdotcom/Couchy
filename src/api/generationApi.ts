import type {
  CivitaiImageImportResult,
  ComfyUiLiveStatus,
  GenerationBatchRecord,
  GenerationLoraSelection,
  LlmCharacterContextInput,
  LmStudioGuidingTemplate,
  LmStudioStatus,
  PromptTemplate,
  QuickGenChatMessage,
  ReproductionValidationResult,
} from '../shared/types.ts';
import type { ComfyUiTestResponse, ReproductionJobRecord } from '../shared/apiTypes.ts';
import { requestJson } from './http.ts';

/**
 * ComfyUI connection/live status, reproduction, Quick Gen, LLM chat/prompts, and batch dispatch.
 */
export const generationApi = {
  // ComfyUI Live Status & Reproduction
  testComfyUi: (baseUrl?: string) =>
    requestJson<ComfyUiTestResponse>('/api/comfyui/test', {
      method: 'POST',
      body: JSON.stringify({ baseUrl }),
    }),

  getComfyUiLiveStatus: () => requestJson<ComfyUiLiveStatus>('/api/comfyui/live-status'),

  cancelComfyUiJob: (payload: {
    itemId?: number | null;
    batchId?: number | null;
    comfyuiPromptId?: string | null;
    scope?: 'item' | 'batch';
  }) =>
    requestJson<{
      ok: boolean;
      kind: 'item' | 'batch' | 'reproduction' | 'queue_item';
      cancelledItems: number;
      cancelledPrompts: string[];
      interrupted: boolean;
    }>('/api/comfyui/cancel', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  cancelAllComfyUiJobs: () =>
    requestJson<{
      ok: boolean;
      cancelledItems: number;
      cancelledPrompts: string[];
      interrupted: boolean;
    }>('/api/comfyui/cancel-all', {
      method: 'POST',
    }),

  validateReproduction: (payload: { imageId?: number; workflowId?: number }) =>
    requestJson<ReproductionValidationResult>('/api/reproduce/validate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  submitReproduction: (payload: {
    imageId?: number;
    workflowId?: number;
    positivePrompt?: string;
    loras?: Array<{ loraName: string; modelStrength: number; clipStrength?: number }>;
    generationParams?: {
      checkpointName?: string | null;
      vaeName?: string | null;
      seed?: string | number | null;
      steps?: number | null;
      cfg?: number | null;
      sampler?: string | null;
      scheduler?: string | null;
      denoise?: number | null;
      batchSize?: number | null;
      aspectRatio?: string | null;
    };
  }) =>
    requestJson<{ job: ReproductionJobRecord }>('/api/reproduce/submit', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listReproductionJobs: () => requestJson<{ items: ReproductionJobRecord[] }>('/api/reproduce/jobs'),

  // Prompt & Local LLM Guiding Templates
  listPromptTemplates: () =>
    requestJson<{ items: PromptTemplate[] }>('/api/generation/templates'),

  savePromptTemplate: (payload: {
    id?: number;
    name: string;
    positiveTemplate: string;
    negativeTemplate?: string;
    isDefault?: boolean;
    category?: string;
  }) =>
    requestJson<{ template: PromptTemplate; items: PromptTemplate[] }>(
      '/api/generation/templates',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  deletePromptTemplate: (id: number) =>
    requestJson<{ ok: boolean; items: PromptTemplate[] }>(
      `/api/generation/templates/${id}`,
      { method: 'DELETE' }
    ),

  getLmStudioStatus: (baseUrl?: string, options?: { forceRefresh?: boolean }) => {
    const params = new URLSearchParams();
    if (baseUrl) params.set('baseUrl', baseUrl);
    if (options?.forceRefresh) params.set('refresh', '1');
    const qs = params.toString();
    return requestJson<LmStudioStatus>(`/api/generation/lmstudio/status${qs ? `?${qs}` : ''}`);
  },

  updateLmStudioConfig: (payload: {
    baseUrl?: string;
    selectedModel?: string;
    followLoadedModel?: boolean;
    systemPrompt?: string;
    conversationSystemPrompt?: string;
    batchExpansionPrompt?: string;
  }) =>
    requestJson<LmStudioStatus>('/api/generation/lmstudio/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listLmStudioGuidingTemplates: () =>
    requestJson<{ items: LmStudioGuidingTemplate[] }>('/api/generation/lmstudio/templates'),

  saveLmStudioGuidingTemplate: (payload: {
    id?: number;
    name: string;
    systemPrompt: string;
    userPromptTemplate: string;
    isDefault?: boolean;
  }) =>
    requestJson<{ template: LmStudioGuidingTemplate; items: LmStudioGuidingTemplate[] }>(
      '/api/generation/lmstudio/templates',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  deleteLmStudioGuidingTemplate: (id: number) =>
    requestJson<{ ok: boolean; items: LmStudioGuidingTemplate[] }>(
      `/api/generation/lmstudio/templates/${id}`,
      { method: 'DELETE' }
    ),

  // Agent Expansion, Quick Gen Chat, Interrogation & Batch Dispatch
  generateSetPromptsWithAgent: (payload: {
    characters?: LlmCharacterContextInput[];
    characterName: string;
    characterDescription?: string;
    characterPhysicalDescription?: string;
    loraNames: string[];
    theme: string;
    count: number;
    basePromptTemplate: string;
    guidingTemplateId?: number;
    expansionDirective?: string;
    modelOverride?: string;
    baseUrlOverride?: string;
    chatMessages?: Array<{ role: string; content: string }>;
  }) =>
    requestJson<{
      prompts: string[];
      usedLmStudio: boolean;
      modelUsed: string;
      guidingTemplateName: string;
      sentSystemPrompt: string;
      sentUserPrompt: string;
      warning?: string;
    }>('/api/generation/lmstudio/generate-prompts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  submitAgentBatch: (payload: {
    characterId?: number | null;
    characterIds?: number[];
    characters?: LlmCharacterContextInput[];
    characterName?: string;
    characterDescription?: string;
    characterPhysicalDescription?: string;
    workflowId: number;
    theme: string;
    count: number;
    aspectRatio: string;
    megapixels?: number;
    steps?: number;
    triggerWord?: string;
    negativePrompt?: string;
    loras: GenerationLoraSelection[];
    checkpointName?: string;
    seriesId?: number | null;
    branchFromImageId?: number | null;
    inspirationFilename?: string | null;
    inspirationSourceUrl?: string | null;
    inspirationSourceImageId?: number | null;
    chatMessages?: Array<{ role: string; content: string }>;
    chatSnapshot?: QuickGenChatMessage[];
    tags?: string[];
  }) =>
    requestJson<{
      batch: GenerationBatchRecord;
      batches: GenerationBatchRecord[];
      totalCount: number;
      usedLmStudio: boolean;
    }>('/api/generation/lmstudio/submit-agent-batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  chatQuickGenPrompt: (payload: {
    messages: Array<{
      role: 'user' | 'assistant';
      content: string;
      proposedPrompt?: string | null;
      proposalKind?: 'prompt' | 'concept';
    }>;
    characters?: LlmCharacterContextInput[];
    characterName?: string;
    characterDescription?: string;
    characterPhysicalDescription?: string;
    loraNames?: string[];
    excludedLoras?: string[];
    activePresetName?: string;
    batchCount?: number;
  }) =>
    requestJson<{
      reply: string;
      proposedPrompt: string | null;
      proposalKind?: 'prompt' | 'concept';
      selectedLoras?: string[];
      selectedPreset?: { id: number; name: string; nickname: string } | null;
      modelUsed: string;
    }>('/api/generation/lmstudio/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  interrogateImage: (payload: {
    imageBase64DataUrl: string;
    characterName?: string;
    characterNames?: string[];
    userHint?: string;
  }) =>
    requestJson<{
      prompt: string;
      pipelineUsed: 'vision' | 'wd14_text';
      tags: string[];
      modelUsed: string;
      savedFilename?: string | null;
    }>('/api/generation/interrogate-image', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  importCivitaiImageUrl: (url: string) =>
    requestJson<CivitaiImageImportResult>('/api/generation/civitai-image', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  listGenerationBatches: () =>
    requestJson<{ items: GenerationBatchRecord[] }>('/api/generation/batches'),

  submitGenerationBatch: (payload: {
    characterId?: number | null;
    characterIds?: number[];
    workflowId: number;
    mode: 'single' | 'theme_set';
    themeTitle?: string;
    aspectRatio: string;
    megapixels?: number;
    steps?: number;
    prompts: string[];
    triggerWord?: string;
    negativePrompt: string;
    loras: GenerationLoraSelection[];
    checkpointName?: string;
    baseSeed?: number;
    seriesId?: number | null;
    branchFromImageId?: number | null;
    inspirationFilename?: string | null;
    inspirationSourceUrl?: string | null;
    inspirationSourceImageId?: number | null;
    chatSnapshot?: QuickGenChatMessage[];
    tags?: string[];
  }) =>
    requestJson<{ batch: GenerationBatchRecord; batches: GenerationBatchRecord[] }>(
      '/api/generation/submit-batch',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  triggerRandomRoll: (payload?: {
    characterId?: number | null;
    characterIds?: number[];
    count?: number;
  }) => {
    const bodyPayload: { characterId?: number; characterIds?: number[]; count?: number } = {};
    if (payload?.characterId) bodyPayload.characterId = payload.characterId;
    if (payload?.characterIds && payload.characterIds.length > 0) {
      bodyPayload.characterIds = payload.characterIds;
    }
    if (payload?.count && payload.count > 1) bodyPayload.count = payload.count;
    return requestJson<{
      batch: GenerationBatchRecord;
      batches: GenerationBatchRecord[];
      rollSummary: {
        characterId: number;
        characterIds?: number[];
        characterName: string;
        checkpointName: string | null;
        loraNames: string[];
        tags: string[];
        aspectRatio: string;
        usedLmStudio: boolean;
        prompt: string;
        totalCount?: number;
      };
    }>('/api/generation/random-roll', {
      method: 'POST',
      body: JSON.stringify(bodyPayload),
    });
  },
};
