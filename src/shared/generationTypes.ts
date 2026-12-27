import type { PortraitCrop } from './characterTypes.ts';

/**
 * Prompt templates, ComfyUI generation batches/live status, LLM chat/agent, and import types.
 */

export type AspectRatioPreset = '1:1' | '3:4' | '4:3' | '16:9' | '9:16' | '2:3' | '3:2';

export interface PromptTemplate {
  id: number;
  name: string;
  positiveTemplate: string;
  negativeTemplate: string;
  isDefault: boolean;
  category: string;
  createdAt: string;
  updatedAt: string;
}

export interface GenerationLoraSelection {
  loraName: string;
  modelStrength: number;
  clipStrength: number;
  triggerWord?: string;
  appearanceLabel?: string;
  nickname?: string;
  showPill?: boolean;
  isCharacterPill?: boolean;
  portraitThumbnailUrl?: string | null;
  portraitCrop?: PortraitCrop | null;
}

/** Character profile context passed to Local LLM conversation and batch expansion services. */
export interface LlmCharacterContextInput {
  name: string;
  description?: string;
  physicalDescription?: string;
  triggerWord?: string;
}

export interface GenerationItemRecord {
  id: number;
  batchId: number;
  itemIndex: number;
  prompt: string;
  negativePrompt: string;
  seed: string;
  comfyuiPromptId: string | null;
  status: 'pending' | 'submitted' | 'completed' | 'failed' | 'cancelled';
  errorMessage: string | null;
  outputImageId: number | null;
  outputThumbnailUrl?: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface GenerationBatchRecord {
  id: number;
  characterId: number | null;
  characterIds?: number[];
  characterName: string | null;
  workflowId: number | null;
  workflowName: string | null;
  themeTitle: string | null;
  mode: 'single' | 'theme_set';
  totalCount: number;
  aspectRatio: string;
  megapixels: number;
  width: number;
  height: number;
  checkpointName?: string | null;
  loraCount?: number;
  tags?: string[];
  createdAt: string;
  items: GenerationItemRecord[];
}

export interface QueuedGhostCardItem {
  itemId: number;
  batchId: number;
  itemIndex: number;
  comfyuiPromptId: string | null;
  prompt: string;
  state: 'queued' | 'generating' | 'indexing';
  progressPercent: number | null;
  width: number;
  height: number;
  checkpointName: string | null;
  workflowName: string | null;
  loraCount: number;
  loraNames?: string[];
  characterId: number | null;
  characterIds?: number[];
  characterName: string | null;
  outputImageId: number | null;
  targetSeriesId?: number | null;
  targetImageId?: number | null;
  isBranchSplit?: boolean;
  batchTotalCount?: number | null;
  batchCurrentNumber?: number | null;
  createdAt: string;
}

export interface LmStudioGuidingTemplate {
  id: number;
  name: string;
  systemPrompt: string;
  userPromptTemplate: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface QuickGenChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  proposedPrompt?: string | null;
  proposalKind?: 'prompt' | 'concept';
  expandedPrompts?: string[];
  selectedLoras?: string[];
  excludedLoras?: string[];
  submitted?: boolean;
  /** Informational UI-only entry (e.g. Inspector settings/stats change) omitted from LLM Agent context. */
  excludeFromAgent?: boolean;
}

export interface LmStudioStatus {
  online: boolean;
  baseUrl: string;
  selectedModel: string;
  followLoadedModel: boolean;
  loadedModels: string[];
  detectedProvider?: 'lmstudio' | 'ollama' | 'openai_single' | 'openai_multi';
  systemPrompt: string;
  conversationSystemPrompt: string;
  defaultConversationSystemPrompt?: string;
  batchExpansionPrompt: string;
  defaultBatchExpansionPrompt?: string;
  availableModels: string[];
  guidingTemplates: LmStudioGuidingTemplate[];
  apiKeyConfigured?: boolean;
  error: string | null;
}

export interface ComfyUiExecutionErrorNotice {
  id: string;
  promptId: string | null;
  message: string;
  timestamp: number;
  recovery?: {
    prompt: string;
    characterId: number | null;
    characterIds?: number[];
    aspectRatio: string;
    megapixels: number;
    seriesId: number | null;
    branchFromImageId: number | null;
    chatMessages: QuickGenChatMessage[];
  } | null;
}

export interface LmStudioLiveStatusSummary {
  online: boolean;
  selectedModel: string;
  baseUrl: string;
}

export interface ComfyUiLiveStatus {
  online: boolean;
  runningCount: number;
  queuedCount: number;
  progressPercent: number | null;
  step: number | null;
  maxSteps: number | null;
  currentNode: string | null;
  currentJobIndex?: number | null;
  totalRunJobs?: number | null;
  lastIndexedAt?: number;
  workspaceVersion?: number;
  ghostItems?: QueuedGhostCardItem[];
  queueItems?: QueuedGhostCardItem[];
  lastError?: ComfyUiExecutionErrorNotice | null;
  lmStudioStatus?: LmStudioLiveStatusSummary | null;
}

export interface AppToastMessage {
  id: string;
  text: string;
  type: 'info' | 'success' | 'warning' | 'error';
  createdAt: string;
}

export interface CivitaiImageImportResult {
  sourceUrl: string;
  civitaiDomain: 'civitai.com' | 'civitai.red';
  imageId: number;
  prompt: string;
  negativePrompt: string;
  aspectRatio: string | null;
  checkpointName: string | null;
  loras: Array<{
    loraName: string;
    modelStrength: number;
    clipStrength: number;
    triggerWord?: string;
    nickname?: string;
  }>;
  skippedLoras: string[];
  skippedCheckpoint: string | null;
  sourceBaseModel: string | null;
  hasPromptMetadata: boolean;
  inspirationFilename?: string | null;
}
