import type { ImageCollectionItem, ImageTagItem, LoraCategory } from './galleryTypes.ts';

/**
 * Character profiles, retirement/reactivation workflows, face matching, and download automation types.
 */

export interface PortraitCrop {
  x: number;
  y: number;
  zoom: number;
}

export interface CharacterProfile {
  id: number;
  name: string;
  description: string;
  physicalDescription: string;
  notes: string;
  portraitImageId: number | null;
  portraitContentHash: string | null;
  portraitThumbnailUrl: string | null;
  portraitCrop?: PortraitCrop | null;
  allowCivitaiShare: boolean;
  isRetired: boolean;
  retiredAt: string | null;
  aliases: { id: number; alias: string }[];
  loras: {
    id: number;
    modelId: number | null;
    loraName: string;
    loraHash: string | null;
    loraCategory: LoraCategory;
    appearanceLabel: string;
    triggerWord: string;
    notes: string;
    isInstalled: boolean;
    isDownloadedPendingImport?: boolean;
  }[];
  workflows: {
    workflowId: number;
    workflowName: string;
    roleLabel: string;
  }[];
  tags: ImageTagItem[];
  collections: ImageCollectionItem[];
  confirmedImageCount: number;
  suggestedImageCount: number;
  averageRating: number;
  firstGenerationDate: string | null;
  latestGenerationDate: string | null;
  recentSamples?: {
    id: number;
    filename: string;
    thumbnailUrl: string;
    positivePrompt: string | null;
  }[];
  createdAt: string;
  updatedAt: string;
}

export interface CharacterRetireLoraCandidate {
  modelId: number | null;
  filename: string;
  modelName: string;
  isInstalledOnDisk: boolean;
  fileSizeBytes: number;
  canRedownload: boolean;
  provider: 'civitai' | 'huggingface' | null;
  isSharedWithOtherActiveCharacter: boolean;
  sharedCharacterNames: string[];
}

export interface CharacterRetirePreview {
  characterId: number;
  characterName: string;
  confirmedImageCount: number;
  exclusiveLoras: CharacterRetireLoraCandidate[];
  sharedOrSkippedLoras: CharacterRetireLoraCandidate[];
  totalDeletableBytes: number;
  allExclusiveCanRedownload: boolean;
}

export interface CharacterRetireResult {
  character: CharacterProfile;
  hiddenLoraFilenames: string[];
  deletedLoraFiles: string[];
  freedBytes: number;
  skippedSharedLoras: string[];
}

export interface CharacterReactivateResult {
  character: CharacterProfile;
  unhiddenLoraFilenames: string[];
  queuedRedownloadCount: number;
  queuedRedownloadFilenames: string[];
  unavailableRedownloadFilenames: string[];
}

export interface FaceMatchResponse {
  matched: boolean;
  character: CharacterProfile | null;
  similarity: number | null;
  facesDetected: number;
  indexedCharactersCount: number;
  bestCandidate?: {
    characterId: number;
    characterName: string;
    similarity: number;
  } | null;
}

export interface CharacterDownloadAutomation {
  addCharacter: boolean;
  generateHeadshot: boolean;
  characterName: string;
  triggerWord?: string;
}
