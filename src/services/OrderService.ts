import { Prisma, type ActorType, type Order, type OrderStatus } from '@prisma/client';
import type { Db } from '../database/prisma';
import { TRANSITIONS, USER_CANCELLABLE } from '../types';
import { AppError, NotFoundError } from '../utils/errors';
import { TypedEmitter } from '../utils/events';
import { logger } from '../utils/logger';
import type { StoredFile } from './FileService';
import type { PlotterService } from './PlotterService';
import type { PricingService } from './PricingService';

export type OrderEvents = {
  created: { orderId: number };
  statusChanged: { orderId: number; from: OrderStatus | null; to: OrderStatus; actor: ActorType; note?: string };
};

export interface Actor {
  type: ActorType;
  label?: string;
}

export interface CreateOrderInput {
  userId: number;
  categoryId: number;
  serviceId: number;
  pages: number;
  tablePages: number;
  schemePages: number;
  graphPages: number;
  comment?: string | null;
  file: StoredFile;
  /** Уникальный токен черновика: повторное подтверждение вернёт тот же заказ. */
  idempotencyKey: string;
}

const MAX_ACTIVE_ORDERS_PER_USER = 15;

export const orderInclude = {
  user: true,
  category: true,
  service: true,
  files: true,
  photos: true,
  plotJob: true,
} satisfies Prisma.OrderInclude;

export class OrderService {
  readonly events = new TypedEmitter<OrderEvents>();

  constructor(
    private readonly db: Db,
    private readonly pricing: PricingService,
    private readonly plotter: Pick<PlotterService, 'prepareJob' | 'enqueue' | 'release' | 'cancelJob' | 'markCompleted'>,
    private readonly limits: { maxPages: number },
  ) {}

  /** Создаёт заказ. Повторный вызов с тем же idempotencyKey возвращает уже созданный заказ. */
  async create(input: CreateOrderInput): Promise<{ order: Order; created: boolean }> {
    const existing = await this.db.order.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) return { order: existing, created: false };

    if (!Number.isInteger(input.pages) || input.pages < 1 || input.pages > this.limits.maxPages) {
      throw new AppError(`Количество страниц должно быть от 1 до ${this.limits.maxPages}`, 'BAD_PAGES');
    }
    const [category, service] = await Promise.all([
      this.db.category.findUnique({ where: { id: input.categoryId } }),
      this.db.service.findUnique({ where: { id: input.serviceId } }),
    ]);
    if (!category?.isActive) throw new AppError('Эта категория больше недоступна', 'BAD_CATEGORY');
    if (!service?.isActive) throw new AppError('Эта услуга больше недоступна', 'BAD_SERVICE');

    const active = await this.db.order.count({ where: { userId: input.userId, status: { notIn: ['COMPLETED', 'CANCELLED'] } } });
    if (active >= MAX_ACTIVE_ORDERS_PER_USER) {
      throw new AppError(`Слишком много активных заказов (максимум ${MAX_ACTIVE_ORDERS_PER_USER}). Дождитесь выполнения текущих.`, 'TOO_MANY');
    }

    const price = await this.pricing.calculate(input);
    let order: Order;
    try {
      order = await this.db.order.create({
        data: {
          userId: input.userId,
          categoryId: input.categoryId,
          serviceId: input.serviceId,
          pages: input.pages,
          tablePages: input.tablePages,
          schemePages: input.schemePages,
          graphPages: input.graphPages,
          comment: input.comment?.trim() || null,
          priceMinor: price.totalMinor,
          priceBreakdown: price as unknown as Prisma.InputJsonValue,
          idempotencyKey: input.idempotencyKey,
          files: {
            create: {
              originalName: input.file.originalName,
              mimeType: input.file.mime,
              ext: input.file.ext,
              sizeBytes: input.file.sizeBytes,
              sha256: input.file.sha256,
              storedPath: input.file.storedPath,
              detectedPages: input.file.detectedPages,
            },
          },
          history: { create: { toStatus: 'AWAITING_CONFIRMATION', actor: 'USER', note: 'Заказ создан клиентом' } },
        },
      });
    } catch (e) {
      // гонка двух одновременных подтверждений: выигрывает первый, второй получает его заказ
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const again = await this.db.order.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
        if (again) return { order: again, created: false };
      }
      throw e;
    }

    this.events.emit('created', { orderId: order.id });

    // Автоматическая проверка файла (PlotterService). Исход — всегда «Ожидает проверки файла»:
    // подтверждает заказ человек, автоматика только готовит данные и причины ручной проверки.
    try {
      await this.plotter.prepareJob(order.id);
    } catch (e) {
      logger.error({ err: e, orderId: order.id }, 'не удалось подготовить файл к плоттеру');
    }
    const moved = await this.transition(order.id, 'AWAITING_FILE_REVIEW', { type: 'SYSTEM' }, 'Файл принят на проверку').catch(() => null);
    return { order: moved ?? order, created: true };
  }

  async get(id: number) {
    const order = await this.db.order.findUnique({
      where: { id },
      include: { ...orderInclude, history: { orderBy: { id: 'asc' } } },
    });
    if (!order) throw new NotFoundError('Заказ');
    return order;
  }

  async getForUser(id: number, userId: number) {
    const order = await this.db.order.findFirst({ where: { id, userId }, include: { category: true, service: true, files: true } });
    if (!order) throw new NotFoundError('Заказ');
    return order;
  }

  async listForUser(userId: number, opts: { page?: number; pageSize?: number; active?: boolean } = {}) {
    const pageSize = opts.pageSize ?? 5;
    const page = Math.max(1, opts.page ?? 1);
    const where: Prisma.OrderWhereInput = {
      userId,
      ...(opts.active === undefined ? {} : opts.active ? { status: { notIn: ['COMPLETED', 'CANCELLED'] } } : { status: { in: ['COMPLETED', 'CANCELLED'] } }),
    };
    const [total, items] = await Promise.all([
      this.db.order.count({ where }),
      this.db.order.findMany({ where, orderBy: { id: 'desc' }, skip: (page - 1) * pageSize, take: pageSize, include: { category: true } }),
    ]);
    return { total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)), items };
  }

  async list(opts: { status?: OrderStatus; q?: string; page?: number; pageSize?: number } = {}) {
    const page = Math.max(1, opts.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 20));
    const q = opts.q?.trim();
    const where: Prisma.OrderWhereInput = {
      ...(opts.status ? { status: opts.status } : {}),
      ...(q
        ? {
            OR: [
              ...(/^#?\d{1,9}$/.test(q) ? [{ id: Number(q.replace('#', '')) }] : []),
              { user: { username: { contains: q.replace(/^@/, ''), mode: 'insensitive' as const } } },
              { user: { firstName: { contains: q, mode: 'insensitive' as const } } },
            ],
          }
        : {}),
    };
    const [total, items] = await Promise.all([
      this.db.order.count({ where }),
      this.db.order.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { user: true, category: true, service: true, plotJob: { select: { status: true } } },
      }),
    ]);
    return { total, page, pageSize, items };
  }

  /**
   * Единственная точка смены статуса. Проверяет допустимость перехода, пишет историю,
   * синхронизирует очередь плоттера и рассылает событие (уведомления клиенту).
   */
  async transition(orderId: number, to: OrderStatus, actor: Actor, note?: string): Promise<Order> {
    const order = await this.db.order.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundError('Заказ');
    const from = order.status;
    if (from === to) throw new AppError('Заказ уже находится в этом статусе', 'SAME_STATUS', 409);
    if (!TRANSITIONS[from].includes(to)) {
      throw new AppError(`Переход «${from}» → «${to}» недопустим`, 'BAD_TRANSITION', 409);
    }

    if (to === 'QUEUED') await this.plotter.enqueue(orderId); // бросит ошибку, если файл не прошёл проверку

    const now = new Date();
    const res = await this.db.order.updateMany({
      where: { id: orderId, status: from }, // оптимистичная блокировка: параллельная смена не пройдёт дважды
      data: {
        status: to,
        ...(to === 'COMPLETED' ? { completedAt: now } : {}),
        ...(to === 'CANCELLED' ? { cancelledAt: now, cancelReason: note ?? null } : {}),
      },
    });
    if (res.count === 0) {
      if (to === 'QUEUED') await this.plotter.release(orderId);
      throw new AppError('Статус заказа уже изменён другим действием. Обновите страницу.', 'CONFLICT', 409);
    }
    await this.db.orderStatusHistory.create({
      data: { orderId, fromStatus: from, toStatus: to, actor: actor.type, actorLabel: actor.label, note },
    });

    // побочные эффекты очереди плоттера
    if (from === 'QUEUED' && to !== 'QUEUED') await this.plotter.release(orderId);
    if (to === 'CANCELLED') await this.plotter.cancelJob(orderId);
    if (to === 'COMPLETED') await this.plotter.markCompleted(orderId);

    this.events.emit('statusChanged', { orderId, from, to, actor: actor.type, note });
    return (await this.db.order.findUnique({ where: { id: orderId } }))!;
  }

  /** Отмена клиентом: только своего заказа и только до начала выполнения. */
  async cancelByUser(orderId: number, userId: number, reason = 'Отменён клиентом'): Promise<Order> {
    const order = await this.db.order.findFirst({ where: { id: orderId, userId } });
    if (!order) throw new NotFoundError('Заказ');
    if (!USER_CANCELLABLE.includes(order.status)) {
      throw new AppError('Заказ уже выполняется или завершён — отменить его нельзя. Свяжитесь с поддержкой.', 'NOT_CANCELLABLE', 409);
    }
    return this.transition(orderId, 'CANCELLED', { type: 'USER' }, reason);
  }

  async setPrice(orderId: number, priceMinor: number, actor: Actor, reason?: string): Promise<Order> {
    if (!Number.isInteger(priceMinor) || priceMinor < 0 || priceMinor > 100_000_000) throw new AppError('Некорректная цена', 'BAD_PRICE');
    const order = await this.db.order.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundError('Заказ');
    if (order.status === 'COMPLETED' || order.status === 'CANCELLED') throw new AppError('Цену завершённого заказа менять нельзя', 'LOCKED', 409);
    if (order.priceMinor === priceMinor) return order;
    const [updated] = await this.db.$transaction([
      this.db.order.update({ where: { id: orderId }, data: { priceMinor, priceOverridden: true } }),
      this.db.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: order.status,
          toStatus: order.status,
          actor: actor.type,
          actorLabel: actor.label,
          note: `Цена изменена: ${order.priceMinor / 100} → ${priceMinor / 100} грн${reason ? ` (${reason})` : ''}`,
        },
      }),
    ]);
    return updated;
  }
}
