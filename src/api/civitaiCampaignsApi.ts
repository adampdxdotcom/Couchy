import type {
  CivitaiCampaignCalibrationResponse,
  CivitaiCampaignCheckinRecord,
  CivitaiCampaignCoachTone,
  CivitaiCampaignCreateQuestInput,
  CivitaiCampaignCreateRequest,
  CivitaiCampaignListResponse,
  CivitaiCampaignPlanDraftRequest,
  CivitaiCampaignPlanDraftResponse,
  CivitaiCampaignRecord,
  CivitaiCampaignUpdateRequest,
} from '../shared/civitaiCampaignTypes.ts';
import { requestJson } from './http.ts';

/**
 * Frontend API methods for the Civitai Campaigns tab.
 */
export const civitaiCampaignsApi = {
  listCivitaiCampaigns: (options?: { refresh?: boolean }) =>
    requestJson<CivitaiCampaignListResponse>(
      options?.refresh ? '/api/civitai/campaigns?refresh=1' : '/api/civitai/campaigns'
    ),

  getCivitaiCampaignCalibration: () =>
    requestJson<CivitaiCampaignCalibrationResponse>('/api/civitai/campaigns/calibration'),

  draftCivitaiCampaignPlan: (payload: CivitaiCampaignPlanDraftRequest) =>
    requestJson<CivitaiCampaignPlanDraftResponse>('/api/civitai/campaigns/plan-draft', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createCivitaiCampaign: (payload: CivitaiCampaignCreateRequest) =>
    requestJson<{ campaign: CivitaiCampaignRecord }>('/api/civitai/campaigns', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCivitaiCampaign: (id: number, payload: CivitaiCampaignUpdateRequest) =>
    requestJson<{ campaign: CivitaiCampaignRecord }>(
      `/api/civitai/campaigns/${encodeURIComponent(String(id))}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  deleteCivitaiCampaign: (id: number) =>
    requestJson<{ deleted: boolean }>(
      `/api/civitai/campaigns/${encodeURIComponent(String(id))}`,
      { method: 'DELETE' }
    ),

  addCivitaiCampaignQuest: (campaignId: number, payload: CivitaiCampaignCreateQuestInput) =>
    requestJson<{ campaign: CivitaiCampaignRecord }>(
      `/api/civitai/campaigns/${encodeURIComponent(String(campaignId))}/quests`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  toggleCivitaiCampaignQuest: (campaignId: number, questId: number, completed: boolean) =>
    requestJson<{ campaign: CivitaiCampaignRecord }>(
      `/api/civitai/campaigns/${encodeURIComponent(String(campaignId))}/quests/${encodeURIComponent(String(questId))}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ completed }),
      }
    ),

  deleteCivitaiCampaignQuest: (campaignId: number, questId: number) =>
    requestJson<{ campaign: CivitaiCampaignRecord }>(
      `/api/civitai/campaigns/${encodeURIComponent(String(campaignId))}/quests/${encodeURIComponent(String(questId))}`,
      { method: 'DELETE' }
    ),

  runCivitaiCampaignCheckin: (campaignId: number, coachTone?: CivitaiCampaignCoachTone) =>
    requestJson<{ checkin: CivitaiCampaignCheckinRecord; campaign: CivitaiCampaignRecord }>(
      `/api/civitai/campaigns/${encodeURIComponent(String(campaignId))}/checkin`,
      {
        method: 'POST',
        body: JSON.stringify(coachTone ? { coachTone } : {}),
      }
    ),

  acceptCivitaiCheckinQuest: (campaignId: number, checkinId: number, questIndex: number) =>
    requestJson<{ campaign: CivitaiCampaignRecord }>(
      `/api/civitai/campaigns/${encodeURIComponent(String(campaignId))}/checkins/${encodeURIComponent(String(checkinId))}/accept-quest`,
      {
        method: 'POST',
        body: JSON.stringify({ questIndex }),
      }
    ),

  completeCivitaiCampaign: (campaignId: number, generateDebrief = true) =>
    requestJson<{ campaign: CivitaiCampaignRecord }>(
      `/api/civitai/campaigns/${encodeURIComponent(String(campaignId))}/complete`,
      {
        method: 'POST',
        body: JSON.stringify({ generateDebrief }),
      }
    ),
};
