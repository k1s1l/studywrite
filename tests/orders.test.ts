import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeHarness, makePdf, PNG_1x1, resetDb, type Harness } from './helpers';

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
beforeEach(async () => {
  await resetDb();
  h.calls.length = 0;
});

async function mk(opts: { key?: string; pages?: number; tables?: number; schemes?: number; graphs?: number; tg?: number } = {}) {
  const user = await h.c.users.upsertFromTelegram({ id: opts.tg ?? 100, first_name: 'Ivan', username: 'ivan' });
  const file = await h.c.files.store(user.id, 'work.pdf', await makePdf({ pages: opts.pages ?? 2 }));
  return h.c.orders.create({
    userId: user.id, categoryId: 1, serviceId: 1, pages: opts.pages ?? 2,
    tablePages: opts.tables ?? 0, schemePages: opts.schemes ?? 0, graphPages: opts.graphs ?? 0,
    comment: 'аккуратнее, пожалуйста', file, idempotencyKey: opts.key ?? crypto.randomUUID(),
  });
}

describe('создание заказа', () => {
  it('создаёт заказ, файл, историю; цена считается по тарифам; статус → «Ожидает проверки файла»', async () => {
    const { order, created } = await mk({ pages: 4, tables: 1, schemes: 1, graphs: 1 });
    expect(created).toBe(true);
    expect(order.priceMinor).toBe(8000 + 2000 + 3000 + 3000); // пакет 4 стр. + по одной странице каждой доплаты
    const full = await h.c.orders.get(order.id);
    expect(full.status).toBe('AWAITING_FILE_REVIEW');
    expect(full.files).toHaveLength(1);
    expect(full.files[0].detectedPages).toBe(4);
    expect(full.history.map((x) => x.toStatus)).toEqual(['AWAITING_CONFIRMATION', 'AWAITING_FILE_REVIEW']);
    expect(full.plotJob).not.toBeNull();
  });

  it('повторное подтверждение с тем же ключом не создаёт дубль', async () => {
    const key = crypto.randomUUID();
    const a = await mk({ key });
    const b = await mk({ key });
    expect(b.created).toBe(false);
    expect(b.order.id).toBe(a.order.id);
    expect(await h.c.db.order.count()).toBe(1);
  });

  it('параллельные подтверждения: создаётся ровно один заказ', async () => {
    const key = crypto.randomUUID();
    const results = await Promise.allSettled([mk({ key }), mk({ key }), mk({ key })]);
    expect(await h.c.db.order.count()).toBe(1);
    const ok = results.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ created: boolean }>[];
    expect(ok.filter((r) => r.value.created)).toHaveLength(1);
  });

  it('отклоняет неверное число страниц и отключённые категории', async () => {
    const user = await h.c.users.upsertFromTelegram({ id: 5, first_name: 'A' });
    const file = await h.c.files.store(user.id, 'a.png', PNG_1x1);
    const base = { userId: user.id, categoryId: 1, serviceId: 1, tablePages: 0, schemePages: 0, graphPages: 0, file };
    await expect(h.c.orders.create({ ...base, pages: 0, idempotencyKey: 'k1' })).rejects.toThrow();
    await expect(h.c.orders.create({ ...base, pages: 9999, idempotencyKey: 'k2' })).rejects.toThrow(/от 1 до/);
    await h.c.catalog.updateCategory(1, { isActive: false });
    await expect(h.c.orders.create({ ...base, pages: 1, idempotencyKey: 'k3' })).rejects.toThrow(/недоступна/);
  });
});

describe('машина состояний', () => {
  it('полный путь 1→7 с уведомлениями клиенту в правильном порядке', async () => {
    const { order } = await mk();
    const a = { type: 'ADMIN' as const, label: 'admin:t' };
    await h.c.orders.transition(order.id, 'CONFIRMED', a);
    await h.c.plotter.approveReview(order.id, 'admin:t').catch(() => undefined); // PDF без текста уже READY
    await h.c.orders.transition(order.id, 'QUEUED', a);
    await h.c.orders.transition(order.id, 'PROCESSING', a);
    await h.c.orders.transition(order.id, 'AWAITING_RESULT_REVIEW', a);
    await h.c.orders.transition(order.id, 'COMPLETED', a);
    await h.c.notifier.idle();

    const user = (await h.c.orders.get(order.id)).user;
    const msgs = h.texts(Number(user.telegramId));
    const joined = msgs.join('\n---\n');
    const idx = (s: string) => msgs.findIndex((m) => m.includes(s));
    expect(idx('принят')).toBeGreaterThanOrEqual(0);
    expect(idx('принят')).toBeLessThan(idx('файл проверяется'));
    expect(idx('файл проверяется')).toBeLessThan(idx('подтверждён'));
    expect(idx('подтверждён')).toBeLessThan(idx('отправлен в очередь'));
    expect(idx('отправлен в очередь')).toBeLessThan(idx('выполняется'));
    expect(idx('выполняется')).toBeLessThan(idx('выполнен!'));
    expect(joined).not.toContain('Ожидает проверки результата'); // внутренний статус не рассылается
    const done = await h.c.orders.get(order.id);
    expect(done.completedAt).not.toBeNull();
  });

  it('недопустимые переходы отклоняются, статус не меняется', async () => {
    const { order } = await mk();
    await expect(h.c.orders.transition(order.id, 'COMPLETED', { type: 'ADMIN' })).rejects.toThrow(/недопустим/);
    await expect(h.c.orders.transition(order.id, 'PROCESSING', { type: 'ADMIN' })).rejects.toThrow(/недопустим/);
    await h.c.orders.transition(order.id, 'CANCELLED', { type: 'ADMIN' }, 'причина');
    await expect(h.c.orders.transition(order.id, 'CONFIRMED', { type: 'ADMIN' })).rejects.toThrow(/недопустим/);
    expect((await h.c.orders.get(order.id)).status).toBe('CANCELLED');
  });

  it('конкурентная смена статуса применяется один раз и даёт одно уведомление', async () => {
    const { order } = await mk();
    const r = await Promise.allSettled([
      h.c.orders.transition(order.id, 'CONFIRMED', { type: 'ADMIN' }),
      h.c.orders.transition(order.id, 'CONFIRMED', { type: 'ADMIN' }),
    ]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    await h.c.notifier.idle();
    const confirmedMsgs = h.texts().filter((t) => t.includes('подтверждён'));
    expect(confirmedMsgs).toHaveLength(1);
  });
});

describe('отмена клиентом', () => {
  it('до начала выполнения — можно; после — нельзя; чужой заказ — нельзя', async () => {
    const { order } = await mk();
    const other = await h.c.users.upsertFromTelegram({ id: 555, first_name: 'Eve' });
    await expect(h.c.orders.cancelByUser(order.id, other.id)).rejects.toThrow(/не найден/);

    await h.c.orders.transition(order.id, 'CONFIRMED', { type: 'ADMIN' });
    await h.c.orders.transition(order.id, 'QUEUED', { type: 'ADMIN' });
    await h.c.orders.transition(order.id, 'PROCESSING', { type: 'ADMIN' });
    await expect(h.c.orders.cancelByUser(order.id, order.userId)).rejects.toThrow(/отменить его нельзя/);

    const second = await mk({ tg: 100 });
    const cancelled = await h.c.orders.cancelByUser(second.order.id, second.order.userId);
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.cancelledAt).not.toBeNull();
    expect((await h.c.plotter.getJob(second.order.id))?.status).toBe('CANCELLED');
  });
});

describe('цена и тарифы', () => {
  it('изменение цен влияет только на новые заказы', async () => {
    const first = await mk({ pages: 2, tables: 1 });
    await h.c.pricing.setVolumeTiers([{ minPages: 1, priceMinor: 2500 }, { minPages: 5, priceMinor: 10000 }]);
    await h.c.pricing.updateTariff('TABLES', { priceMinor: 2200 });
    const second = await mk({ pages: 2, tables: 1 });
    expect(first.order.priceMinor).toBe(4000 + 2000);
    expect(second.order.priceMinor).toBe(5000 + 2200);
    expect((await h.c.orders.get(first.order.id)).priceMinor).toBe(6000);
  });

  it('администратор может скорректировать цену; это попадает в историю; у завершённых — нельзя', async () => {
    const { order } = await mk({ pages: 2 });
    const updated = await h.c.orders.setPrice(order.id, 2500, { type: 'ADMIN', label: 'admin:t' }, 'скидка');
    expect(updated.priceMinor).toBe(2500);
    expect(updated.priceOverridden).toBe(true);
    const hist = (await h.c.orders.get(order.id)).history.at(-1)!;
    expect(hist.note).toContain('скидка');
    await expect(h.c.orders.setPrice(order.id, -5, { type: 'ADMIN' })).rejects.toThrow();
    await h.c.orders.transition(order.id, 'CANCELLED', { type: 'ADMIN' });
    await expect(h.c.orders.setPrice(order.id, 100, { type: 'ADMIN' })).rejects.toThrow(/нельзя/);
  });
});

describe('завершение с фото результата', () => {
  it('бот отправляет клиенту фото результата с подписью', async () => {
    const { order } = await mk();
    const a = { type: 'ADMIN' as const };
    for (const s of ['CONFIRMED', 'QUEUED', 'PROCESSING', 'AWAITING_RESULT_REVIEW'] as const) await h.c.orders.transition(order.id, s, a);
    const p1 = await h.c.files.storeResultPhoto(order.id, 'r1.png', PNG_1x1);
    const p2 = await h.c.files.storeResultPhoto(order.id, 'r2.png', PNG_1x1);
    await h.c.db.resultPhoto.createMany({ data: [{ orderId: order.id, ...p1 }, { orderId: order.id, ...p2 }] });
    h.calls.length = 0;
    await h.c.orders.transition(order.id, 'COMPLETED', a);
    await h.c.notifier.idle();
    const media = h.calls.find((x) => x.method === 'sendMediaGroup');
    expect(media).toBeTruthy();
    expect(media!.payload.media).toHaveLength(2);
    expect(media!.payload.media[0].caption).toContain(`Заказ #${order.id} выполнен`);
    expect((await h.c.db.resultPhoto.findMany()).every((p) => p.sentAt)).toBe(true);
  });

  it('отвергает не-изображения как фото результата', async () => {
    await expect(h.c.files.storeResultPhoto(1, 'x.png', Buffer.from('%PDF-1.4'))).rejects.toThrow(/PNG или JPG/);
  });
});

describe('администраторские уведомления', () => {
  it('о новом заказе админ получает сообщение с кнопками', async () => {
    await mk();
    await h.c.notifier.idle();
    const adminMsg = h.calls.find((x) => x.method === 'sendMessage' && Number(x.payload.chat_id) === 9001);
    expect(adminMsg?.payload.text).toContain('Новый заказ #');
    expect(JSON.stringify(adminMsg?.payload.reply_markup)).toContain('adm:ok:');
  });
});

describe('статистика', () => {
  it('считает заказы за периоды и выручку только по выполненным', async () => {
    const a = await mk({ pages: 2 }); // 40 грн
    const b = await mk({ pages: 1 }); // 20 грн
    const adm = { type: 'ADMIN' as const };
    for (const s of ['CONFIRMED', 'QUEUED', 'PROCESSING', 'AWAITING_RESULT_REVIEW', 'COMPLETED'] as const) await h.c.orders.transition(a.order.id, s, adm);
    await h.c.orders.transition(b.order.id, 'CANCELLED', adm);
    const s = await h.c.stats.summary();
    expect(s.orders.today).toBe(2);
    expect(s.orders.week).toBe(2);
    expect(s.orders.month).toBe(2);
    expect(s.revenueMinor).toBe(4000);
    expect(s.completedOrders).toBe(1);
    expect(s.byStatus).toMatchObject({ COMPLETED: 1, CANCELLED: 1 });
    expect(s.daily.at(-1)!.revenueMinor).toBe(4000);
  });
});
