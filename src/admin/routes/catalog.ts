import { Router } from 'express';
import { z } from 'zod';
import type { Container } from '../../container';
import { ah, idParam, parse } from '../middleware';

const categoryBody = z.object({
  slug: z.string().trim().min(2).max(40).regex(/^[a-z0-9_-]+$/, 'только a-z, 0-9, _ и -'),
  name: z.string().trim().min(1).max(60),
  emoji: z.string().trim().max(8).optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
  isActive: z.boolean().optional(),
});
const serviceBody = z.object({
  code: z.string().trim().min(2).max(40).regex(/^[A-Z0-9_]+$/, 'только A-Z, 0-9 и _'),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().min(1).max(300),
  emoji: z.string().trim().max(8).optional(),
  presetTables: z.boolean().optional(),
  presetSchemes: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
  isActive: z.boolean().optional(),
});
const tariffBody = z.object({
  priceMinor: z.number().int().min(0).max(10_000_000).optional(),
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().min(1).max(200).optional(),
});
const tariffCode = z.enum(['TABLES', 'SCHEMES', 'GRAPHS']);
const tiersBody = z.object({
  tiers: z
    .array(z.object({ minPages: z.number().int().min(1).max(10_000), priceMinor: z.number().int().min(1).max(100_000_000) }))
    .min(1)
    .max(30),
});

export function catalogRoutes(c: Container): Router {
  const r = Router();

  r.get('/tariffs', ah(async (_req, res) => void res.json(await c.pricing.getTariffs())));
  r.put('/tariffs/:code', ah(async (req, res) => {
    const code = parse(tariffCode, req.params.code);
    res.json(await c.pricing.updateTariff(code, parse(tariffBody, req.body)));
  }));

  // Пакеты объёма (цена за N страниц); PUT заменяет весь список
  r.get('/volume-tiers', ah(async (_req, res) => void res.json(await c.pricing.getVolumeTiers())));
  r.put('/volume-tiers', ah(async (req, res) => void res.json(await c.pricing.setVolumeTiers(parse(tiersBody, req.body).tiers))));

  r.get('/catalog', ah(async (_req, res) => {
    const [categories, services] = await Promise.all([c.catalog.allCategories(), c.catalog.allServices()]);
    res.json({ categories, services });
  }));
  r.post('/categories', ah(async (req, res) => void res.status(201).json(await c.catalog.createCategory(parse(categoryBody, req.body)))));
  r.put('/categories/:id', ah(async (req, res) => void res.json(await c.catalog.updateCategory(parse(idParam, req.params.id), parse(categoryBody.partial(), req.body)))));
  r.delete('/categories/:id', ah(async (req, res) => {
    await c.catalog.deleteCategory(parse(idParam, req.params.id));
    res.json({ ok: true });
  }));
  r.post('/services', ah(async (req, res) => void res.status(201).json(await c.catalog.createService(parse(serviceBody, req.body)))));
  r.put('/services/:id', ah(async (req, res) => void res.json(await c.catalog.updateService(parse(idParam, req.params.id), parse(serviceBody.partial(), req.body)))));
  r.delete('/services/:id', ah(async (req, res) => {
    await c.catalog.deleteService(parse(idParam, req.params.id));
    res.json({ ok: true });
  }));
  return r;
}
