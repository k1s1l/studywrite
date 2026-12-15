import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import type { Container } from '../container';
import { authRoutes } from './routes/auth';
import { catalogRoutes } from './routes/catalog';
import { orderRoutes } from './routes/orders';
import { peopleRoutes } from './routes/people';
import { plotterRoutes } from './routes/plotter';
import { csrfGuard, errorHandler, requireAuth } from './middleware';

export function createAdminApp(c: Container): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // за reverse proxy (nginx/caddy) — корректный IP для rate-limit

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          frameSrc: ["'self'"],
          objectSrc: ["'self'"],
          frameAncestors: ["'self'"],
          upgradeInsecureRequests: null,
        },
      },
    }),
  );
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  const api = express.Router();
  api.use(rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: true, legacyHeaders: false, message: { error: 'Слишком много запросов' } }));
  api.use(csrfGuard);
  api.use('/auth', authRoutes(c));
  api.use(requireAuth(c.config.jwtSecret)); // всё ниже — только для администратора
  api.use('/orders', orderRoutes(c));
  api.use('/plotter', plotterRoutes(c));
  api.use(catalogRoutes(c));
  api.use(peopleRoutes(c));
  api.use((_req, res) => void res.status(404).json({ error: 'Не найдено' }));
  app.use('/api', api);

  const panelDir = path.resolve(__dirname, '../../admin-panel');
  app.use(express.static(panelDir, { index: 'index.html', maxAge: 0 }));
  app.use(errorHandler);
  return app;
}
