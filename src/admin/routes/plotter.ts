import { Router } from 'express';
import type { Container } from '../../container';
import { ah, idParam, parse } from '../middleware';

export function plotterRoutes(c: Container): Router {
  const r = Router();
  r.get('/status', ah(async (_req, res) => void res.json(await c.plotter.status())));
  r.get('/jobs', ah(async (_req, res) => void res.json(await c.plotter.listJobs())));
  // Запуск следующей задачи вручную (при PLOTTER_ADAPTER=mock — имитация, бумага не используется)
  r.post('/run-next', ah(async (_req, res) => {
    const job = await c.plotter.processNext();
    res.json({ job });
  }));
  r.post('/jobs/:orderId/retry', ah(async (req, res) => void res.json(await c.plotter.retry(parse(idParam, req.params.orderId)))));
  r.post('/jobs/:orderId/cancel', ah(async (req, res) => {
    await c.plotter.cancelJob(parse(idParam, req.params.orderId));
    res.json({ ok: true });
  }));
  return r;
}
