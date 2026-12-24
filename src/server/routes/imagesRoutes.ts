import { Router } from 'express';
import { imagesCivitaiRouter } from './imagesCivitaiRoutes.ts';
import { imagesMutationsRouter } from './imagesMutationsRoutes.ts';
import { imagesMediaRouter } from './imagesMediaRoutes.ts';

/**
 * Top-level images router under `/api/images`.
 * Mounts Civitai literal prefixes before generic `/:id` media endpoints.
 */
export const imagesRouter = Router();

imagesRouter.use(imagesCivitaiRouter);
imagesRouter.use(imagesMutationsRouter);
imagesRouter.use(imagesMediaRouter);
