import { Router } from 'express';
import {
  CivitaiArticleValidationError,
  getCivitaiArticleDetail,
  listMyCivitaiArticles,
  uploadChartPngToCivitai,
  uploadLocalGalleryImageToCivitai,
  upsertCivitaiArticle,
} from '../services/civitai/articles/civitaiArticlesService.ts';
import { CivitaiTrpcError } from '../services/civitai/core/civitaiTrpcClient.ts';
import { getErrorMessage } from '../utils/httpError.ts';

export const civitaiArticlesRouter = Router();

function statusForError(err: unknown): number {
  if (err instanceof CivitaiArticleValidationError) return 400;
  if (err instanceof CivitaiTrpcError) return Math.min(502, Math.max(400, err.status));
  return 500;
}

/**
 * GET /api/civitai/articles
 * Lists all Draft and Published Civitai articles authored by the connected account.
 */
civitaiArticlesRouter.get('/', async (_req, res) => {
  try {
    const data = await listMyCivitaiArticles();
    res.json(data);
  } catch (err) {
    res.status(statusForError(err)).json({
      error: getErrorMessage(err, 'Failed to load Civitai articles'),
    });
  }
});

/**
 * POST /api/civitai/articles/upload-image
 * Uploads a local Couchy gallery image to Civitai's CDN for inline insertion into an article.
 */
civitaiArticlesRouter.post('/upload-image', async (req, res) => {
  try {
    const localImageId = Number(req.body?.localImageId);
    const result = await uploadLocalGalleryImageToCivitai(localImageId);
    res.json(result);
  } catch (err) {
    res.status(statusForError(err)).json({
      error: getErrorMessage(err, 'Failed to upload gallery image to Civitai'),
    });
  }
});

/**
 * POST /api/civitai/articles/upload-chart-png
 * Uploads a rendered Advisor chart PNG to Civitai's CDN for inline insertion into an article.
 */
civitaiArticlesRouter.post('/upload-chart-png', async (req, res) => {
  try {
    const base64Png = typeof req.body?.base64Png === 'string' ? req.body.base64Png : '';
    const result = await uploadChartPngToCivitai(base64Png);
    res.json(result);
  } catch (err) {
    res.status(statusForError(err)).json({
      error: getErrorMessage(err, 'Failed to upload chart PNG to Civitai'),
    });
  }
});

/**
 * POST /api/civitai/articles/upsert
 * Creates a new Civitai article or updates an existing Draft/Published article.
 */
civitaiArticlesRouter.post('/upsert', async (req, res) => {
  try {
    const result = await upsertCivitaiArticle(req.body || {});
    res.json(result);
  } catch (err) {
    res.status(statusForError(err)).json({
      error: getErrorMessage(err, 'Failed to save Civitai article'),
    });
  }
});

/**
 * GET /api/civitai/articles/:articleId
 * Fetches full editable content, cover image, tags, and stats for a specific article.
 */
civitaiArticlesRouter.get('/:articleId', async (req, res) => {
  try {
    const articleId = Number(req.params.articleId);
    const detail = await getCivitaiArticleDetail(articleId);
    res.json({ article: detail });
  } catch (err) {
    res.status(statusForError(err)).json({
      error: getErrorMessage(err, 'Failed to load Civitai article details'),
    });
  }
});
