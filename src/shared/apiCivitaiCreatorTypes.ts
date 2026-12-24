import type { CivitaiDomain } from './apiCivitaiShareTypes.ts';

export interface CivitaiModelVersionStats {
  versionId: string;
  versionName: string;
  downloadCount: number;
  thumbsUpCount: number;
  thumbsDownCount: number;
}

export interface CivitaiModelStatsSummary {
  downloadCount: number;
  thumbsUpCount: number;
  thumbsDownCount: number;
  commentCount: number;
  tippedAmountCount: number;
  totalVersionsCount: number;
  matchedVersion?: CivitaiModelVersionStats | null;
}

export interface CivitaiMyUploadVersionItem {
  versionId: string;
  versionName: string;
  baseModel: string | null;
  publishedAt?: string | null;
  civitaiUrl: string | null;
  downloadCount: number;
  thumbsUpCount: number;
  thumbsDownCount: number;
  hashes: string[];
  alreadyLinkedModelId?: number | null;
  alreadyLinkedFilename?: string | null;
}

export interface CivitaiMyUploadModelItem {
  civitaiId: string;
  name: string;
  type: string;
  creatorUsername: string;
  domain: CivitaiDomain;
  civitaiUrl: string;
  previewUrl: string | null;
  publishedAt?: string | null;
  stats: {
    downloadCount: number;
    thumbsUpCount: number;
    thumbsDownCount: number;
    commentCount: number;
    tippedAmountCount: number;
    collectedCount?: number;
    generationCount?: number;
  };
  versions: CivitaiMyUploadVersionItem[];
}

export interface CivitaiUserProfileBadge {
  id: number | string;
  name: string;
  description: string | null;
  imageUrl: string | null;
  animated: boolean;
}

export interface CivitaiUserProfileLink {
  url: string;
  type: string;
}

export interface CivitaiLeaderboardRank {
  leaderboardId: string;
  title: string;
  description: string | null;
  position: number;
  score: number | null;
  isFeatured: boolean;
  url: string;
}

export interface CivitaiUserProfileStats {
  uploadCount: number | null;
  followerCount: number | null;
  followingCount: number | null;
  downloadCount: number | null;
  thumbsUpCount: number | null;
  generationCount: number | null;
  tippedAmountCount: number | null;
  leaderboardPosition: number | null;
  leaderboardId: string | null;
}

export interface CivitaiEligibleCharacterCardStats {
  characterId: number;
  hasOwnCivitaiUpload: boolean;
  modelDownloadCount: number;
  modelThumbsUpCount: number;
  modelThumbsDownCount: number;
  photoReactionCount: number;
  photoCommentCount: number;
  publishedPostCount: number;
  draftPostCount: number;
}

export interface CivitaiUserProfileResponse {
  hasCivitaiKey: boolean;
  connected: boolean;
  error: string | null;
  syncedAt: string;
  userId: number | null;
  username: string | null;
  tier: string | null;
  status: string | null;
  isMember: boolean;
  subscriptions: string[];
  isOnboarded: boolean | null;
  muted: boolean;
  isModerator: boolean;
  createdAt: string | null;
  avatarUrl: string | null;
  coverImageUrl: string | null;
  bio: string | null;
  location: string | null;
  nameplate: { name: string | null; color: string | null } | null;
  badges: CivitaiUserProfileBadge[];
  leaderboardRanks: CivitaiLeaderboardRank[];
  leaderboardRanksByDomain?: {
    'civitai.com': CivitaiLeaderboardRank[];
    'civitai.red': CivitaiLeaderboardRank[];
  };
  links: CivitaiUserProfileLink[];
  stats: CivitaiUserProfileStats;
  creatorScore?: number | null;
  creatorScoreTier?: string | null;
  creatorScoreTierAccent?: string | null;
  profileUrl: string | null;
  accountSettingsUrl: string;
  couchySummary: {
    eligibleCharacterCount: number;
    totalCharacterCount: number;
    sharedDraftCount: number;
    publishedPostCount: number;
    ownUploadedModelsCount: number;
  };
  eligibleCharacterStats: CivitaiEligibleCharacterCardStats[];
}
