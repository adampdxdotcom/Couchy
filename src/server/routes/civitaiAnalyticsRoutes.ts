import type { Router } from 'express';
import { getCivitaiUploadedModelsPerformance } from '../services/civitai/models/civitaiModelPerformanceService.ts';
import {
  getCivitaiCreatorGrowthHistory,
  recordCivitaiCreatorProfileSnapshots,
} from '../services/civitai/profile/civitaiCreatorGrowthService.ts';
import {
  syncCivitaiBuzzCompensationIfDue,
  syncCivitaiTelemetryIfDue,
} from '../services/civitai/sync/civitaiTelemetryCollectorService.ts';
import { getCivitaiTelemetryStatus } from '../services/civitai/sync/civitaiTelemetryStatusService.ts';
import { buildCivitaiAnalyticsDigest } from '../services/civitai/analytics/civitaiAnalyticsDigestService.ts';
import {
  askCivitaiAnalyticsBriefFollowup,
  CivitaiAnalyticsBriefError,
  deleteCivitaiAnalyticsBrief,
  generateCivitaiAnalyticsBrief,
  listCivitaiAnalyticsBriefs,
} from '../services/civitai/analytics/civitaiAnalyticsBriefService.ts';
import {
  askCivitaiAdvisorLiveChat,
  clearCivitaiAdvisorChatMessages,
  listCivitaiAdvisorChatMessages,
} from '../services/civitai/analytics/civitaiAdvisorChatService.ts';
import {
  generateArticleDraftFromAdvisorChat,
  normalizeArticleTone,
} from '../services/civitai/analytics/civitaiAdvisorArticleDraftService.ts';
import {
  getCivitaiTrendsSummary,
  normalizeCivitaiTrendsDomain,
  normalizeCivitaiTrendsModelType,
  normalizeCivitaiTrendsPeriod,
} from '../services/civitai/analytics/civitaiTrendsService.ts';
import { getCivitaiUserProfile } from '../services/civitai/profile/civitaiUserProfileService.ts';
import { logger } from '../logger.ts';
import { getErrorMessage } from '../utils/httpError.ts';
import type { CivitaiPerformancePeriod } from '../../shared/civitaiPerformanceTypes.ts';

const VALID_PERIODS = new Set<CivitaiPerformancePeriod>(['day', 'week', 'month', 'year']);

/** Registers Civitai performance, growth, telemetry, digest, trends, briefs, and Advisor chat routes. */
export function registerCivitaiAnalyticsRoutes(router: Router): void {
  /**
   * GET /api/civitai/models/performance
   * Lists ALL of the user's uploaded Civitai models with separated model vs photo metrics
   * and persists deduplicated local metric snapshots.
   */
  router.get('/performance', async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      // Fast-path sync: runs immediately on manual refresh or one-time tips backfill (<1ms no-op otherwise)
      await syncCivitaiBuzzCompensationIfDue({ force: forceRefresh }).catch(() => {});
      const data = await getCivitaiUploadedModelsPerformance({ forceRefresh });
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err, 'Failed to load Civitai model performance') });
    }
  });

  /**
   * GET /api/civitai/models/growth?period=day|week|month|year&leaderboardKey=...&overlayModelIds=1,2,3&refresh=0
   * Returns creator-wide growth & leaderboard placement history overlaid with model release drop markers
   * and up to 3 overlaid models' download trends.
   */
  router.get('/growth', async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const rawPeriod = String(req.query.period || 'month').toLowerCase() as CivitaiPerformancePeriod;
      const period: CivitaiPerformancePeriod = VALID_PERIODS.has(rawPeriod) ? rawPeriod : 'month';
      const leaderboardKey =
        typeof req.query.leaderboardKey === 'string' ? req.query.leaderboardKey.trim() : null;
      const rawOverlay =
        typeof req.query.overlayModelIds === 'string' ? req.query.overlayModelIds : '';
      const overlayModelIds = rawOverlay
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const [profile, performance] = await Promise.all([
        getCivitaiUserProfile({ forceRefresh }),
        getCivitaiUploadedModelsPerformance({ forceRefresh }).catch(() => ({
          hasCivitaiKey: false,
          username: null,
          syncedAt: new Date().toISOString(),
          items: [],
        })),
      ]);

      // Ensure cached profiles seed an initial baseline snapshot if history tables are empty
      if (profile.connected) {
        recordCivitaiCreatorProfileSnapshots(profile, profile.syncedAt || new Date().toISOString());
      }

      const growth = getCivitaiCreatorGrowthHistory({
        hasCivitaiKey: profile.hasCivitaiKey,
        username: profile.username ?? performance.username,
        period,
        leaderboardKey,
        overlayModelIds,
        models: performance.items,
      });
      res.json(growth);
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err, 'Failed to load Civitai growth analytics') });
    }
  });

  /**
   * GET /api/civitai/models/telemetry/status
   * Returns row counts, timestamps, and per-source health for locally banked Civitai telemetry.
   */
  router.get('/telemetry/status', (_req, res) => {
    try {
      res.json(getCivitaiTelemetryStatus());
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err, 'Failed to load Civitai telemetry status') });
    }
  });

  /**
   * POST /api/civitai/models/telemetry/collect
   * Runs an immediate sweep across all background Civitai telemetry collectors and returns fresh status.
   */
  router.post('/telemetry/collect', async (_req, res) => {
    try {
      const sweep = await syncCivitaiTelemetryIfDue({ force: true });
      const status = getCivitaiTelemetryStatus();
      res.json({ sweep, status });
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err, 'Failed to run Civitai telemetry sweep') });
    }
  });

  /**
   * GET /api/civitai/models/analytics/digest?days=7|30|90|365&modelId=...
   * Returns the deterministic local SQLite analytics digest ("Stats for Nerds" + LLM input).
   */
  router.get('/analytics/digest', (req, res) => {
    try {
      const windowDays = req.query.days !== undefined ? Number(req.query.days) : 30;
      const modelIdFilter =
        typeof req.query.modelId === 'string' && req.query.modelId.trim()
          ? req.query.modelId.trim()
          : null;
      res.json(buildCivitaiAnalyticsDigest({ windowDays, modelIdFilter }));
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err, 'Failed to build Civitai analytics digest') });
    }
  });

  /**
   * GET /api/civitai/models/analytics/briefs?limit=15
   * Lists saved Local LLM performance briefs alongside live Local LLM readiness.
   */
  router.get('/analytics/briefs', async (req, res) => {
    try {
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : 15;
      res.json(await listCivitaiAnalyticsBriefs({ limit }));
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err, 'Failed to load saved performance briefs') });
    }
  });

  /**
   * POST /api/civitai/models/analytics/brief
   * Generates an on-demand grounded performance brief via the configured Local LLM and saves it.
   */
  router.post('/analytics/brief', async (req, res) => {
    try {
      const body = req.body || {};
      const brief = await generateCivitaiAnalyticsBrief({
        windowDays: body.days !== undefined ? Number(body.days) : 30,
        modelIdFilter: typeof body.modelId === 'string' ? body.modelId : null,
        focus: typeof body.focus === 'string' ? body.focus : 'overall',
        customQuestion: typeof body.customQuestion === 'string' ? body.customQuestion : null,
        timeZone: typeof body.timeZone === 'string' ? body.timeZone : null,
      });
      res.status(201).json({ brief });
    } catch (err) {
      const status = err instanceof CivitaiAnalyticsBriefError ? err.status : 500;
      const message = getErrorMessage(err, 'Failed to generate Local LLM performance brief');
      logger.warn('CivitaiAnalyticsBrief', 'POST /analytics/brief failed', message);
      res.status(status).json({ error: message });
    }
  });

  /**
   * POST /api/civitai/models/analytics/briefs/:briefId/followup
   * Asks a scoped follow-up question against a saved brief's frozen analytics digest.
   */
  router.post('/analytics/briefs/:briefId/followup', async (req, res) => {
    try {
      const briefId = Number(req.params.briefId);
      const question = typeof req.body?.question === 'string' ? req.body.question : '';
      const timeZone = typeof req.body?.timeZone === 'string' ? req.body.timeZone : null;
      const brief = await askCivitaiAnalyticsBriefFollowup({ briefId, question, timeZone });
      res.json({ brief });
    } catch (err) {
      const status = err instanceof CivitaiAnalyticsBriefError ? err.status : 500;
      const message = getErrorMessage(err, 'Failed to answer follow-up question');
      logger.warn('CivitaiAnalyticsBrief', 'POST /analytics/briefs/:id/followup failed', message);
      res.status(status).json({ error: message });
    }
  });

  /**
   * DELETE /api/civitai/models/analytics/briefs/:briefId
   * Removes a saved performance brief from SQLite.
   */
  router.delete('/analytics/briefs/:briefId', (req, res) => {
    try {
      const deleted = deleteCivitaiAnalyticsBrief(Number(req.params.briefId));
      if (!deleted) {
        res.status(404).json({ error: 'Saved brief not found' });
        return;
      }
      res.json({ deleted: true });
    } catch (err) {
      const status = err instanceof CivitaiAnalyticsBriefError ? err.status : 500;
      res.status(status).json({ error: getErrorMessage(err, 'Failed to delete saved brief') });
    }
  });

  /**
   * GET /api/civitai/models/analytics/chat?limit=60
   * Lists standalone live-data Advisor chat history alongside live Local LLM readiness.
   */
  router.get('/analytics/chat', async (req, res) => {
    try {
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : 60;
      res.json(await listCivitaiAdvisorChatMessages({ limit }));
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err, 'Failed to load Advisor chat history') });
    }
  });

  /**
   * GET /api/civitai/models/analytics/trends?period=Day|Week|Month&modelType=All|LORA|Checkpoint&domain=civitai.com|civitai.red&refresh=0
   * Returns aggregated hot tags and base models from Civitai's top trending models (cached 15m).
   */
  router.get('/analytics/trends', async (req, res) => {
    try {
      const period = normalizeCivitaiTrendsPeriod(req.query.period);
      const modelType = normalizeCivitaiTrendsModelType(req.query.modelType);
      const domain = normalizeCivitaiTrendsDomain(req.query.domain);
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const data = await getCivitaiTrendsSummary({ period, modelType, domain, forceRefresh });
      res.json(data);
    } catch (err) {
      const message = getErrorMessage(err, 'Failed to load Civitai trends');
      logger.warn('CivitaiTrends', 'GET /analytics/trends failed', message);
      res.status(502).json({ error: message });
    }
  });

  /**
   * POST /api/civitai/models/analytics/chat
   * Answers a question directly against live local SQLite telemetry + read-only lookup tools.
   */
  router.post('/analytics/chat', async (req, res) => {
    try {
      const body = req.body || {};
      const turn = await askCivitaiAdvisorLiveChat({
        question: typeof body.question === 'string' ? body.question : '',
        windowDays: body.days !== undefined ? Number(body.days) : 30,
        modelIdFilter: typeof body.modelId === 'string' ? body.modelId : null,
        timeZone: typeof body.timeZone === 'string' ? body.timeZone : null,
      });
      res.status(201).json({ turn });
    } catch (err) {
      const status = err instanceof CivitaiAnalyticsBriefError ? err.status : 500;
      const message = getErrorMessage(err, 'Failed to answer live Advisor chat question');
      logger.warn('CivitaiAdvisorChat', 'POST /analytics/chat failed', message);
      res.status(status).json({ error: message });
    }
  });

  /**
   * DELETE /api/civitai/models/analytics/chat
   * Clears standalone Advisor live-data chat history for a fresh conversation.
   */
  router.delete('/analytics/chat', (_req, res) => {
    try {
      const cleared = clearCivitaiAdvisorChatMessages();
      res.json({ cleared });
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err, 'Failed to clear Advisor chat history') });
    }
  });

  /**
   * POST /api/civitai/models/analytics/chat/article-draft
   * Drafts a Civitai article from budgeted Advisor chat history up to `turnId` using the Local LLM.
   */
  router.post('/analytics/chat/article-draft', async (req, res) => {
    try {
      const body = req.body || {};
      const draft = await generateArticleDraftFromAdvisorChat({
        turnId: body.turnId !== undefined && body.turnId !== null ? Number(body.turnId) : null,
        tone: normalizeArticleTone(body.tone),
        angleNote: typeof body.angleNote === 'string' ? body.angleNote : null,
        includeChartIds: Array.isArray(body.includeChartIds)
          ? body.includeChartIds.map((id: unknown) => String(id))
          : undefined,
        allowNewCharts: body.allowNewCharts !== false,
      });
      res.status(201).json({ draft });
    } catch (err) {
      const status = err instanceof CivitaiAnalyticsBriefError ? err.status : 500;
      const message = getErrorMessage(err, 'Failed to draft article from Advisor chat');
      logger.warn('CivitaiAdvisorArticleDraft', 'POST /analytics/chat/article-draft failed', message);
      res.status(status).json({ error: message });
    }
  });
}
