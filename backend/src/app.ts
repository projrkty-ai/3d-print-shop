import express, { Router } from 'express';
import { randomUUID } from 'node:crypto';
import cors from 'cors';
import { fileURLToPath } from 'node:url';
import { adminAuth } from './auth';
import { t } from './i18n';
import type { Storage } from './storage';
import { errorHandler, HttpError, notFound } from './http';
import { createMailer, type Mailer } from './mail/mailer';
import { emailTemplatesRouter } from './routes/emailTemplates';
import { legacyCustomOrdersRouter, legacyProjectOrdersRouter } from './routes/legacyOrders';
import { modelFilesRouter } from './routes/modelFiles';
import { ordersRouter } from './routes/orders';
import { productsRouter } from './routes/products';
import { mediaFilesRouter } from './routes/mediaFiles';
import { reportsRouter } from './routes/reports';
import { reviewsRouter } from './routes/reviews';
import { sharedConfigurationsRouter } from './routes/sharedConfigurations';
import { productAssetsRouter } from './routes/productAssets';
import { modelSearchRouter } from './routes/modelSearch';
import { settingsRouter } from './routes/settings';
import { printersRouter } from './routes/printers';
import { printerModelsRouter } from './routes/printerModels';
import { printSettingsRouter } from './routes/printSettings';
import { projectProductsRouter } from './routes/projectProducts';
import { uploadsRouter } from './routes/uploads';
import { modelSearchFromEnv, type ModelSearch } from './modelSearch';

const randomRequestId = () => randomUUID();

interface AppOptions {
  db: Storage;
  adminToken: string;
  allowedOrigins?: string[];
  /** Sends emails to customers; without one, sending is reported as not configured. */
  mailer?: Mailer;
  /** External model search; defaults to the sources configured in the environment. */
  modelSearch?: ModelSearch;
}

export function createApp({
  db, adminToken, allowedOrigins = [], mailer = createMailer({ from: 'PrintForge <no-reply@localhost>' }), modelSearch = modelSearchFromEnv(),
}: AppOptions) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);
  app.use((req, res, next) => {
    const requestId = req.headers['x-request-id'];
    const id = typeof requestId === 'string' && requestId.length <= 128 ? requestId : randomRequestId();
    res.setHeader('X-Request-ID', id);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    next();
  });
  const auth = adminAuth(adminToken);
  app.use(cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) callback(null, true);
      else callback(new HttpError(403, t('originForbidden')));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-File-Name', 'X-Request-ID'],
    // Downloads of project files name the file and its format (frontends on another origin read them).
    exposedHeaders: ['X-Total-Count', 'X-Request-ID', 'Retry-After', 'Content-Disposition', 'X-Model-Format'],
  }));
  const publicHits = new Map<string, { count: number; resetAt: number }>();
  let nextSweep = 0;
  app.use('/api', (req, res, next) => {
    const path = req.path.toLowerCase();
    const shared = /^\/shared-configurations(?:\/|$)/.test(path);
    const sharedWrite = shared && req.method === 'POST';
    const login = /^\/admin\/login\/?$/.test(path);
    const group = login ? 'login' : shared ? `shared-${sharedWrite ? 'write' : 'read'}` : 'api';
    const key = `${req.ip}:${group}`;
    const now = Date.now();
    if (now >= nextSweep) {
      for (const [entryKey, entry] of publicHits) {
        if (entry.resetAt <= now) publicHits.delete(entryKey);
      }
      nextSweep = now + 60_000;
    }
    const hit = publicHits.get(key);
    if (!hit || hit.resetAt <= now) {
      if (publicHits.size >= 100_000) publicHits.delete(publicHits.keys().next().value!);
      publicHits.set(key, { count: 1, resetAt: now + 60_000 });
      return next();
    }
    hit.count += 1;
    if (hit.count > (login || sharedWrite ? 10 : 300)) {
      res.setHeader('Retry-After', String(Math.ceil((hit.resetAt - now) / 1000)));
      throw new HttpError(429, t('tooManyRequests'));
    }
    next();
  });
  app.use('/models', express.static(fileURLToPath(new URL('../public/models', import.meta.url))));

  const api = Router();
  api.post('/admin/login', express.json({ limit: '1kb' }), (req, res) => auth.login(req, res));
  // Orders can carry a few customer texture images (downscaled data URLs).
  api.use(express.json({ limit: '10mb' }));
  api.get('/health', (_req, res) => {
    res.json({ ok: true });
  });
  /** Lets the admin UI check a token without loading any data. */
  api.post('/admin/logout', auth.requireAdmin, (req, res) => auth.logout(req, res));
  api.get('/admin/session', auth.requireAdmin, (_req, res) => {
    res.status(204).end();
  });
  api.use('/products', productsRouter(db, auth));
  api.use('/product-assets', productAssetsRouter(db));
  api.use('/orders', ordersRouter(db, mailer, modelSearch, auth));
  api.use('/uploads', uploadsRouter(db));
  api.use('/email-templates', emailTemplatesRouter(db, mailer, auth));
  api.use('/print-settings', printSettingsRouter(db, auth));
  api.use('/project-products', projectProductsRouter(db, modelSearch, auth));
  api.use('/reports', reportsRouter(db, auth));
  api.use('/reviews', reviewsRouter(db, auth));
  api.use('/shared-configurations', sharedConfigurationsRouter(db));
  api.use('/model-files', modelFilesRouter(db, auth));
  api.use('/media-files', mediaFilesRouter(db, auth));
  api.use('/settings', settingsRouter(db, auth));
  api.use('/printers', printersRouter(db, auth));
  api.use('/printer-models', printerModelsRouter(db, auth));
  api.use('/model-search', modelSearchRouter(modelSearch));
  // Former order endpoints of storefronts with separate order kinds.
  api.use('/custom-orders', legacyCustomOrdersRouter(db, modelSearch));
  api.use('/project-orders', legacyProjectOrdersRouter(db, modelSearch));
  api.use(() => {
    throw notFound('Endpoint');
  });
  api.use(errorHandler);
  app.use('/api', api);

  app.use((_req, _res, next) => next(notFound('Endpoint')));
  app.use(errorHandler);

  return app;
}
