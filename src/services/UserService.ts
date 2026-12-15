import type { Prisma, User } from '@prisma/client';
import type { Db } from '../database/prisma';
import { AppError, NotFoundError } from '../utils/errors';

export interface TelegramUserInfo {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
}

export interface SessionState {
  scene: string;
  step: string;
  data: Record<string, any>;
}

export class UserService {
  constructor(private readonly db: Db) {}

  async upsertFromTelegram(from: TelegramUserInfo): Promise<User> {
    const data = {
      username: from.username ?? null,
      firstName: from.first_name ?? null,
      lastName: from.last_name ?? null,
      lastSeenAt: new Date(),
    };
    return this.db.user.upsert({
      where: { telegramId: BigInt(from.id) },
      update: data,
      create: { telegramId: BigInt(from.id), ...data },
    });
  }

  async getById(id: number): Promise<User> {
    const u = await this.db.user.findUnique({ where: { id } });
    if (!u) throw new NotFoundError('Пользователь');
    return u;
  }

  async setBlocked(id: number, isBlocked: boolean): Promise<User> {
    await this.getById(id);
    return this.db.user.update({ where: { id }, data: { isBlocked } });
  }

  /** Список для админки с агрегатами по заказам. */
  async list(opts: { q?: string; page?: number; pageSize?: number } = {}) {
    const page = Math.max(1, opts.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 20));
    const q = opts.q?.trim();
    const where: Prisma.UserWhereInput = q
      ? {
          OR: [
            { username: { contains: q.replace(/^@/, ''), mode: 'insensitive' } },
            { firstName: { contains: q, mode: 'insensitive' } },
            { lastName: { contains: q, mode: 'insensitive' } },
            ...(/^\d+$/.test(q) && q.length < 16 ? [{ telegramId: BigInt(q) }] : []),
          ],
        }
      : {};
    const [total, users] = await Promise.all([
      this.db.user.count({ where }),
      this.db.user.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
    ]);
    const ids = users.map((u) => u.id);
    const agg = await this.db.order.groupBy({
      by: ['userId'],
      where: { userId: { in: ids }, status: { not: 'CANCELLED' } },
      _count: { _all: true },
      _sum: { priceMinor: true },
    });
    const byUser = new Map(agg.map((a) => [a.userId, a]));
    return {
      total,
      page,
      pageSize,
      items: users.map((u) => ({
        ...u,
        ordersCount: byUser.get(u.id)?._count._all ?? 0,
        spentMinor: byUser.get(u.id)?._sum.priceMinor ?? 0,
      })),
    };
  }

  // ── Состояние диалога ────────────────────────────────────
  async getSession(userId: number): Promise<SessionState | null> {
    const s = await this.db.userSession.findUnique({ where: { userId } });
    return s ? { scene: s.scene, step: s.step, data: (s.data ?? {}) as Record<string, any> } : null;
  }

  async setSession(userId: number, state: SessionState): Promise<void> {
    await this.db.userSession.upsert({
      where: { userId },
      update: { scene: state.scene, step: state.step, data: state.data },
      create: { userId, scene: state.scene, step: state.step, data: state.data },
    });
  }

  async clearSession(userId: number): Promise<void> {
    await this.db.userSession.deleteMany({ where: { userId } });
  }

  assertNotBlocked(user: User): void {
    if (user.isBlocked) throw new AppError('Ваш доступ к сервису ограничен. Обратитесь в поддержку.', 'BLOCKED', 403);
  }
}
