import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import multer from 'multer';
import { requireAppHeader, requireUser } from './auth/service.js';
import { config, ROOT } from './config.js';
import { AppError } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { adminRoutes } from './routes/admin.js';
import { accountRoutes, publicRoutes } from './routes/auth.js';
import { contactRoutes } from './routes/contacts.js';
import { limit } from './routes/http.js';
import { scanRoutes } from './routes/scans.js';

/** Turn library errors into messages people can act on. Null means unexpected. */
function describe(error: unknown): AppError | null {
  if (error instanceof AppError) return error;
  if (error instanceof multer.MulterError) {
    return error.code === 'LIMIT_FILE_SIZE' ? new AppError(413, 'too_large', `Photos can be up to ${config.MAX_IMAGE_MB} MB.`) : new AppError(400, 'bad_upload', 'The upload was not valid.');
  }
  const type = (error as { type?: string } | null)?.type;
  if (type === 'entity.parse.failed') return new AppError(400, 'bad_json', 'The request was not valid JSON.');
  if (type === 'entity.too.large') return new AppError(413, 'too_large', 'The request is too large.');
  return null;
}

export function createApp() {
  const app = express();
  app.set('trust proxy', config.TRUST_PROXY);
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"], imgSrc: ["'self'", 'blob:', 'data:'], mediaSrc: ["'self'", 'blob:'], styleSrc: ["'self'", "'unsafe-inline'"],
        connectSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'self'"], formAction: ["'self'"], frameAncestors: ["'none'"],
      },
    },
    strictTransportSecurity: config.COOKIE_SECURE,
  }));
  app.use((req, res, next) => {
    res.set('permissions-policy', 'camera=(self), microphone=(), geolocation=()');
    const started = performance.now();
    const { path: url } = req; // never the query string: it can hold search text or sign-in tokens
    res.on('finish', () => logger.info({ method: req.method, path: url, status: res.statusCode, ms: Math.round(performance.now() - started), user: req.user && String(req.user._id) }, 'request'));
    next();
  });

  const api = Router();
  api.use(requireAppHeader, publicRoutes);
  api.use(requireUser, limit(400, 60_000), accountRoutes, scanRoutes, contactRoutes, adminRoutes);
  app.use('/api', (_req, res, next) => { res.set('cache-control', 'no-store'); next(); }, express.json({ limit: '200kb' }));
  app.use('/api/v1/cardcapture', api);
  app.use('/api', () => { throw new AppError(404, 'not_found', 'There is nothing at this address.'); });

  // On your own computer this also serves the built frontend. Online, Vercel does that.
  const web = path.join(ROOT, '../frontend/dist');
  if (existsSync(web)) {
    app.use(express.static(web, {
      index: false,
      setHeaders: (res, file) => { res.set('cache-control', path.dirname(file).endsWith('assets') ? 'public, max-age=31536000, immutable' : 'no-cache'); },
    }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || path.extname(req.path)) return next();
      res.set('cache-control', 'no-cache').sendFile(path.join(web, 'index.html'));
    });
  }

  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    const known = describe(error);
    if (!known) logger.error({ err: error, method: req.method, path: req.path }, 'Unexpected error');
    if (res.headersSent) { res.end(); return; }
    const { status, code, message, details } = known ?? new AppError(500, 'server_error', 'Something went wrong on our side. Try again.');
    res.status(status).json({ error: { code, message, ...details } });
  });
  return app;
}
