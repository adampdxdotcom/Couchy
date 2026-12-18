import type { CivitaiCommentRecord, CivitaiModelStatsSummary } from './apiTypes.ts';
import type { PortraitCrop } from './characterTypes.ts';
import type { DependencyStatus, LoraCategory, ModelType } from './galleryTypes.ts';

/**
 * Local model/LoRA inventory, external search/download options, cleanup, and workflow library types.
 */

export interface ModelPreviewImage {
  filename: string;
  url: string;
  width?: number | null;
  height?: number | null;
  sourceUrl?: string | null;
}

export type ComfyModelSubfolder =
  | 'loras'
  | 'checkpoints'
  | 'diffusion_models'
  | 'unet'
  | 'text_encoders'
  | 'clip'
  | 'vae'
  | 'controlnet'
  | 'upscale_models'
  | 'embeddings';

export interface ExternalModelInstalledInfo {
  isInstalled?: boolean;
  isPartiallyInstalled?: boolean;
  installedFilesCount?: number;
  totalFilesCount?: number;
  installedModelId?: number | null;
  installedFilename?: string | null;
  installedModelType?: ModelType | null;
  installedLoraCategory?: LoraCategory | null;
  installedMatchReason?: 'hash' | 'version_id' | 'filename' | null;
}

export interface ExternalModelFileOption extends ExternalModelInstalledInfo {
  rfilename: string;
  filename: string;
  fileSize: number | null;
  sha256Hash: string | null;
  downloadUrl: string;
  modelType: ModelType;
  suggestedSubfolder: ComfyModelSubfolder;
}

export interface ExternalModelVersionOption extends ExternalModelInstalledInfo {
  versionId: string;
  versionName: string;
  civitaiUrl?: string | null;
  baseModel?: string | null;
  trainedWords?: string[];
  recommendedWeight?: number | null;
  previewImageUrl?: string | null;
  previewImages?: { url: string; width?: number | null; height?: number | null }[];
  civitaiDescription?: string | null;
  filename: string;
  fileSize: number | null;
  sha256Hash: string | null;
  downloadUrl: string;
  modelType: ModelType;
  suggestedSubfolder: ComfyModelSubfolder;
  suggestedLoraCategory?: LoraCategory | null;
  subfolderHint?: string | null;
  availableFiles: ExternalModelFileOption[];
  earlyAccessEndsAt?: string | null;
  isEarlyAccessActive?: boolean;
  availability?: string | null;
  earlyAccessConfig?: {
    downloadPrice?: number | null;
    timeframe?: number | null;
  } | null;
}

export interface ExternalModelSearchResult extends ExternalModelInstalledInfo {
  provider: 'civitai' | 'huggingface' | 'direct';
  id: string;
  versionId?: string | null;
  civitaiUrl?: string | null;
  hfRepoId?: string | null;
  name: string;
  modelType: ModelType;
  suggestedSubfolder?: ComfyModelSubfolder;
  suggestedLoraCategory?: LoraCategory | null;
  subfolderHint?: string | null;
  versionName: string;
  baseModel?: string | null;
  trainedWords?: string[];
  recommendedWeight?: number | null;
  previewImageUrl?: string | null;
  previewImages?: { url: string; width?: number | null; height?: number | null }[];
  civitaiDescription?: string | null;
  filename: string;
  fileSize: number | null;
  sha256Hash: string | null;
  downloadUrl: string;
  creator: string;
  description: string;
  availableFiles?: ExternalModelFileOption[];
  totalRepoFilesCount?: number;
  availableVersions?: ExternalModelVersionOption[];
  earlyAccessEndsAt?: string | null;
  isEarlyAccessActive?: boolean;
  availability?: string | null;
  earlyAccessConfig?: {
    downloadPrice?: number | null;
    timeframe?: number | null;
  } | null;
}

export interface LoraMentionAutomation {
  mentionEnabled: boolean;
  nickname: string;
}

/** Shared file, Civitai, HuggingFace, and mention metadata for LoRA & Model explorer rows. */
export interface SharedModelAssetFields {
  name: string;
  filename: string;
  filePath: string | null;
  fileSize: number | null;
  sha256Hash: string | null;
  autov2Hash: string | null;
  loraCategory: LoraCategory;
  isInstalled: boolean;
  isDownloadedPendingImport?: boolean;
  comfyuiPath?: string | null;
  downloadFilePath?: string | null;
  isHidden?: boolean;
  downloadUrl: string | null;
  civitaiId: string | null;
  civitaiVersionId?: string | null;
  civitaiUrl?: string | null;
  baseModel?: string | null;
  recommendedWeight?: number | null;
  civitaiDescription?: string | null;
  previewImages?: ModelPreviewImage[];
  civitaiFetchedAt?: string | null;
  hfRepoId: string | null;
  userNotes: string | null;
  nickname?: string | null;
  mentionEnabled?: boolean;
  llmDescription?: string | null;
  civitaiCreatorUsername?: string | null;
  isOwnCivitaiUpload?: boolean;
  civitaiStats?: CivitaiModelStatsSummary | null;
  civitaiComments?: CivitaiCommentRecord[];
  civitaiStatsSyncedAt?: string | null;
}

export interface LoraExplorerItem extends SharedModelAssetFields {
  modelId: number | null;
  imageCount: number;
  workflowCount: number;
  averageRating: number;
  minModelStrength: number | null;
  maxModelStrength: number | null;
  avgModelStrength: number | null;
  minClipStrength: number | null;
  maxClipStrength: number | null;
  characters: {
    id: number;
    name: string;
    appearanceLabel: string;
    portraitThumbnailUrl?: string | null;
    portraitCrop?: PortraitCrop | null;
  }[];
  defaultModelStrength?: number;
  defaultClipStrength?: number;
  triggerWord?: string | null;
  canDeleteDownloadedFile?: boolean;
  hasReadOnlyComfyCopy?: boolean;
  redownloadProvider?: 'civitai' | 'huggingface' | null;
}

export interface ModelInventoryItem extends SharedModelAssetFields {
  id: number;
  modelType: ModelType;
  sourceType: 'filesystem' | 'comfyui_api' | 'historical';
  averageRating?: number;
  lastSeenAt: string;
  dependentImageCount: number;
  dependentWorkflowCount: number;
}

export interface ModelCleanupCandidate {
  downloadPath: string;
  comfyPath: string;
  filename: string;
  fileSize: number;
  verifiedSha256: string;
  verifiedAt: string;
  eligibleAt: string;
  hoursRemaining: number;
  isEligible: boolean;
}

export interface ModelCleanupStatus {
  enabled: boolean;
  retentionHours: number;
  downloadsDir: string;
  comfyuiModelsDir: string;
  sameDirectoryConflict: boolean;
  isScanning: boolean;
  lastScanAt: string | null;
  lastDeletedCount: number;
  lastDeletedBytes: number;
  lastCleanupAt: string | null;
  totalReclaimableBytes: number;
  eligibleCount: number;
  candidates: ModelCleanupCandidate[];
}

export interface WorkflowLibraryItem {
  id: number;
  name: string;
  description: string;
  isSavedLibrary: boolean;
  isDefault?: boolean;
  hasVisualWorkflow: boolean;
  hasApiWorkflow: boolean;
  workflowHash: string;
  imageCount: number;
  characters: { id: number; name: string; roleLabel: string }[];
  defaultMegapixels?: number | null;
  defaultAspectRatio?: string | null;
  defaultSteps?: number | null;
  defaultCheckpoint?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReproductionValidationResult {
  imageId: number | null;
  workflowId: number;
  workflowFormat: 'api' | 'visual_converted' | 'visual_only' | 'missing';
  canSubmit: boolean;
  readinessStatus: DependencyStatus;
  comfyuiOnline: boolean;
  requiredModels: {
    name: string;
    modelType: ModelType;
    hash: string | null;
    status: 'exact_match' | 'available' | 'missing' | 'unknown';
    reason: string;
  }[];
  requiredNodes: {
    classType: string;
    isAvailable: boolean | null;
  }[];
  warnings: string[];
  apiPromptPayload: Record<string, unknown> | null;
}
