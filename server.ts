import express from 'express';
import compression from 'compression';
import path from 'path';
import { appConfig } from './src/server/config.ts';
import { logger } from './src/server/logger.ts';
import {
  apiErrorHandler,
  securityHeadersMiddleware,
} from './src/server/middleware/httpHardening.ts';

async function startServer() {
  const outerApp = express();
  const apiApp = express();
  const frontendApp = express();
  outerApp.disable('x-powered-by');
  apiApp.disable('x-powered-by');
  frontendApp.disable('x-powered-by');
  // Only trust X-Forwarded-For when explicitly configured via TRUST_PROXY
  outerApp.set('trust proxy', appConfig.trustProxy);
  apiApp.set('trust proxy', appConfig.trustProxy);
  frontendApp.set('trust proxy', appConfig.trustProxy);

  outerApp.use(securityHeadersMiddleware);
  // Compress JSON/text API responses >= 1 KB (already-compressed WebP/PNG/ZIP streams are auto-skipped)
  apiApp.use(compression({ threshold: 1024 }));
  apiApp.use(express.json({ limit: '25mb' }));

  const disableHmr = process.env.DISABLE_HMR === 'true';
  let viteServer: import('vite').ViteDevServer | null = null;
  let reconcileTimer: ReturnType<typeof setInterval> | null = null;

  let frontendReadyPromise: Promise<void> | null = null;
  let apiReadyPromise: Promise<void> | null = null;

  const ensureFrontendReady = (): Promise<void> => {
    if (frontendReadyPromise) return frontendReadyPromise;
    frontendReadyPromise = (async () => {
      if (process.env.NODE_ENV !== 'production') {
        const { createServer: createViteServer } = await import('vite');
        const viteInstance = await createViteServer({
          server: {
            middlewareMode: true,
            ...(disableHmr ? { hmr: false, ws: false, watch: null } : {}),
          },
          appType: 'spa',
        });
        viteServer = viteInstance;
        frontendApp.use(viteInstance.middlewares);
      } else {
        const distPath = path.join(process.cwd(), 'dist');
        frontendApp.use(express.static(distPath));
        frontendApp.get('*', (_req, res) => {
          res.sendFile(path.join(distPath, 'index.html'));
        });
      }
      frontendApp.use(apiErrorHandler);
    })();
    return frontendReadyPromise;
  };

  const ensureApiReady = (): Promise<void> => {
    if (apiReadyPromise) return apiReadyPromise;
    apiReadyPromise = (async () => {
      const [
        { runMigrations },
        { syncEnvAdminBootstrap },
        { attachAuthSession, requireAuth },
        { authRouter },
        { imagesRouter },
        { charactersRouter },
        { modelsAndWorkflowsRouter },
        { systemRouter },
        { generationRouter },
        { presetsRouter },
        { civitaiModelsRouter },
        { civitaiArticlesRouter },
        { civitaiBuzzRouter },
        { civitaiShowcaseRouter },
        { civitaiCampaignsRouter },
        { civitaiPromoteRouter },
        { notifyWorkspaceDataChanged },
        { restoreScheduledBackupsFromSettings },
        { rejectWhileDatabaseRestoring },
      ] = await Promise.all([
        import('./src/server/db.ts'),
        import('./src/server/services/authService.ts'),
        import('./src/server/middleware/authMiddleware.ts'),
        import('./src/server/routes/authRoutes.ts'),
        import('./src/server/routes/imagesRoutes.ts'),
        import('./src/server/routes/charactersRoutes.ts'),
        import('./src/server/routes/modelsAndWorkflowsRoutes.ts'),
        import('./src/server/routes/systemRoutes.ts'),
        import('./src/server/routes/generationRoutes.ts'),
        import('./src/server/routes/presetsRoutes.ts'),
        import('./src/server/routes/civitaiModelsRoutes.ts'),
        import('./src/server/routes/civitaiArticlesRoutes.ts'),
        import('./src/server/routes/civitaiBuzzRoutes.ts'),
        import('./src/server/routes/civitaiShowcaseRoutes.ts'),
        import('./src/server/routes/civitaiCampaignsRoutes.ts'),
        import('./src/server/routes/civitaiPromoteRoutes.ts'),
        import('./src/server/services/comfyuiLiveMonitor.ts'),
        import('./src/server/services/backupService.ts'),
        import('./src/server/services/backupRestoreService.ts'),
      ]);

      runMigrations();
      syncEnvAdminBootstrap();
      restoreScheduledBackupsFromSettings();

      // Read-only POST endpoints that must not bump workspaceVersion (e.g. gallery queries, auth)
      const readOnlyApiPostPaths = new Set([
        '/auth/login',
        '/auth/setup',
        '/auth/logout',
        '/auth/change-password',
        '/auth/logout-all',
        '/images/query',
        '/images/export-zip',
        '/comfyui/test',
        '/reproduce/validate',
        '/help/ask',
        '/characters/match-face',
        '/models/resolve-url',
        '/generation/lmstudio/chat',
        '/generation/lmstudio/generate-prompts',
        '/generation/interrogate-image',
        '/generation/civitai-image',
      ]);

      apiApp.use('/api', rejectWhileDatabaseRestoring);
      apiApp.use('/api', attachAuthSession);
      apiApp.use('/api/auth', authRouter);
      apiApp.use('/api', requireAuth);

      apiApp.use('/api', (req, res, next) => {
        if (
          req.method === 'PUT' ||
          req.method === 'PATCH' ||
          req.method === 'DELETE' ||
          (req.method === 'POST' && !readOnlyApiPostPaths.has(req.path))
        ) {
          res.on('finish', () => {
            if (res.statusCode >= 200 && res.statusCode < 400) {
              notifyWorkspaceDataChanged();
            }
          });
        }
        next();
      });

      apiApp.use('/api/images', imagesRouter);
      apiApp.use('/api/characters', charactersRouter);
      apiApp.use('/api/generation', generationRouter);
      apiApp.use('/api/presets', presetsRouter);
      apiApp.use('/api/civitai/models', civitaiModelsRouter);
      apiApp.use('/api/civitai/articles', civitaiArticlesRouter);
      apiApp.use('/api/civitai/buzz', civitaiBuzzRouter);
      apiApp.use('/api/civitai/showcase', civitaiShowcaseRouter);
      apiApp.use('/api/civitai/campaigns', civitaiCampaignsRouter);
      apiApp.use('/api/civitai/promote', civitaiPromoteRouter);
      apiApp.use('/api', modelsAndWorkflowsRouter);
      apiApp.use('/api', systemRouter);

      // Final error middleware prevents Express from leaking raw HTML stack traces
      apiApp.use(apiErrorHandler);
    })();
    return apiReadyPromise;
  };

  // Decouple /api/* from frontend SPA/Vite startup so neither blocks the other during cold boot
  outerApp.use(async (req, res, next) => {
    try {
      if (req.path === '/api' || req.path.startsWith('/api/')) {
        await ensureApiReady();
        apiApp(req, res, next);
      } else {
        await ensureFrontendReady();
        frontendApp(req, res, next);
      }
    } catch (err) {
      next(err);
    }
  });
  outerApp.use(apiErrorHandler);

  // Bind the HTTP socket immediately before loading heavy route/Vite modules
  const httpServer = outerApp.listen(appConfig.port, '0.0.0.0', () => {
    logger.info('Server', `Couchy listening on http://0.0.0.0:${appConfig.port}`);
    logger.info('Server', `Watching ComfyUI Output Directory: ${appConfig.comfyuiOutputDir}`);
    logger.info('Server', `WebP Thumbnail Cache (384px long-side): ${appConfig.thumbnailPath}`);
    logger.info('Server', `Local Models Directory: ${appConfig.localModelsDir}`);
    logger.info('Server', `Rotating Log File: ${logger.logFilePath}`);

    // Yield one event-loop turn so port probes succeed immediately, then warm Vite first so
    // cold-start readiness probes on `/` are never starved by heavy API route transpilation.
    setImmediate(() => {
      const frontendBoot = ensureFrontendReady();
      const apiBoot = frontendBoot.then(() => ensureApiReady());

      frontendBoot.catch((err) => {
        logger.error('Server', 'Frontend initialization failed', err);
        httpServer.close(() => process.exit(1));
      });
      apiBoot.catch((err) => {
        logger.error('Server', 'API initialization failed', err);
        httpServer.close(() => process.exit(1));
      });

      // Start background watchers and directory reconciliation only after API/DB init completes
      apiBoot
        .then(async () => {
          try {
            const [
              {
                backfillMissingImagePrompts,
                runBackgroundThumbnailMigration,
                runDirectoryScan,
                startFilesystemWatcher,
                startThumbnailHealthScheduler,
                stopFilesystemWatcher,
                stopThumbnailHealthScheduler,
              },
              { syncModelInventory },
              { startModelFilesystemWatcher, stopModelFilesystemWatcher },
              { ensureComfyUiWsMonitor },
              { stopComfyUiWsMonitor },
              {
                controlVisualTaggerQueue,
                getTaggerSettings,
                isTaggerModelDownloaded,
                startVisualTaggerQueue,
              },
              { startDownloadScheduler, stopDownloadScheduler },
              {
                scanAndCleanCopiedDownloads,
                startModelCleanupScheduler,
                stopModelCleanupScheduler,
              },
              { startLoraHeadshotWatcher, stopLoraHeadshotWatcher },
              { startCivitaiActivityScheduler, stopCivitaiActivityScheduler },
              { startCivitaiShowcaseScheduler, stopCivitaiShowcaseScheduler },
              { isDatabaseRestoring, registerRestoreLifecycleHooks },
            ] = await Promise.all([
              import('./src/server/services/scannerService.ts'),
              import('./src/server/services/modelInventoryService.ts'),
              import('./src/server/services/modelWatcherService.ts'),
              import('./src/server/services/comfyuiLiveMonitor.ts'),
              import('./src/server/services/liveMonitor/comfyuiTransportMonitor.ts'),
              import('./src/server/services/visualTaggerService.ts'),
              import('./src/server/services/downloadSchedulerService.ts'),
              import('./src/server/services/modelCleanupService.ts'),
              import('./src/server/services/characterDownloadAutomationService.ts'),
              import('./src/server/services/civitai/sync/civitaiActivitySyncService.ts'),
              import('./src/server/services/civitai/showcase/civitaiShowcaseSchedulerService.ts'),
              import('./src/server/services/backupRestoreService.ts'),
            ]);

            const startReconcileTimer = () => {
              if (reconcileTimer) clearInterval(reconcileTimer);
              reconcileTimer = setInterval(() => {
                runDirectoryScan('reconcile').catch(() => {});
                syncModelInventory().catch(() => {});
              }, 5 * 60 * 1000);
            };

            // Pause background writers cleanly during an in-process SQLite restore, then resume & reconcile
            registerRestoreLifecycleHooks({
              pauseBackgroundServices: async () => {
                if (reconcileTimer) {
                  clearInterval(reconcileTimer);
                  reconcileTimer = null;
                }
                try {
                  controlVisualTaggerQueue('pause');
                } catch {
                  // ignore if tagger is idle
                }
                await Promise.all([
                  Promise.resolve(stopCivitaiActivityScheduler()).catch(() => {}),
                  Promise.resolve(stopCivitaiShowcaseScheduler()).catch(() => {}),
                  Promise.resolve(stopModelFilesystemWatcher()).catch(() => {}),
                  Promise.resolve(stopComfyUiWsMonitor()).catch(() => {}),
                  Promise.resolve(stopThumbnailHealthScheduler()).catch(() => {}),
                  Promise.resolve(stopFilesystemWatcher()).catch(() => {}),
                  Promise.resolve(stopDownloadScheduler()).catch(() => {}),
                  Promise.resolve(stopModelCleanupScheduler()).catch(() => {}),
                  Promise.resolve(stopLoraHeadshotWatcher()).catch(() => {}),
                ]);
              },
              resumeBackgroundServices: async () => {
                startFilesystemWatcher();
                startModelFilesystemWatcher();
                ensureComfyUiWsMonitor();
                startDownloadScheduler();
                startLoraHeadshotWatcher();
                startModelCleanupScheduler();
                startCivitaiActivityScheduler();
                startCivitaiShowcaseScheduler();
                startThumbnailHealthScheduler();
                startReconcileTimer();
                if (getTaggerSettings().enabled && isTaggerModelDownloaded()) {
                  startVisualTaggerQueue().catch(() => {});
                }
                // Reconcile restored DB entries against files currently on disk
                runDirectoryScan('reconcile').catch(() => {});
                syncModelInventory().catch(() => {});
              },
            });

            backfillMissingImagePrompts(false);
            startFilesystemWatcher();
            startModelFilesystemWatcher();
            ensureComfyUiWsMonitor();
            startDownloadScheduler();
            startLoraHeadshotWatcher();
            startModelCleanupScheduler();
            startCivitaiActivityScheduler();
            startCivitaiShowcaseScheduler();

            await runBackgroundThumbnailMigration();
            if (isDatabaseRestoring()) return;
            startThumbnailHealthScheduler();
            await syncModelInventory();
            if (isDatabaseRestoring()) return;
            await scanAndCleanCopiedDownloads().catch(() => {});
            if (isDatabaseRestoring()) return;
            await runDirectoryScan('incremental');
            if (isDatabaseRestoring()) return;
            if (getTaggerSettings().enabled && isTaggerModelDownloaded()) {
              startVisualTaggerQueue().catch(() => {});
            }

            startReconcileTimer();
          } catch (err) {
            logger.error('Server', 'Background startup scan error', err);
          }
        })
        .catch(() => {
          // Core init errors are handled by the top-level Promise.all error handler above
        });
    });
  });

  httpServer.on('error', (err) => {
    logger.error('Server', 'HTTP server listen error', err);
    process.exit(1);
  });

  let isShuttingDown = false;
  const shutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    logger.info('Server', `Received ${signal}, shutting down cleanly...`);

    if (reconcileTimer) {
      clearInterval(reconcileTimer);
      reconcileTimer = null;
    }

    await Promise.all([
      import('./src/server/services/civitai/sync/civitaiActivitySyncService.ts')
        .then((m) => m.stopCivitaiActivityScheduler())
        .catch(() => {}),
      import('./src/server/services/civitai/showcase/civitaiShowcaseSchedulerService.ts')
        .then((m) => m.stopCivitaiShowcaseScheduler())
        .catch(() => {}),
      import('./src/server/services/modelWatcherService.ts')
        .then((m) => m.stopModelFilesystemWatcher())
        .catch(() => {}),
      import('./src/server/services/liveMonitor/comfyuiTransportMonitor.ts')
        .then((m) => m.stopComfyUiWsMonitor())
        .catch(() => {}),
      import('./src/server/services/scannerService.ts')
        .then((m) => {
          m.stopThumbnailHealthScheduler();
          return m.stopFilesystemWatcher();
        })
        .catch(() => {}),
      import('./src/server/services/downloadSchedulerService.ts')
        .then((m) => m.stopDownloadScheduler())
        .catch(() => {}),
      import('./src/server/services/modelCleanupService.ts')
        .then((m) => m.stopModelCleanupScheduler())
        .catch(() => {}),
      import('./src/server/services/characterDownloadAutomationService.ts')
        .then((m) => m.stopLoraHeadshotWatcher())
        .catch(() => {}),
      import('./src/server/services/backupService.ts')
        .then((m) => m.stopScheduledBackups())
        .catch(() => {}),
    ]);

    // Stop accepting new HTTP connections and wait briefly for in-flight requests to drain
    await new Promise<void>((resolve) => {
      const forceTimeout = setTimeout(resolve, 5000);
      httpServer.close(() => {
        clearTimeout(forceTimeout);
        resolve();
      });
      if (typeof httpServer.closeIdleConnections === 'function') {
        httpServer.closeIdleConnections();
      }
    });

    if (viteServer) {
      await viteServer.close().catch(() => {});
    }

    // Close SQLite cleanly so WAL checkpoints before container exit
    await import('./src/server/db.ts')
      .then(({ db }) => {
        if (db.open) db.close();
      })
      .catch(() => {});

    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

startServer().catch((err) => {
  logger.error('Server', 'Failed to start Couchy server', err);
  process.exit(1);
});
