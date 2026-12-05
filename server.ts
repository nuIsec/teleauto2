import path from 'node:path';
import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';
import next from 'next';
import { loadConfig, validateStartupConfig } from './server/src/config/env.ts';
import { getDatabase } from './server/src/database/index.ts';
import { CampaignWorker } from './server/src/jobs/campaignWorker.ts';
import { DirectMemberWorker } from './server/src/jobs/directMemberWorker.ts';
import { RetrievalWorker } from './server/src/jobs/retrievalWorker.ts';
import {
  apiRateLimiter,
  attachAuthUser,
  createSecurityHeadersMiddleware,
  verifyCsrfOrigin,
} from './server/src/middleware/security.ts';
import { getMtprotoManager } from './server/src/integrations/telegramMtproto.ts';
import { createAdminRouter } from './server/src/routes/adminRoutes.ts';
import { createAuthRouter } from './server/src/routes/authRoutes.ts';
import { createDirectCampaignRouter } from './server/src/routes/directCampaignRoutes.ts';
import { createMtprotoRouter } from './server/src/routes/mtprotoRoutes.ts';
import { createPublicRouter } from './server/src/routes/publicRoutes.ts';
import { createTelegramRouter } from './server/src/routes/telegramRoutes.ts';
import { createTelegramWebhookRouter } from './server/src/routes/telegramWebhookRoutes.ts';
import { createUserRouter } from './server/src/routes/userRoutes.ts';
import {
  requestIdMiddleware,
  sanitizeClientErrorMessage,
} from './server/src/utils/errors.ts';
import { logStructured } from './server/src/utils/logger.ts';

export function createApiApp(): Express {
  const cfg = loadConfig();
  const app = express();

  app.set('trust proxy', cfg.trustProxy);
  app.disable('x-powered-by');

  app.use(createSecurityHeadersMiddleware());
  app.use('/api', requestIdMiddleware);
  app.use('/api', cookieParser());
  app.use('/api', express.json({ limit: '2mb' }));
  app.use('/api', express.urlencoded({ extended: false, limit: '2mb' }));
  app.use('/api', apiRateLimiter);
  app.use('/api', verifyCsrfOrigin);
  app.use('/api', attachAuthUser);

  // Serve generated and uploaded static visual assets cleanly
  app.use(
    '/src/assets/images',
    express.static(path.resolve(process.cwd(), 'src/assets/images')),
  );
  app.use(
    '/uploads',
    express.static(path.resolve(process.cwd(), 'data/uploads'), {
      maxAge: '7d',
    }),
  );

  // Mount modular REST API routers
  app.use('/api', createPublicRouter());
  app.use('/api', createAuthRouter());
  app.use('/api', createTelegramWebhookRouter());
  app.use('/api', createMtprotoRouter());
  app.use('/api', createTelegramRouter());
  app.use('/api', createDirectCampaignRouter());
  app.use('/api/admin', createAdminRouter());
  app.use('/api', createUserRouter());

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      const errObj = err as { type?: string; name?: string; message?: string };
      const isMalformedJson = errObj?.type === 'entity.parse.failed';
      const isUploadError =
        errObj?.name === 'MulterError' ||
        (typeof errObj?.message === 'string' &&
          errObj.message.includes('Only .csv or .txt files are permitted'));
      const statusCode = isMalformedJson || isUploadError ? 400 : 500;

      logStructured('error', 'unhandled_express_error', {
        statusCode,
        error: err,
      });

      if (res.headersSent) return;
      const clientMessage = isMalformedJson
        ? 'Invalid JSON request body.'
        : isUploadError
          ? sanitizeClientErrorMessage(
              err,
              'Invalid file upload request.',
              cfg.isProduction,
            )
          : sanitizeClientErrorMessage(
              err,
              'An unexpected server error occurred.',
              cfg.isProduction,
            );
      res.status(statusCode).json({ error: clientMessage });
    },
  );

  return app;
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const validation = validateStartupConfig(cfg);
  for (const err of validation.errors) {
    logStructured('error', 'config_validation_error', { message: err });
  }
  for (const warn of validation.warnings) {
    logStructured('warn', 'config_validation_warning', { message: warn });
  }
  if (validation.errors.length > 0) {
    process.exit(1);
  }

  // Initialize MySQL database connection (or local fallback when unset), run migrations, and seed initial plans/settings
  const conn = await getDatabase();

  const dev = !cfg.isProduction;
  const nextApp = next({ dev, hostname: cfg.host, port: cfg.port });
  await nextApp.prepare();
  const nextHandler = nextApp.getRequestHandler();

  const app = createApiApp();

  // Pass non-API routes to Next.js App Router (Express 5 regex wildcard)
  app.all(/.*/, (req, res) => {
    void nextHandler(req, res);
  });

  const worker = new CampaignWorker(conn);
  worker.start(1500);

  const directWorker = new DirectMemberWorker(conn);
  directWorker.start(1500);

  const retrievalWorker = new RetrievalWorker(conn);
  retrievalWorker.start(1500);

  const server = app.listen(cfg.port, cfg.host, () => {
    logStructured('info', 'server_listening', {
      host: cfg.host,
      port: cfg.port,
      nodeEnv: cfg.nodeEnv,
      databaseDriver: conn.driver,
    });
  });

  const shutdown = async (signal: string) => {
    logStructured('info', 'graceful_shutdown_start', { signal });
    await Promise.all([
      worker.stop(),
      directWorker.stop(),
      retrievalWorker.stop(),
      getMtprotoManager(conn).shutdownAll(),
    ]);
    server.close(() => {
      void conn
        .close()
        .catch(() => {
          // ignore close error
        })
        .finally(() => {
          logStructured('info', 'graceful_shutdown_complete', { signal });
          process.exit(0);
        });
    });
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

// Only boot the HTTP server when invoked directly as entrypoint
const isDirectExecution =
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'));

if (isDirectExecution) {
  void main().catch((err) => {
    logStructured('error', 'fatal_startup_error', {
      error: err,
    });
    process.exit(1);
  });
}
