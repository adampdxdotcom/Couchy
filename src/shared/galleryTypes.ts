import type { CivitaiShareFilterMode, CivitaiShareSummary } from './apiTypes.ts';
import type { QuickGenChatMessage } from './generationTypes.ts';

/**
 * Core domain enums, gallery image records, series stacks, and gallery filter types.
 */

export type DependencyStatus = 'exact_match' | 'available' | 'incomplete' | 'unknown';

export type ProvenanceSource =
  | 'embedded_api'
  | 'visual_workflow'
  | 'a1111_parameters'
  | 'inferred_inventory'
  | 'unverified';

export type LoraCategory =
  | 'character'
  | 'style'
  | 'clothing'
  | 'concept'
  | 'pose'
  | 'object'
  | 'other'
  | 'unclassified';

export type ModelType =
  | 'checkpoint'
  | 'lora'
  | 'vae'
  | 'controlnet'
  | 'upscaler'
  | 'embedding'
  | 'clip'
  | 'diffusion'
  | 'other';

export type CharacterAssociationStatus = 'confirmed' | 'suggested' | 'rejected';

export type CharacterSuggestionSource =
  | 'manual'
  | 'bulk'
  | 'lora_match'
  | 'prompt_alias'
  | 'workflow_match';

export interface ImageLoraRecord {
  id: number;
  imageId: number;
  modelId: number | null;
  loraName: string;
  loraPath: string | null;
  loraHash: string | null;
  modelStrength: number;
  clipStrength: number;
  nodeId: string | null;
  nodeType: string | null;
  provenance: ProvenanceSource;
  loraCategory?: LoraCategory;
  displayName?: string | null;
  nickname?: string | null;
  isInstalled?: boolean;
  isDownloadedPendingImport?: boolean;
}

export interface ImageModelDependency {
  id: number;
  imageId: number;
  modelId: number | null;
  modelName: string;
  modelType: ModelType;
  modelHash: string | null;
  nodeId: string | null;
  nodeType: string | null;
  provenance: ProvenanceSource;
  status: 'exact_match' | 'available' | 'missing' | 'unknown';
}

export interface ImageCharacterLink {
  id: number;
  characterId: number;
  characterName: string;
  status: CharacterAssociationStatus;
  source: CharacterSuggestionSource;
  confidence: number;
  matchReason: string | null;
  appearanceLabel: string | null;
}

export interface ImageTagItem {
  id: number;
  name: string;
  color: string;
}

export interface VisualTagItem {
  tag: string;
  confidence: number;
}

export interface ImageCollectionItem {
  id: number;
  name: string;
}

export type ImageSeriesKind = 'iterative' | 'multi_shot';

export interface ImageSeriesItem {
  seriesId: number;
  imageId: number;
  stepOrder: number;
  filename: string;
  thumbnailUrl: string;
  originalUrl: string;
  width: number;
  height: number;
  isFavorite: boolean;
  rating: number;
  createdAt: string;
  hasChat?: boolean;
  chatSnapshot: QuickGenChatMessage[];
  isUploadedReference?: boolean;
  inspirationSourceUrl?: string | null;
  isRejected?: boolean;
  isArchived?: boolean;
}

export interface ImageRecord {
  id: number;
  contentHash: string;
  relativePath: string;
  filename: string;
  fileSize: number;
  width: number;
  height: number;
  format: string;
  createdAt: string;
  fileMtime: string;
  isMissing: boolean;
  isUploadedReference?: boolean;
  isRandomRoll?: boolean;
  thumbnailUrl: string;
  originalUrl: string;
  dependencyStatus: DependencyStatus;
  // User annotations
  rating: number;
  isFavorite: boolean;
  isRejected: boolean;
  isArchived: boolean;
  notes: string;
  favoritedAt: string | null;
  // Metadata summary
  positivePrompt: string | null;
  negativePrompt: string | null;
  seed: string | null;
  steps: number | null;
  cfg: number | null;
  sampler: string | null;
  scheduler: string | null;
  denoise: number | null;
  batchSize: number | null;
  batchIndex: number | null;
  generationDate: string | null;
  checkpointName: string | null;
  checkpointHash: string | null;
  vaeName: string | null;
  missingFields: string[];
  provenance: Record<string, ProvenanceSource>;
  hasVisualWorkflow: boolean;
  hasApiWorkflow: boolean;
  workflowId: number | null;
  // Relations
  loras: ImageLoraRecord[];
  models: ImageModelDependency[];
  characters: ImageCharacterLink[];
  tags: ImageTagItem[];
  visualTags?: VisualTagItem[];
  collections: ImageCollectionItem[];
  // Iteration Series / Conversation Stack
  seriesId?: number | null;
  seriesKind?: ImageSeriesKind;
  seriesCount?: number;
  seriesItems?: ImageSeriesItem[];
  hasChat?: boolean;
  chatSnapshot?: QuickGenChatMessage[];
  // Civitai share status & cached community activity
  civitaiShareSummary?: CivitaiShareSummary | null;
}

export interface SavedSearchPreset {
  id: number;
  name: string;
  queryString: string;
  filterJson: GalleryFilterState;
  createdAt: string;
}

export interface GalleryFilterState {
  query: string;
  sortBy:
    | 'newest'
    | 'oldest'
    | 'rating_desc'
    | 'rating_asc'
    | 'filename'
    | 'filesize'
    | 'checkpoint'
    | 'most_used_lora'
    | 'recently_favorited';
  minRating: number;
  favoritesOnly: boolean;
  rejectedMode: 'exclude' | 'only' | 'include';
  archivedMode: 'exclude' | 'only' | 'include';
  checkpoint: string;
  collectionId: number | null;
  tagIds: number[];
  loras: string[];
  loraMatchMode: 'ANY' | 'ALL';
  minLoraStrength: number | null;
  maxLoraStrength: number | null;
  characterIds: number[];
  characterMatchMode: 'ANY' | 'ALL';
  includeSuggestedCharacters: boolean;
  dependencyStatus: DependencyStatus | '';
  civitaiShareMode?: CivitaiShareFilterMode;
  dateFrom: string;
  dateTo: string;
  workflowId?: number | null;
  modelName?: string;
  limit?: number;
}
