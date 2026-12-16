import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAdminApp } from '../src/admin/server';
import { ADMIN_PASSWORD, makeHarness, makePdf, PNG_1x1, resetDb, type Harness } from './helpers';

let h: Harness;
let app: ReturnType<typeof createAdminApp>;
beforeAll(async () => {
  h = await makeHarness();
  app = createAdminApp(h.c);
});
beforeEach(async () => {
  await resetDb();
  h.calls.length = 0;
});

const X = { 'X-Requested-With': 'studywrite' };

async function login() {
  const res = await request(app).post('/api/auth/login').set(X).send({ username: 'admin', password: ADMIN_PASSWORD });
  expect(res.status).toBe(200);
  const cookie = res.headers['set-cookie'] as unknown as string[];
  return { Cookie: cookie.map((c) => c.split(';')[0]).join('; '), ...X };
}

async function makeOrder(tg = 100) {
  const user = await h.c.users.upsertFromTelegram({ id: tg, first_name: 'Ivan', username: `ivan${tg}` });
  const file = await h.c.files.store(user.id, 'work.pdf', await makePdf({ pages: 2 }));
  return (await h.c.orders.create({ userId: user.id, categoryId: 1, serviceId: 1, pages: 2, tablePages: 0, schemePages: 0, graphPages: 0, file, idempotencyKey: crypto.randomUUID() })).order;
}

describe('авторизация', () => {
  it('без входа API закрыт', async () => {
    for (const url of ['/api/orders', '/api/stats', '/api/users', '/api/tariffs', '/api/plotter/status']) {
      expect((await request(app).get(url)).status).toBe(401);
    }
  });

  it('неверный пароль / логин → 401, cookie не выдаётся', async () => {
    const bad = await request(app).post('/api/auth/login').set(X).send({ username: 'admin', password: 'wrong-password' });
    expect(bad.status).toBe(401);
    expect(bad.headers['set-cookie']).toBeUndefined();
    const badUser = await request(app).post('/api/auth/login').set(X).send({ username: 'root', password: ADMIN_PASSWORD });
    expect(badUser.status).toBe(401);
  });

  it('вход выдаёт httpOnly SameSite=Strict cookie; /me и выход работают', async () => {
    const res = await request(app).post('/api/auth/login').set(X).send({ username: 'admin', password: ADMIN_PASSWORD });
    const cookie = (res.headers['set-cookie'] as unknown as string[])[0];
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    const headers = await login();
    expect((await request(app).get('/api/auth/me').set(headers)).body.username).toBe('admin');
    await request(app).post('/api/auth/logout').set(headers).expect(200);
  });

  it('подделанный токен отклоняется', async () => {
    const res = await request(app).get('/api/orders').set('Cookie', 'sw_admin=eyJhbGciOiJIUzI1NiJ9.e30.bad');
    expect(res.status).toBe(401);
  });

  it('изменяющие запросы без CSRF-заголовка отклоняются', async () => {
    const headers = await login();
    const { 'X-Requested-With': _x, ...noCsrf } = headers;
    expect((await request(app).put('/api/tariffs/PLAIN').set(noCsrf).send({ priceMinor: 1 })).status).toBe(403);
  });

  it('есть защитные заголовки', async () => {
    const res = await request(app).get('/');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('перебор пароля ограничивается', async () => {
    const fresh = createAdminApp(h.c);
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await request(fresh).post('/api/auth/login').set(X).send({ username: 'admin', password: 'nope-nope' })).status;
    expect(last).toBe(429);
  });
});

describe('заказы', () => {
  it('список, фильтр по статусу, поиск, карточка с файлами и историей', async () => {
    const a = await makeOrder(100);
    const b = await makeOrder(200);
    await h.c.orders.transition(b.id, 'CANCELLED', { type: 'ADMIN' });
    const headers = await login();

    const all = await request(app).get('/api/orders').set(headers);
    expect(all.body.total).toBe(2);
    const filtered = await request(app).get('/api/orders?status=CANCELLED').set(headers);
    expect(filtered.body.items.map((o: any) => o.id)).toEqual([b.id]);
    const byUser = await request(app).get('/api/orders?q=ivan100').set(headers);
    expect(byUser.body.items.map((o: any) => o.id)).toEqual([a.id]);
    expect((await request(app).get('/api/orders?status=HACKED').set(headers)).status).toBe(400);

    const card = await request(app).get(`/api/orders/${a.id}`).set(headers);
    expect(card.body.files[0].originalName).toBe('work.pdf');
    expect(card.body.history.length).toBe(2);
    expect(card.body.plotJob.status).toBe('READY');
    expect(card.body.user.telegramId).toBe('100'); // BigInt сериализуется строкой
  });

  it('просмотр загруженного файла: отдаёт PDF только администратору', async () => {
    const o = await makeOrder();
    const headers = await login();
    const fileId = (await h.c.orders.get(o.id)).files[0].id;
    expect((await request(app).get(`/api/orders/${o.id}/files/${fileId}`)).status).toBe(401);
    const res = await request(app).get(`/api/orders/${o.id}/files/${fileId}`).set(headers);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.body.slice(0, 5).toString()).toBe('%PDF-');
    expect((await request(app).get(`/api/orders/${o.id}/files/9999`).set(headers)).status).toBe(404);
  });

  it('смена статуса: допустимая проходит и уведомляет клиента, недопустимая → 409', async () => {
    const o = await makeOrder();
    const headers = await login();
    const ok = await request(app).post(`/api/orders/${o.id}/status`).set(headers).send({ status: 'CONFIRMED' });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('CONFIRMED');
    expect(ok.body.history.at(-1).actorLabel).toBe('admin:admin');
    await h.c.notifier.idle();
    expect(h.texts(100).some((t) => t.includes('подтверждён'))).toBe(true);
    const bad = await request(app).post(`/api/orders/${o.id}/status`).set(headers).send({ status: 'COMPLETED' });
    expect(bad.status).toBe(409);
    expect((await request(app).post(`/api/orders/${o.id}/status`).set(headers).send({ status: 'NOPE' })).status).toBe(400);
  });

  it('изменение цены заказа', async () => {
    const o = await makeOrder();
    const headers = await login();
    const res = await request(app).post(`/api/orders/${o.id}/price`).set(headers).send({ priceMinor: 2500, reason: 'скидка' });
    expect(res.body.priceMinor).toBe(2500);
    expect(res.body.priceOverridden).toBe(true);
    expect((await request(app).post(`/api/orders/${o.id}/price`).set(headers).send({ priceMinor: -1 })).status).toBe(400);
  });

  it('фото результата: загрузка, валидация и отправка клиенту при завершении', async () => {
    const o = await makeOrder();
    const headers = await login();
    for (const s of ['CONFIRMED', 'QUEUED', 'PROCESSING', 'AWAITING_RESULT_REVIEW']) {
      await request(app).post(`/api/orders/${o.id}/status`).set(headers).send({ status: s }).expect(200);
    }
    const bad = await request(app).post(`/api/orders/${o.id}/photos`).set(headers).attach('photos', Buffer.from('%PDF-1.4'), 'x.png');
    expect(bad.status).toBe(400);
    const up = await request(app).post(`/api/orders/${o.id}/photos`).set(headers).attach('photos', PNG_1x1, 'r1.png').attach('photos', PNG_1x1, 'r2.png');
    expect(up.status).toBe(200);
    expect(up.body).toHaveLength(2);
    const img = await request(app).get(`/api/orders/${o.id}/photos/${up.body[0].id}`).set(headers);
    expect(img.headers['content-type']).toBe('image/png');

    h.calls.length = 0;
    await request(app).post(`/api/orders/${o.id}/status`).set(headers).send({ status: 'COMPLETED' }).expect(200);
    await h.c.notifier.idle();
    const media = h.calls.find((c) => c.method === 'sendMediaGroup' && Number(c.payload.chat_id) === 100);
    expect(media?.payload.media).toHaveLength(2);
    // отправленные фото удалить нельзя
    expect((await request(app).delete(`/api/orders/${o.id}/photos/${up.body[0].id}`).set(headers)).status).toBe(409);
  });

  it('постановка в очередь требует одобрения файла, который нуждается в ручной проверке', async () => {
    const user = await h.c.users.upsertFromTelegram({ id: 300, first_name: 'X' });
    const file = await h.c.files.store(user.id, 'p.png', PNG_1x1);
    const { order } = await h.c.orders.create({ userId: user.id, categoryId: 1, serviceId: 1, pages: 1, tablePages: 0, schemePages: 0, graphPages: 0, file, idempotencyKey: crypto.randomUUID() });
    const headers = await login();
    await request(app).post(`/api/orders/${order.id}/status`).set(headers).send({ status: 'CONFIRMED' }).expect(200);
    const blocked = await request(app).post(`/api/orders/${order.id}/status`).set(headers).send({ status: 'QUEUED' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain('ручной проверки');
    await request(app).post(`/api/orders/${order.id}/plotter/approve`).set(headers).expect(200);
    await request(app).post(`/api/orders/${order.id}/status`).set(headers).send({ status: 'QUEUED' }).expect(200);
  });

  it('SVG-превью и экспорт страницы', async () => {
    const o = await makeOrder();
    const headers = await login();
    const svg = await request(app)
      .get(`/api/orders/${o.id}/plotter/pages/1.svg?download=1`)
      .set(headers)
      .buffer(true)
      .parse((res, cb) => {
        let d = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (d += c));
        res.on('end', () => cb(null, d));
      });
    expect(svg.status).toBe(200);
    expect(svg.headers['content-type']).toContain('image/svg+xml');
    expect(svg.headers['content-disposition']).toContain('attachment');
    expect(svg.body).toContain('<svg');
    expect((await request(app).get(`/api/orders/${o.id}/plotter/pages/9.svg`).set(headers)).status).toBe(404);
  });
});

describe('плоттер', () => {
  it('статус, очередь и ручной запуск (mock)', async () => {
    const o = await makeOrder();
    const headers = await login();
    for (const s of ['CONFIRMED', 'QUEUED']) await request(app).post(`/api/orders/${o.id}/status`).set(headers).send({ status: s }).expect(200);
    const st = await request(app).get('/api/plotter/status').set(headers);
    expect(st.body.queued).toBe(1);
    expect(st.body.device.adapter).toBe('mock');
    const run = await request(app).post('/api/plotter/run-next').set(headers);
    expect(run.body.job.status).toBe('COMPLETED');
    const jobs = await request(app).get('/api/plotter/jobs').set(headers);
    expect(jobs.body[0].order.status).toBe('AWAITING_RESULT_REVIEW');
  });
});

describe('тарифы и каталог', () => {
  it('изменение тарифов и немедленное влияние на расчёт', async () => {
    const headers = await login();
    const list = await request(app).get('/api/tariffs').set(headers);
    expect(list.body.map((t: any) => [t.code, t.priceMinor])).toEqual([['TABLES', 2000], ['SCHEMES', 3000], ['GRAPHS', 3000]]);
    await request(app).put('/api/tariffs/TABLES').set(headers).send({ priceMinor: 2500 }).expect(200);
    expect((await h.c.pricing.calculate({ pages: 1, tablePages: 1 })).totalMinor).toBe(2000 + 2500);
    expect((await request(app).put('/api/tariffs/TABLES').set(headers).send({ priceMinor: -5 })).status).toBe(400);
    for (const bad of ['BOGUS', 'PLAIN']) expect((await request(app).put('/api/tariffs/' + bad).set(headers).send({ priceMinor: 5 })).status).toBe(400);
  });

  it('пакеты объёма: просмотр, замена, валидация', async () => {
    const headers = await login();
    const tiers = await request(app).get('/api/volume-tiers').set(headers);
    expect(tiers.body.map((t: any) => [t.minPages, t.priceMinor])).toEqual([[1, 2000], [5, 9000], [10, 16000], [15, 22000], [20, 28000], [30, 40000]]);
    const saved = await request(app).put('/api/volume-tiers').set(headers).send({ tiers: [{ minPages: 10, priceMinor: 15000 }, { minPages: 1, priceMinor: 1800 }] });
    expect(saved.status).toBe(200);
    expect(saved.body.map((t: any) => t.minPages)).toEqual([1, 10]);
    expect((await h.c.pricing.calculate({ pages: 10 })).totalMinor).toBe(15000);
    const noOne = await request(app).put('/api/volume-tiers').set(headers).send({ tiers: [{ minPages: 5, priceMinor: 9000 }] });
    expect(noOne.status).toBe(400);
    expect(noOne.body.error).toContain('1 страницу');
    expect((await request(app).put('/api/volume-tiers').set(headers).send({ tiers: [{ minPages: 1, priceMinor: 2000 }, { minPages: 5, priceMinor: 1000 }] })).status).toBe(400);
    expect((await request(app).put('/api/volume-tiers').set(headers).send({ tiers: [] })).status).toBe(400);
    expect((await h.c.pricing.getVolumeTiers()).length).toBe(2); // неудачные попытки ничего не сломали
  });

  it('CRUD категорий и услуг; отключённые не видны клиентам; используемые нельзя удалить', async () => {
    const headers = await login();
    const created = await request(app).post('/api/categories').set(headers).send({ slug: 'biology', name: 'Биология', emoji: '🧬' });
    expect(created.status).toBe(201);
    expect((await request(app).post('/api/categories').set(headers).send({ slug: 'biology', name: 'Дубль' })).status).toBe(409);
    expect((await request(app).post('/api/categories').set(headers).send({ slug: 'Bad Slug!', name: 'x' })).status).toBe(400);
    expect((await h.c.catalog.activeCategories()).map((c) => c.slug)).toContain('biology');
    await request(app).put(`/api/categories/${created.body.id}`).set(headers).send({ isActive: false }).expect(200);
    expect((await h.c.catalog.activeCategories()).map((c) => c.slug)).not.toContain('biology');
    await request(app).delete(`/api/categories/${created.body.id}`).set(headers).expect(200);

    await makeOrder();
    expect((await request(app).delete('/api/categories/1').set(headers)).status).toBe(409);

    const svc = await request(app).post('/api/services').set(headers).send({ code: 'CALLIGRAPHY', name: 'Каллиграфия', description: 'Особый стиль' });
    expect(svc.status).toBe(201);
    await request(app).put(`/api/services/${svc.body.id}`).set(headers).send({ name: 'Каллиграфия+' }).expect(200);
    await request(app).delete(`/api/services/${svc.body.id}`).set(headers).expect(200);
    const cat = await request(app).get('/api/catalog').set(headers);
    expect(cat.body.categories).toHaveLength(8);
    expect(cat.body.services).toHaveLength(4);
  });
});

describe('пользователи, поддержка, статистика', () => {
  it('список пользователей с агрегатами; блокировка', async () => {
    await makeOrder(100);
    const headers = await login();
    const res = await request(app).get('/api/users').set(headers);
    expect(res.body.items[0]).toMatchObject({ ordersCount: 1, spentMinor: 4000, telegramId: '100' });
    const uid = res.body.items[0].id;
    await request(app).post(`/api/users/${uid}/block`).set(headers).send({ isBlocked: true }).expect(200);
    expect((await h.c.users.getById(uid)).isBlocked).toBe(true);
    expect((await request(app).get('/api/users?q=ivan100').set(headers)).body.total).toBe(1);
    expect((await request(app).get('/api/users?q=nobody').set(headers)).body.total).toBe(0);
  });

  it('поддержка: ветки и ответ клиенту', async () => {
    const user = await h.c.users.upsertFromTelegram({ id: 100, first_name: 'Ivan' });
    await h.c.support.receive(user.id, 'Здравствуйте, вопрос по заказу');
    const headers = await login();
    const threads = await request(app).get('/api/support/threads').set(headers);
    expect(threads.body).toHaveLength(1);
    h.calls.length = 0;
    await request(app).post(`/api/support/${user.id}/reply`).set(headers).send({ text: 'Привет! Уже делаем.' }).expect(200);
    expect(h.texts(100).join('')).toContain('Уже делаем');
    const msgs = await request(app).get(`/api/support/${user.id}`).set(headers);
    expect(msgs.body.map((m: any) => m.direction)).toEqual(['IN', 'OUT']);
  });

  it('статистика', async () => {
    const o = await makeOrder();
    const headers = await login();
    for (const s of ['CONFIRMED', 'QUEUED', 'PROCESSING', 'AWAITING_RESULT_REVIEW', 'COMPLETED']) {
      await request(app).post(`/api/orders/${o.id}/status`).set(headers).send({ status: s }).expect(200);
    }
    const st = (await request(app).get('/api/stats').set(headers)).body;
    expect(st.revenueMinor).toBe(4000);
    expect(st.orders).toMatchObject({ today: 1, week: 1, month: 1, total: 1 });
    expect(st.users.total).toBe(1);
  });
});
