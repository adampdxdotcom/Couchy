import { Router } from 'express';
import { systemConfigRouter } from './systemConfigRoutes.ts';
import { systemOrganizationRouter } from './systemOrganizationRoutes.ts';
import { systemMaintenanceRouter } from './systemMaintenanceRoutes.ts';

/**
 * Top-level system router combining config/scanning, organization metadata,
 * and maintenance/stats/readiness endpoints under `/api`.
 */
export const systemRouter = Router();

systemRouter.use(systemConfigRouter);
systemRouter.use(systemOrganizationRouter);
systemRouter.use(systemMaintenanceRouter);
