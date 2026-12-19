/**
 * Shared types for Civitai Profile Showcase Sections management and quick-add flows.
 * Mirrors Civitai's live `user-profile.schema.ts` showcase section contracts.
 */

export type CivitaiShowcaseSectionType = 'Model' | 'Article' | 'Image';

export interface CivitaiShowcaseSectionButton {
  label: string;
  url: string;
}

/** Bitmask matching Civitai's `ShowcaseHiddenOn`: 0 = both, 1 = hide on .com, 2 = hide on .red. */
export const CIVITAI_SHOWCASE_HIDDEN_ON = {
  BOTH: 0,
  HIDE_COM: 1,
  HIDE_RED: 2,
} as const;

export interface CivitaiShowcaseSection {
  id: string;
  type: CivitaiShowcaseSectionType;
  title: string;
  items: number[];
  button?: CivitaiShowcaseSectionButton;
  hiddenOn?: number;
}

export interface CivitaiProfileSectionSetting {
  key: string;
  enabled: boolean;
  width?: 'full' | 'half';
  folderIds?: number[];
}

export interface CivitaiShowcaseClassicItem {
  entityType: string;
  entityId: number;
}

export interface CivitaiShowcaseCatalogItem {
  entityType: CivitaiShowcaseSectionType;
  entityId: number;
  title: string;
  subtitle: string | null;
  thumbnailUrl: string | null;
  url: string;
  /** Whether the item is already live on Civitai or still scheduled for future release. */
  status?: 'published' | 'scheduled';
  /** Future UTC ISO timestamp when a scheduled Model or Image is set to go live. */
  scheduledAt?: string | null;
  civitaiPostId?: number | null;
  characterName?: string | null;
}

export interface CivitaiShowcaseStateResponse {
  userId: number;
  username: string;
  profileUrl: string;
  sections: CivitaiShowcaseSection[];
  profileSectionsSettings: CivitaiProfileSectionSetting[];
  classicShowcaseItems: CivitaiShowcaseClassicItem[];
  itemCatalog: {
    Model: CivitaiShowcaseCatalogItem[];
    Article: CivitaiShowcaseCatalogItem[];
    Image: CivitaiShowcaseCatalogItem[];
  };
  limits: {
    maxSections: number;
    maxItemsPerSection: number;
    maxTitleLength: number;
    maxButtonLabelLength: number;
  };
}

export interface SaveCivitaiShowcaseSectionsRequest {
  sections: CivitaiShowcaseSection[];
  profileSectionsSettings?: CivitaiProfileSectionSetting[];
}

export interface AddItemToCivitaiShowcaseRequest {
  /** Target custom section ID, `'__classic__'` for classic Showcase, or `'__new__'` to create a section. */
  sectionId: string;
  entityType: CivitaiShowcaseSectionType;
  entityId: number;
  newSectionTitle?: string;
}

export interface AddItemToCivitaiShowcaseResponse {
  added: boolean;
  sectionId: string;
  sectionTitle: string;
  state: CivitaiShowcaseStateResponse;
}

export type CivitaiShowcaseScheduleActionType =
  | 'upsert_section'
  | 'set_visibility'
  | 'delete_section'
  | 'add_item';

export type CivitaiShowcaseScheduleStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface CivitaiShowcaseSchedulePayload {
  /** For `upsert_section`: full section snapshot to create/update on Civitai. */
  section?: CivitaiShowcaseSection;
  /** Optional profile placement setting (`enabled`, `width`) applied with `upsert_section`. */
  setting?: CivitaiProfileSectionSetting;
  /** For `set_visibility` or `add_item`: target section ID (`__classic__` or `__new__` for add_item). */
  sectionId?: string;
  /** For `set_visibility`: whether to show (`true`) or hide (`false`) the section. */
  enabled?: boolean;
  /** Optional layout width when toggling visibility. */
  width?: 'full' | 'half';
  /** For `add_item`: entity type & numeric Civitai ID to pin. */
  entityType?: CivitaiShowcaseSectionType;
  entityId?: number;
  /** For `add_item` when `sectionId === '__new__'`. */
  newSectionTitle?: string;
  /** Optional friendly target section label for display in schedule lists. */
  sectionTitle?: string;
  /** Number of automatic background retry attempts already made for this job. */
  retryCount?: number;
}

export interface CivitaiShowcaseScheduleRecord {
  id: number;
  actionType: CivitaiShowcaseScheduleActionType;
  title: string;
  scheduledAt: string;
  status: CivitaiShowcaseScheduleStatus;
  payload: CivitaiShowcaseSchedulePayload;
  lastError: string | null;
  executedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCivitaiShowcaseScheduleRequest {
  actionType: CivitaiShowcaseScheduleActionType;
  title?: string;
  scheduledAt: string;
  payload: CivitaiShowcaseSchedulePayload;
  /** Optional finish timestamp that auto-queues a paired hide or delete job. */
  autoHideAt?: string | null;
  /** Whether the paired finish job hides the section (`'hide'`, default) or permanently deletes it (`'delete'`). */
  autoFinishAction?: 'hide' | 'delete';
}

export interface UpdateCivitaiShowcaseScheduleRequest {
  scheduledAt?: string;
  title?: string;
  /** Optional updated payload (e.g. edited section snapshot for a pending upsert_section job). */
  payload?: CivitaiShowcaseSchedulePayload;
}

