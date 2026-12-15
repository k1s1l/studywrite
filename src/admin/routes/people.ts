import { Router } from 'express';
import { z } from 'zod';
import type { Container } from '../../container';
import { STATUS_LABELS, TRANSITIONS, USER_CANCELLABLE } from '../../types';
import { ah, idParam, parse } from '../middleware';

const listQuery = z.object({
  q: z.string().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export function peopleRoutes(c: Container): Router {
  const r = Router();

  r.get('/users', ah(async (req, res) => void res.json(await c.users.list(parse(listQuery, req.query)))));
  r.post('/users/:id/block', ah(async (req, res) => {
    const { isBlocked } = parse(z.object({ isBlocked: z.boolean() }), req.body);
    res.json(await c.users.setBlocked(parse(idParam, req.params.id), isBlocked));
  }));

  r.get('/support/threads', ah(async (_req, res) => void res.json(await c.support.threads())));
  r.get('/support/:userId', ah(async (req, res) => void res.json(await c.support.messages(parse(idParam, req.params.userId)))));
  r.post('/support/:userId/reply', ah(async (req, res) => {
    const { text } = parse(z.object({ text: z.string().trim().min(1).max(3000) }), req.body);
    await c.support.reply(parse(idParam, req.params.userId), text);
    res.json({ ok: true });
  }));

  // справочник статусов для интерфейса (единый источник правды — серверная машина состояний)
  r.get('/meta', (_req, res) => {
    res.json({ statuses: Object.entries(STATUS_LABELS).map(([code, label]) => ({ code, label })), transitions: TRANSITIONS, userCancellable: USER_CANCELLABLE });
  });

  r.get('/stats', ah(async (_req, res) => void res.json(await c.stats.summary())));
  return r;
}
