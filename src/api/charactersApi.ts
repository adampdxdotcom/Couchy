import type {
  CharacterProfile,
  CharacterReactivateResult,
  CharacterRetirePreview,
  CharacterRetireResult,
  FaceMatchResponse,
  LoraCategory,
  PortraitCrop,
} from '../shared/types.ts';
import { requestJson } from './http.ts';

/**
 * Character profiles, portraits, LoRA/workflow linking, associations, and face matching.
 */
export const charactersApi = {
  listCharacters: () => requestJson<{ items: CharacterProfile[] }>('/api/characters'),

  getCharacter: (id: number) => requestJson<{ character: CharacterProfile }>(`/api/characters/${id}`),

  createCharacter: (payload: {
    name: string;
    description?: string;
    physicalDescription?: string;
    notes?: string;
    aliases?: string[];
    portraitImageId?: number | null;
  }) =>
    requestJson<{ character: CharacterProfile }>('/api/characters', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCharacter: (
    id: number,
    payload: {
      name?: string;
      description?: string;
      physicalDescription?: string;
      notes?: string;
      portraitImageId?: number | null;
      portraitCrop?: PortraitCrop | null;
      allowCivitaiShare?: boolean;
      aliases?: string[];
      tagIds?: number[];
      collectionIds?: number[];
    }
  ) =>
    requestJson<{ character: CharacterProfile }>(`/api/characters/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  analyzeCharacterPortrait: (id: number, payload?: { imageId?: number; save?: boolean }) =>
    requestJson<{
      physicalDescription: string;
      pipelineUsed: 'vision' | 'wd14_text' | 'wd14_only';
      tags: string[];
      modelUsed: string;
      character: CharacterProfile;
    }>(`/api/characters/${id}/analyze-portrait`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  deleteCharacter: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/characters/${id}`, { method: 'DELETE' }),

  mergeCharacters: (targetId: number, sourceCharacterId: number) =>
    requestJson<{ character: CharacterProfile }>(`/api/characters/${targetId}/merge`, {
      method: 'POST',
      body: JSON.stringify({ sourceCharacterId }),
    }),

  getCharacterRetirePreview: (id: number) =>
    requestJson<{ preview: CharacterRetirePreview }>(`/api/characters/${id}/retire-preview`),

  retireCharacter: (id: number, payload?: { deleteLoraFiles?: boolean }) =>
    requestJson<CharacterRetireResult>(`/api/characters/${id}/retire`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  reactivateCharacter: (id: number, payload?: { redownloadMissingLoras?: boolean }) =>
    requestJson<CharacterReactivateResult>(`/api/characters/${id}/reactivate`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  linkLoraToCharacter: (
    characterId: number,
    payload: {
      loraName: string;
      appearanceLabel?: string;
      triggerWord?: string;
      loraCategory?: LoraCategory;
      notes?: string;
      generateHeadshot?: boolean;
    }
  ) =>
    requestJson<{
      character: CharacterProfile;
      headshotTask?: {
        queued: boolean;
        taskId: number;
        status: string;
        error: string | null;
      };
    }>(`/api/characters/${characterId}/loras`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  unlinkLoraFromCharacter: (characterId: number, linkId: number) =>
    requestJson<{ character: CharacterProfile }>(`/api/characters/${characterId}/loras/${linkId}`, {
      method: 'DELETE',
    }),

  linkWorkflowToCharacter: (characterId: number, workflowId: number, roleLabel: string) =>
    requestJson<{ character: CharacterProfile }>(`/api/characters/${characterId}/workflows`, {
      method: 'POST',
      body: JSON.stringify({ workflowId, roleLabel }),
    }),

  updateCharacterAssociationStatus: (payload: {
    imageId: number;
    characterId: number;
    status: 'confirmed' | 'suggested' | 'rejected' | 'remove';
    appearanceLabel?: string;
  }) =>
    requestJson<{ ok: boolean }>('/api/characters/associations/status', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  bulkUpdateCharacterAssociationStatus: (payload: {
    imageIds: number[];
    characterId: number;
    status: 'confirmed' | 'suggested' | 'rejected' | 'remove';
    appearanceLabel?: string;
  }) =>
    requestJson<{ ok: boolean; count: number }>('/api/characters/associations/bulk-status', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runCharacterSuggestions: () =>
    requestJson<{ ok: boolean; newSuggestions: number }>('/api/characters/run-suggestions', {
      method: 'POST',
    }),

  matchCharacterFace: (payload: { imageBase64DataUrl: string; minSimilarity?: number }) =>
    requestJson<FaceMatchResponse>('/api/characters/match-face', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
