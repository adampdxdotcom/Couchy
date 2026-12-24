import { Router } from 'express';
import { charactersAssociationsRouter } from './charactersAssociationsRoutes.ts';
import { charactersCrudRouter } from './charactersCrudRoutes.ts';
import { charactersLifecycleRouter } from './charactersLifecycleRoutes.ts';

/**
 * Top-level characters router under `/api/characters`.
 * Literal action routes are mounted before parameterized `/:id` handlers.
 */
export const charactersRouter = Router();

charactersRouter.use(charactersAssociationsRouter);
charactersRouter.use(charactersCrudRouter);
charactersRouter.use(charactersLifecycleRouter);
