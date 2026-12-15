import type { Db } from '../database/prisma';
import { periodStarts } from '../utils/time';

export class StatsService {
  constructor(private readonly db: Db) {}

  async summary(now: Date = new Date()) {
    const { day, week, month } = periodStarts(now);
    const notCancelled = { status: { not: 'CANCELLED' as const } };
    const countSince = (d: Date) => this.db.order.count({ where: { createdAt: { gte: d } } });

    const [today, thisWeek, thisMonth, totalOrders, users, completed, pipeline, byStatus, byCategory, newUsers] = await Promise.all([
      countSince(day),
      countSince(week),
      countSince(month),
      this.db.order.count(),
      this.db.user.count(),
      this.db.order.aggregate({ where: { status: 'COMPLETED' }, _sum: { priceMinor: true }, _count: { _all: true } }),
      this.db.order.aggregate({
        where: { status: { in: ['AWAITING_CONFIRMATION', 'AWAITING_FILE_REVIEW', 'CONFIRMED', 'QUEUED', 'PROCESSING', 'AWAITING_RESULT_REVIEW'] } },
        _sum: { priceMinor: true },
        _count: { _all: true },
      }),
      this.db.order.groupBy({ by: ['status'], _count: { _all: true } }),
      this.db.order.groupBy({ by: ['categoryId'], where: notCancelled, _count: { _all: true }, _sum: { priceMinor: true } }),
      this.db.user.count({ where: { createdAt: { gte: month } } }),
    ]);

    const cats = await this.db.category.findMany({ where: { id: { in: byCategory.map((c) => c.categoryId) } } });
    const catName = new Map(cats.map((c) => [c.id, `${c.emoji} ${c.name}`]));

    // выручка по дням за последние 14 дней (только выполненные заказы)
    const from = new Date(day);
    from.setDate(from.getDate() - 13);
    const recent = await this.db.order.findMany({
      where: { status: 'COMPLETED', completedAt: { gte: from } },
      select: { completedAt: true, priceMinor: true },
    });
    const daily: { date: string; revenueMinor: number; orders: number }[] = [];
    for (let i = 0; i < 14; i++) {
      const d = new Date(from);
      d.setDate(from.getDate() + i);
      daily.push({ date: localDate(d), revenueMinor: 0, orders: 0 });
    }
    for (const o of recent) {
      const row = daily.find((r) => r.date === localDate(o.completedAt!));
      if (row) {
        row.revenueMinor += o.priceMinor;
        row.orders += 1;
      }
    }

    return {
      orders: { today, week: thisWeek, month: thisMonth, total: totalOrders },
      revenueMinor: completed._sum.priceMinor ?? 0, // общая выручка = выполненные заказы
      completedOrders: completed._count._all,
      pipelineMinor: pipeline._sum.priceMinor ?? 0, // ожидаемая выручка по заказам в работе
      pipelineOrders: pipeline._count._all,
      users: { total: users, newThisMonth: newUsers },
      byStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
      byCategory: byCategory
        .map((c) => ({ name: catName.get(c.categoryId) ?? '—', orders: c._count._all, revenueMinor: c._sum.priceMinor ?? 0 }))
        .sort((a, b) => b.orders - a.orders),
      daily,
    };
  }
}

function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
