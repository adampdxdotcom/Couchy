import type { CivitaiMyUploadModelItem, CivitaiShareUploadMode } from './apiTypes.ts';

export type CivitaiModelUploadMode = 'new_model' | 'new_version' | 'edit_existing';
export type CivitaiModelPublishMode = 'draft' | 'schedule' | 'publish';

export type CivitaiModelType =
  | 'LORA'
  | 'LoCon'
  | 'DoRA'
  | 'Checkpoint'
  | 'TextualInversion'
  | 'Hypernetwork'
  | 'AestheticGradient'
  | 'Controlnet'
  | 'Upscaler'
  | 'MotionModule'
  | 'VAE'
  | 'TextEncoder'
  | 'UNet'
  | 'CLIPVision'
  | 'Poses'
  | 'Wildcards'
  | 'Workflows'
  | 'ComfyWorkflows'
  | 'Detection'
  | 'VisionLanguage'
  | 'CLIP'
  | 'LLM'
  | 'Other';

export type CivitaiCheckpointType = 'Trained' | 'Merge';
export type CivitaiBaseModelType = 'Standard' | 'Inpainting' | 'Refiner' | 'Pix2Pix';
export type CivitaiUsageControl = 'Download' | 'Generation';
export type CivitaiModelAvailability = 'Public' | 'Private';

export type CivitaiCommercialUseOption =
  | 'None'
  | 'Image'
  | 'RentCivit'
  | 'Rent'
  | 'Sell'
  | 'SellMerge';

export interface CivitaiModelCategoryOption {
  id?: number;
  name: string;
}

export interface CivitaiVersionStrengthSettings {
  strength?: number | null;
  minStrength?: number | null;
  maxStrength?: number | null;
}

export interface CivitaiEarlyAccessConfig {
  enabled: boolean;
  timeframeDays: number;
  downloadPrice?: number | null;
  generationMode: 'free' | 'paid';
  generationPrice?: number | null;
  trialLimit?: number | null;
  acceptsBlueBuzz?: boolean;
  rightsAffirmed?: boolean;
}

export type CivitaiUploadStepKey =
  | 'model'
  | 'version'
  | 'file'
  | 'images'
  | 'finalize';

export type CivitaiUploadStepStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'skipped'
  | 'failed';

export interface CivitaiUploadStepState {
  key: CivitaiUploadStepKey;
  label: string;
  status: CivitaiUploadStepStatus;
  detail: string | null;
}

export interface CivitaiLocalLoraUploadCandidate {
  modelId: number;
  name: string;
  nickname: string | null;
  filename: string;
  loraCategory: string | null;
  fileSize: number | null;
  hasLocalFile: boolean;
  baseModel: string | null;
  triggerWords: string[];
  recommendedWeight: number | null;
  civitaiId: string | null;
  civitaiVersionId: string | null;
  civitaiUrl: string | null;
  isOwnCivitaiUpload: boolean;
  linkedCharacter: {
    id: number;
    name: string;
    portraitImageId: number | null;
    allowCivitaiShare: boolean;
    description: string | null;
  } | null;
}

export interface CivitaiDraftModelVersionSummary {
  id: number;
  name: string;
  baseModel: string | null;
  status: string;
  publishedAt: string | null;
  fileCount: number;
  hasFiles: boolean;
}

export interface CivitaiDraftModelItem {
  id: number;
  name: string;
  type: string;
  status: string;
  nsfw: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  publishedAt: string | null;
  url: string;
  wizardUrl: string;
  versions: CivitaiDraftModelVersionSummary[];
}

export interface CivitaiScheduledImagePostItem {
  civitaiPostId: number;
  title: string;
  scheduledAt: string;
  imageId: number;
  imageCount: number;
  thumbnailUrl: string;
  characterName: string | null;
  filename: string;
  draftUrl?: string | null;
}

/** Past model/version or image post originally scheduled through Couchy. */
export interface CivitaiPastScheduledEventItem {
  key: string;
  kind: 'model' | 'image';
  label: string;
  scheduledAt: string;
  status: 'scheduled' | 'published';
  targetType?: 'model' | 'version' | null;
  modelId?: number | null;
  versionId?: number | null;
  modelType?: string | null;
  baseModel?: string | null;
  url?: string | null;
  wizardUrl?: string | null;
  civitaiPostId?: number | null;
  imageId?: number | null;
  imageCount?: number;
  thumbnailUrl?: string | null;
  characterName?: string | null;
  filename?: string | null;
  draftUrl?: string | null;
  publishedUrl?: string | null;
}

export interface CivitaiModelUploadContextResponse {
  hasCivitaiKey: boolean;
  localLoras: CivitaiLocalLoraUploadCandidate[];
  existingModels: CivitaiMyUploadModelItem[];
  modelTypes: CivitaiModelType[];
  modelCategories: CivitaiModelCategoryOption[];
  baseModels: string[];
  baseModelTypes: CivitaiBaseModelType[];
  attestationRequiredBaseModels: string[];
  commercialUseOptions: CivitaiCommercialUseOption[];
}

export interface CivitaiModelUploadRequest {
  mode: CivitaiModelUploadMode;
  localModelId: number;
  /** Required when mode === 'new_version' */
  existingCivitaiModelId?: number | null;
  /** Required when mode === 'new_model' */
  modelName?: string;
  modelType?: CivitaiModelType;
  checkpointType?: CivitaiCheckpointType | null;
  primaryCategory?: string | null;
  availability?: CivitaiModelAvailability;
  modelDescription?: string | null;
  tags?: string[];
  nsfw?: boolean;
  poi?: boolean;
  minor?: boolean;
  sfwOnly?: boolean;
  allowNoCredit?: boolean;
  allowCommercialUse?: CivitaiCommercialUseOption[];
  allowDerivatives?: boolean;
  allowDifferentLicense?: boolean;
  /** Version metadata (required in both new_model and new_version modes) */
  versionName: string;
  baseModel: string;
  baseModelType?: CivitaiBaseModelType | null;
  versionDescription?: string | null;
  trainedWords?: string[];
  epochs?: number | null;
  steps?: number | null;
  clipSkip?: number | null;
  strengthSettings?: CivitaiVersionStrengthSettings | null;
  usageControl?: CivitaiUsageControl;
  requireAuth?: boolean;
  earlyAccess?: CivitaiEarlyAccessConfig | null;
  /** Optional base model training-rights attestation (required for MiniMax H3) */
  confirmBaseModelAttestation?: boolean;
  /** Optional local gallery image IDs (up to 20, ordered cover-first) */
  sampleImageIds?: number[];
  samplePostTitle?: string | null;
  samplePostDetail?: string | null;
  sampleImageUploadMode?: CivitaiShareUploadMode;
  /** Release action */
  publishMode: CivitaiModelPublishMode;
  /** Required ISO timestamp in the future when publishMode === 'schedule' */
  scheduledAt?: string | null;
}

export interface CivitaiModelUploadJobResult {
  civitaiModelId: number;
  civitaiVersionId: number;
  civitaiPostId: number | null;
  modelUrl: string;
  wizardUrl: string;
  postUrl: string | null;
  publishMode: CivitaiModelPublishMode;
  scheduledAt: string | null;
  finalStatus: 'Draft' | 'Scheduled' | 'Published';
  uploadedImageCount: number;
  linkedLocalModelId: number;
}

export interface CivitaiModelUploadJob {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  mode: CivitaiModelUploadMode;
  publishMode: CivitaiModelPublishMode;
  localModelId: number;
  localModelName: string;
  createdAt: string;
  updatedAt: string;
  currentStepIndex: number;
  totalSteps: number;
  completedSteps: number;
  steps: CivitaiUploadStepState[];
  bytesUploaded: number;
  totalBytes: number;
  imagesUploaded: number;
  totalImages: number;
  scanStatus: 'idle' | 'pending' | 'scanned' | 'blocked' | 'timeout';
  canRetry: boolean;
  error: string | null;
  /** Preserved remote IDs for safe resumption if a later step fails */
  createdModelId: number | null;
  createdVersionId: number | null;
  createdPostId: number | null;
  result: CivitaiModelUploadJobResult | null;
}

export interface CivitaiPublishActionRequest {
  targetType: 'model' | 'version';
  modelId: number;
  versionId?: number | null;
  versionIds?: number[];
  action: 'publish' | 'schedule';
  scheduledAt?: string | null;
}

export interface CivitaiEditablePostImage {
  id: number;
  url: string;
  width: number | null;
  height: number | null;
}

export interface CivitaiEditableVersionDetails {
  id: number;
  name: string;
  baseModel: string;
  baseModelType: CivitaiBaseModelType | null;
  description: string;
  trainedWords: string[];
  epochs: number | null;
  steps: number | null;
  clipSkip: number | null;
  strengthSettings: CivitaiVersionStrengthSettings;
  /** Untouched extra settings keys (e.g. turbo/generation) preserved across edits. */
  rawSettings?: Record<string, unknown> | null;
  usageControl: CivitaiUsageControl;
  requireAuth: boolean;
  earlyAccess: CivitaiEarlyAccessConfig | null;
  status: string;
  publishedAt: string | null;
  postId: number | null;
}

export interface CivitaiModelEditDetailsResponse {
  civitaiModelId: number;
  name: string;
  type: CivitaiModelType;
  checkpointType: CivitaiCheckpointType | null;
  primaryCategory: string;
  availability: CivitaiModelAvailability;
  uploadType?: string;
  status: string;
  description: string;
  /** Preserved custom Civitai embeds/media inside model description for lossless save. */
  descriptionPreservedBlocks?: Record<string, string>;
  tags: string[];
  nsfw: boolean;
  sfwOnly: boolean;
  poi: boolean;
  minor: boolean;
  allowNoCredit: boolean;
  allowCommercialUse: CivitaiCommercialUseOption[];
  allowDerivatives: boolean;
  allowDifferentLicense: boolean;
  modelUrl: string;
  wizardUrl: string;
  versions: CivitaiEditableVersionDetails[];
  selectedVersionId: number | null;
  post: {
    id: number;
    title: string;
    detail: string;
    publishedAt: string | null;
    url: string;
    images: CivitaiEditablePostImage[];
  } | null;
  /** First showcase image URL (falls back to version images if post lookup is empty). */
  coverImageUrl?: string | null;
  /** Total showcase image count for the selected version. */
  coverImageCount?: number;
  linkedCharacter: {
    id: number;
    name: string;
    portraitImageId: number | null;
  } | null;
}

export interface CivitaiModelUpdateRequest {
  civitaiModelId: number;
  civitaiVersionId: number;
  civitaiPostId?: number | null;
  modelName: string;
  modelType: CivitaiModelType;
  checkpointType?: CivitaiCheckpointType | null;
  primaryCategory?: string | null;
  availability?: CivitaiModelAvailability;
  uploadType?: string;
  modelStatus?: string;
  modelDescription?: string | null;
  descriptionPreservedBlocks?: Record<string, string>;
  tags?: string[];
  nsfw?: boolean;
  sfwOnly?: boolean;
  poi?: boolean;
  minor?: boolean;
  allowNoCredit?: boolean;
  allowCommercialUse?: CivitaiCommercialUseOption[];
  allowDerivatives?: boolean;
  allowDifferentLicense?: boolean;
  versionName: string;
  versionStatus?: string;
  baseModel: string;
  baseModelType?: CivitaiBaseModelType | null;
  versionDescription?: string | null;
  trainedWords?: string[];
  epochs?: number | null;
  steps?: number | null;
  clipSkip?: number | null;
  strengthSettings?: CivitaiVersionStrengthSettings | null;
  rawSettings?: Record<string, unknown> | null;
  usageControl?: CivitaiUsageControl;
  requireAuth?: boolean;
  earlyAccess?: CivitaiEarlyAccessConfig | null;
  confirmBaseModelAttestation?: boolean;
  samplePostTitle?: string | null;
  samplePostDetail?: string | null;
  addSampleImageIds?: number[];
  sampleImageUploadMode?: CivitaiShareUploadMode;
}

export interface CivitaiModelUpdateResponse {
  ok: true;
  civitaiModelId: number;
  civitaiVersionId: number;
  civitaiPostId: number | null;
  addedImageCount: number;
  modelUrl: string;
  postUrl: string | null;
  warnings: string[];
}
