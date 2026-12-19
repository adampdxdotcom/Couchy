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
