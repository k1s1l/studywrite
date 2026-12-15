import fs from 'node:fs';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { Container } from '../../container';
import { ALL_STATUSES } from '../../types';
import { AppError, NotFoundError } from '../../utils/errors';
import { ah, idParam, parse, type AdminRequest } from '../middleware';
import type { OrderStatus } from '@prisma/client';

const statusEnum = z.enum(ALL_STATUSES as [OrderStatus, ...OrderStatus[]]);
const listQuery = z.object({
  status: statusEnum.optional(),
  q: z.string().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
const statusBody = z.object({ status: statusEnum, note: z.string().trim().max(500).optional() });
const priceBody = z.object({ priceMinor: z.number().int().min(0).max(100_000_000), reason: z.string().trim().max(300).optional() });

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 10 } });

export function orderRoutes(c: Container): Router {
  const r = Router();
  const actor = (req: AdminRequest) => ({ type: 'ADMIN' as const, label: `admin:${req.admin!.username}` });

  r.get('/', ah(async (req, res) => {
    const q = parse(listQuery, req.query);
    res.json(await c.orders.list(q));
  }));

  r.get('/:id', ah(async (req, res) => {
    res.json(await c.orders.get(parse(idParam, req.params.id)));
  }));

  r.post('/:id/status', ah(async (req, res) => {
    const id = parse(idParam, req.params.id);
    const { status, note } = parse(statusBody, req.body);
    await c.orders.transition(id, status, actor(req), note);
    res.json(await c.orders.get(id));
  }));

  r.post('/:id/price', ah(async (req, res) => {
    const id = parse(idParam, req.params.id);
    const { priceMinor, reason } = parse(priceBody, req.body);
    await c.orders.setPrice(id, priceMinor, actor(req), reason);
    res.json(await c.orders.get(id));
  }));

  // Просмотр загруженного клиентом файла (только для авторизованного администратора)
  r.get('/:id/files/:fileId', ah(async (req, res) => {
    const id = parse(idParam, req.params.id);
    const file = await c.db.orderFile.findFirst({ where: { id: parse(idParam, req.params.fileId), orderId: id } });
    if (!file) throw new NotFoundError('Файл');
    const abs = c.files.resolve(file.storedPath);
    if (!fs.existsSync(abs)) throw new NotFoundError('Файл на диске');
    const inline = file.ext !== 'docx';
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.originalName)}`);
    res.setHeader('Cache-Control', 'private, no-store');
    fs.createReadStream(abs).pipe(res);
  }));

  // Фото результата
  r.post('/:id/photos', upload.array('photos', 10), ah(async (req, res) => {
    const id = parse(idParam, req.params.id);
    const order = await c.db.order.findUnique({ where: { id } });
    if (!order) throw new NotFoundError('Заказ');
    if (order.status === 'CANCELLED') throw new AppError('Нельзя добавлять фото к отменённому заказу', 'LOCKED', 409);
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (!files.length) throw new AppError('Выберите хотя бы одно фото', 'NO_FILES');
    const existing = await c.db.resultPhoto.count({ where: { orderId: id } });
    if (existing + files.length > 10) throw new AppError('К заказу можно прикрепить не более 10 фото', 'TOO_MANY');
    for (const f of files) {
      const stored = await c.files.storeResultPhoto(id, f.originalname, f.buffer);
      await c.db.resultPhoto.create({ data: { orderId: id, ...stored } });
    }
    res.json(await c.db.resultPhoto.findMany({ where: { orderId: id }, orderBy: { id: 'asc' } }));
  }));

  r.get('/:id/photos/:photoId', ah(async (req, res) => {
    const photo = await c.db.resultPhoto.findFirst({ where: { id: parse(idParam, req.params.photoId), orderId: parse(idParam, req.params.id) } });
    if (!photo) throw new NotFoundError('Фото');
    res.setHeader('Content-Type', photo.storedPath.endsWith('.png') ? 'image/png' : 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=300');
    fs.createReadStream(c.files.resolve(photo.storedPath)).pipe(res);
  }));

  r.delete('/:id/photos/:photoId', ah(async (req, res) => {
    const photo = await c.db.resultPhoto.findFirst({ where: { id: parse(idParam, req.params.photoId), orderId: parse(idParam, req.params.id) } });
    if (!photo) throw new NotFoundError('Фото');
    if (photo.sentAt) throw new AppError('Фото уже отправлено клиенту', 'LOCKED', 409);
    await c.files.remove(photo.storedPath);
    await c.db.resultPhoto.delete({ where: { id: photo.id } });
    res.json({ ok: true });
  }));

  // Плоттер: подготовка и превью
  r.post('/:id/plotter/prepare', ah(async (req, res) => {
    res.json(await c.plotter.prepareJob(parse(idParam, req.params.id)));
  }));
  r.post('/:id/plotter/approve', ah(async (req, res) => {
    res.json(await c.plotter.approveReview(parse(idParam, req.params.id), `admin:${(req as AdminRequest).admin!.username}`));
  }));
  r.get('/:id/plotter/pages/:page.svg', ah(async (req, res) => {
    const svg = await c.plotter.getPageSvg(parse(idParam, req.params.id), parse(idParam, req.params.page));
    res.setHeader('Content-Type', 'image/svg+xml');
    if (req.query.download) res.setHeader('Content-Disposition', `attachment; filename="order-${req.params.id}-page-${req.params.page}.svg"`);
    res.send(svg);
  }));

  return r;
}
