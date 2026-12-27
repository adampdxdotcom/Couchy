import { Router } from 'express';
import { getErrorMessage } from '../utils/httpError.ts';
import { resolveDefaultLlmInfo } from '../services/civitai/analytics/civitaiAnalyticsBriefService.ts';
import { buildCampaignCalibrationData } from '../services/civitai/campaigns/civitaiCampaignMetrics.ts';
import { syncCivitaiCampaignTelemetryLive } from '../services/civitai/sync/civitaiLiveSyncOrchestrator.ts';
import {
  CivitaiCampaignError,
  addCampaignQuest,
  createCampaign,
  deleteCampaign,
  deleteCampaignQuest,
  finalizeCampaignArchive,
  getCampaignById,
  listCampaigns,
  toggleCampaignQuestManual,
  updateCampaign,
} from '../services/civitai/campaigns/civitaiCampaignService.ts';
import {
  acceptCheckinProposedQuest,
  generateCampaignAfterActionDebrief,
  generateCampaignPlanDraft,
  runCampaignCheckin,
} from '../services/civitai/campaigns/civitaiCampaignCoachService.ts';

export const civitaiCampaignsRouter = Router();

function parsePositiveId(raw: string): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function handleCampaignError(res: any, err: unknown, fallback: string) {
  if (err instanceof CivitaiCampaignError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: getErrorMessage(err, fallback) });
}

/** GET /api/civitai/campaigns (pass ?refresh=1 to sync live Civitai telemetry before computing) */
civitaiCampaignsRouter.get('/', async (req, res) => {
  try {
    const wantsRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    if (wantsRefresh) {
      await syncCivitaiCampaignTelemetryLive({ includeAnalyticsRollup: true }).catch(() => {});
    }
    const payload = await listCampaigns();
    res.json(payload);
  } catch (err: unknown) {
    handleCampaignError(res, err, 'Failed to load Civitai campaigns.');
  }
});

/** GET /api/civitai/campaigns/calibration */
civitaiCampaignsRouter.get('/calibration', async (_req, res) => {
  try {
    const llm = await resolveDefaultLlmInfo();
    const calibration = buildCampaignCalibrationData({
      online: llm.online,
      selectedModel: llm.selectedModel,
    });
    res.json(calibration);
  } catch (err: unknown) {
    handleCampaignError(res, err, 'Failed to load campaign calibration data.');
  }
});

/** POST /api/civitai/campaigns/plan-draft */
civitaiCampaignsRouter.post('/plan-draft', async (req, res) => {
  try {
    const draft = await generateCampaignPlanDraft(req.body || {});
    res.json(draft);
  } catch (err: unknown) {
    handleCampaignError(res, err, 'Failed to draft campaign plan.');
  }
});

/** POST /api/civitai/campaigns */
civitaiCampaignsRouter.post('/', (req, res) => {
  try {
    const campaign = createCampaign(req.body || {});
    res.status(201).json({ campaign });
  } catch (err: unknown) {
    handleCampaignError(res, err, 'Failed to create campaign.');
  }
});

/** PATCH /api/civitai/campaigns/:id */
civitaiCampaignsRouter.patch('/:id', (req, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid campaign ID.' });
      return;
    }
    const campaign = updateCampaign(id, req.body || {});
    res.json({ campaign });
  } catch (err: unknown) {
    handleCampaignError(res, err, 'Failed to update campaign.');
  }
});

/** DELETE /api/civitai/campaigns/:id */
civitaiCampaignsRouter.delete('/:id', (req, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid campaign ID.' });
      return;
    }
    const deleted = deleteCampaign(id);
    res.json({ deleted });
  } catch (err: unknown) {
    handleCampaignError(res, err, 'Failed to delete campaign.');
  }
});

/** POST /api/civitai/campaigns/:id/quests */
civitaiCampaignsRouter.post('/:id/quests', (req, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid campaign ID.' });
      return;
    }
    const campaign = addCampaignQuest(id, req.body || {});
    res.status(201).json({ campaign });
  } catch (err: unknown) {
    handleCampaignError(res, err, 'Failed to add campaign quest.');
  }
});

/** PATCH /api/civitai/campaigns/:id/quests/:questId */
civitaiCampaignsRouter.patch('/:id/quests/:questId', (req, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    const questId = parsePositiveId(req.params.questId);
    if (!id || !questId) {
      res.status(400).json({ error: 'Invalid campaign or quest ID.' });
      return;
    }
    const campaign = toggleCampaignQuestManual(id, questId, Boolean(req.body?.completed));
    res.json({ campaign });
  } catch (err: unknown) {
    handleCampaignError(res, err, 'Failed to update quest.');
  }
});

/** DELETE /api/civitai/campaigns/:id/quests/:questId */
civitaiCampaignsRouter.delete('/:id/quests/:questId', (req, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    const questId = parsePositiveId(req.params.questId);
    if (!id || !questId) {
      res.status(400).json({ error: 'Invalid campaign or quest ID.' });
      return;
    }
    const campaign = deleteCampaignQuest(id, questId);
    res.json({ campaign });
  } catch (err: unknown) {
    handleCampaignError(res, err, 'Failed to remove quest.');
  }
});

/** POST /api/civitai/campaigns/:id/checkin */
civitaiCampaignsRouter.post('/:id/checkin', async (req, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid campaign ID.' });
      return;
    }
    const coachTone =
      req.body?.coachTone === 'arcade' || req.body?.coachTone === 'tactical'
        ? req.body.coachTone
        : undefined;
    // Ensure live followers, models, and Buzz ledger are fresh before Coach evaluates pace
    await syncCivitaiCampaignTelemetryLive({ includeAnalyticsRollup: false }).catch(() => {});
    const result = await runCampaignCheckin(id, { coachTone });
    res.json(result);
  } catch (err: unknown) {
    handleCampaignError(res, err, 'Failed to run coach check-in.');
  }
});

/** POST /api/civitai/campaigns/:id/checkins/:checkinId/accept-quest */
civitaiCampaignsRouter.post('/:id/checkins/:checkinId/accept-quest', (req, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    const checkinId = parsePositiveId(req.params.checkinId);
    const questIndex = Number(req.body?.questIndex);
    if (!id || !checkinId || !Number.isInteger(questIndex) || questIndex < 0) {
      res.status(400).json({ error: 'Invalid check-in or quest index.' });
      return;
    }
    const campaign = acceptCheckinProposedQuest(id, checkinId, questIndex);
    res.json({ campaign });
  } catch (err: unknown) {
    handleCampaignError(res, err, 'Failed to accept proposed quest.');
  }
});

/** POST /api/civitai/campaigns/:id/complete */
civitaiCampaignsRouter.post('/:id/complete', async (req, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid campaign ID.' });
      return;
    }
    const live = getCampaignById(id);
    const includeDebrief = req.body?.generateDebrief !== false;
    const debrief = includeDebrief ? await generateCampaignAfterActionDebrief(live) : null;
    const campaign = finalizeCampaignArchive({ campaignId: id, debrief });
    res.json({ campaign });
  } catch (err: unknown) {
    handleCampaignError(res, err, 'Failed to complete campaign.');
  }
});
