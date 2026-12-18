import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import multer from 'multer';
import { z } from 'zod';
import type { Container } from '../container';
import { HandError } from '../handwriting/HandwritingService';
import { logger } from '../utils/logger';

const MAX_PHOTO_MB = 15;
const MAX_TEXT = 20_000;

const renderSchema = z.object({
  text: z.string().max(MAX_TEXT, `Не більше ${MAX_TEXT} символів за раз`),
  output: z.enum(['preview', 'pdf', 'images']).default('preview'),
  look: z
    .object({
      style: z.enum(['flat', 'photo']).default('flat'),
      surface: z.enum(['wood', 'darkwood', 'white']).default('wood'),
    })
    .default({}),
  options: z
    .object({
      paper: z.enum(['squares', 'lines', 'blank']).default('squares'),
      format: z.enum(['a4', 'notebook']).default('a4'),
      ink: z.enum(['blue', 'black', 'violet']).default('blue'),
      letterSize: z.coerce.number().min(2).max(6).default(3),
      messiness: z.coerce.number().min(0).max(1).default(0.5),
      seed: z.coerce.number().int().min(1).max(1_000_000).default(1),
    })
    .default({}),
});

type Handler = (req: Request, res: Response) => Promise<unknown>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => void fn(req, res).catch(next);
const token = (req: Request) => String(req.header('x-profile-token') ?? '');

/** Публичный сайт «Ваш почерк»: шаблон → фото → текст вашим почерком. Отдельный порт и адрес от админки. */
export function createSiteApp(c: Container): Express {
  const hw = c.handwriting;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: null,
        },
      },
    }),
  );

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_PHOTO_MB * 1024 * 1024, files: 3, fields: 5 },
  });
  const photos = (req: Request) => ((req.files as Express.Multer.File[] | undefined) ?? []).map((f) => ({ name: f.originalname, data: f.buffer }));
  const limiter = (windowMin: number, limit: number) =>
    rateLimit({ windowMs: windowMin * 60_000, limit, standardHeaders: true, legacyHeaders: false, message: { error: 'Забагато запитів, спробуйте трохи пізніше' } });

  const api = express.Router();
  api.use(express.json({ limit: '200kb' }));
  api.use(limiter(1, 120));

  api.get(
    '/template.pdf',
    wrap(async (_req, res) => {
      const pdf = await hw.templatePdfBytes();
      res.type('application/pdf').setHeader('Content-Disposition', 'attachment; filename="shablon-pocherku.pdf"');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(Buffer.from(pdf));
    }),
  );

  api.post(
    '/profiles',
    limiter(60, 15),
    upload.array('photos', 3),
    wrap(async (req, res) => {
      const list = photos(req);
      if (!list.length) throw new HandError('Додайте фото заповненого шаблону');
      const r = await hw.create(list, req.body?.consent === 'true');
      res.status(r.info ? 201 : 422).json(r);
    }),
  );

  api.get('/profiles/:id', wrap(async (req, res) => res.json(await hw.info(req.params.id, token(req)))));

  api.post(
    '/profiles/:id/pages',
    limiter(60, 30),
    upload.array('photos', 3),
    wrap(async (req, res) => {
      const list = photos(req);
      if (!list.length) throw new HandError('Додайте фото заповненого шаблону');
      res.json(await hw.addPages(req.params.id, token(req), list));
    }),
  );

  api.get(
    '/profiles/:id/alphabet.png',
    wrap(async (req, res) => {
      res.type('image/png').setHeader('Cache-Control', 'no-store');
      res.send(await hw.alphabet(req.params.id, token(req)));
    }),
  );

  api.post(
    '/profiles/:id/render',
    limiter(10, 120),
    wrap(async (req, res) => {
      const parsed = renderSchema.safeParse(req.body);
      if (!parsed.success) throw new HandError(parsed.error.issues[0]?.message ?? 'Невірні дані');
      const { text, output, options, look } = parsed.data;
      const r = await hw.render(req.params.id, token(req), text, options, output, look);
      res.setHeader('X-Missing-Chars', encodeURIComponent(r.missing.join('')));
      res.setHeader('X-Truncated', String(r.truncated));
      if (r.kind === 'pdf') {
        res.type('application/pdf').setHeader('Content-Disposition', 'attachment; filename="pocherk.pdf"');
        res.send(Buffer.from(r.pdf));
      } else if (r.kind === 'jpg') {
        res.type('image/jpeg').setHeader('Content-Disposition', 'attachment; filename="pocherk.jpg"');
        res.send(r.data);
      } else if (r.kind === 'zip') {
        res.type('application/zip').setHeader('Content-Disposition', 'attachment; filename="pocherk.zip"');
        res.send(r.data);
      } else {
        res.json({ previews: r.previews, missing: r.missing, truncated: r.truncated, pages: r.pages });
      }
    }),
  );

  api.delete(
    '/profiles/:id',
    wrap(async (req, res) => {
      await hw.remove(req.params.id, token(req));
      res.status(204).end();
    }),
  );
  api.use((_req, res) => void res.status(404).json({ error: 'Не знайдено' }));
  app.use('/api', api);

  app.use(express.static(path.resolve(__dirname, '../../site'), { index: 'index.html', maxAge: '1h' }));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HandError) return void res.status(err.status).json({ error: err.message });
    if (err instanceof multer.MulterError) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? `Фото більше ${MAX_PHOTO_MB} МБ` : err.code === 'LIMIT_FILE_COUNT' ? 'Не більше 3 фото за раз' : 'Помилка завантаження';
      return void res.status(400).json({ error: msg });
    }
    logger.error({ err }, 'site: unhandled error');
    res.status(500).json({ error: 'Щось пішло не так. Спробуйте ще раз.' });
  });
  return app;
}
