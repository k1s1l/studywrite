import type { NextFunction, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import { MulterError } from 'multer';
import { z, ZodError } from 'zod';
import { AppError } from '../../utils/errors';
import { logger } from '../../utils/logger';

export const COOKIE_NAME = 'sw_admin';

export interface AdminRequest extends Request {
  admin?: { username: string };
}

export const ah =
  (fn: (req: AdminRequest, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) =>
    void fn(req as AdminRequest, res, next).catch(next);

export function requireAuth(secret: string): RequestHandler {
  return (req, res, next) => {
    const token = req.cookies?.[COOKIE_NAME];
    if (!token) return void res.status(401).json({ error: 'Требуется вход' });
    try {
      const payload = jwt.verify(token, secret, { algorithms: ['HS256'] }) as { sub: string };
      (req as AdminRequest).admin = { username: payload.sub };
      next();
    } catch {
      res.status(401).json({ error: 'Сессия истекла, войдите снова' });
    }
  };
}

/** Защита от CSRF: изменяющие запросы обязаны нести кастомный заголовок (браузер не отправит его с чужого сайта без CORS). */
export const csrfGuard: RequestHandler = (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('x-requested-with') !== 'studywrite') return void res.status(403).json({ error: 'Запрос отклонён (CSRF)' });
  next();
};

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  return schema.parse(data);
}

export const idParam = z.coerce.number().int().positive();

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof ZodError) {
    res.status(400).json({ error: err.issues.map((i) => `${i.path.join('.') || 'тело'}: ${i.message}`).join('; ') });
    return;
  }
  if (err instanceof AppError) {
    res.status(err.httpStatus).json({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof MulterError) {
    res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Файл больше 10 МБ' : `Ошибка загрузки: ${err.message}` });
    return;
  }
  if ((err as { type?: string })?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Некорректный JSON' });
    return;
  }
  logger.error({ err }, 'ошибка админ-API');
  res.status(500).json({ error: 'Внутренняя ошибка сервера' });
}
