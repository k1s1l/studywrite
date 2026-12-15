import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import type { Container } from '../../container';
import { logger } from '../../utils/logger';
import { ah, COOKIE_NAME, parse, requireAuth, type AdminRequest } from '../middleware';

const loginBody = z.object({ username: z.string().min(1).max(100), password: z.string().min(1).max(200) });
const SESSION_HOURS = 12;

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function authRoutes(c: Container): Router {
  const r = Router();
  const { config } = c;
  const loginLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 10,
    skipSuccessfulRequests: true, // считаем только неудачные попытки
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Слишком много попыток входа. Повторите через 15 минут.' },
  });

  r.post(
    '/login',
    loginLimiter,
    ah(async (req, res) => {
      const { username, password } = parse(loginBody, req.body);
      // bcrypt выполняется всегда — время ответа не раскрывает, существует ли логин
      const passOk = await bcrypt.compare(password, config.adminPasswordHash);
      const userOk = safeEqual(username, config.adminUsername);
      if (!passOk || !userOk) {
        logger.warn({ ip: req.ip }, 'неудачная попытка входа в админ-панель');
        return void res.status(401).json({ error: 'Неверный логин или пароль' });
      }
      const token = jwt.sign({ sub: username }, config.jwtSecret, { algorithm: 'HS256', expiresIn: `${SESSION_HOURS}h` });
      res.cookie(COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: 'strict',
        secure: config.cookieSecure,
        maxAge: SESSION_HOURS * 3600_000,
        path: '/',
      });
      res.json({ ok: true, username });
    }),
  );

  r.post('/logout', (_req, res) => {
    res.clearCookie(COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
  });

  r.get('/me', requireAuth(config.jwtSecret), (req, res) => {
    res.json({ username: (req as AdminRequest).admin!.username });
  });
  return r;
}
