import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createContainer } from '../src/container';
import { MockPlotterAdapter } from '../src/plotter/MockPlotterAdapter';
import { analyzeFile } from '../src/plotter/preflight';
import { extractPdfPages, parseContentStream } from '../src/plotter/pdfVector';
import { optimizeOrder, pageToSvg } from '../src/plotter/svg';
import { JPG_MIN, makeHarness, makePdf, PNG_1x1, resetDb, type Harness } from './helpers';

const paper = { widthMm: 210, heightMm: 297, marginMm: 10 };
const base = { orderedPages: 1, hasMathContent: false, paper };

describe('извлечение векторных траекторий из PDF', () => {
  it('parseContentStream: линии, прямоугольники, кривые, трансформации q/Q/cm', () => {
    const toMm = (x: number, y: number): [number, number] => [x, y];
    const r = parseContentStream('q 2 0 0 2 10 10 cm 0 0 m 5 0 l 5 5 l S Q 100 100 20 10 re S 0 0 m 10 10 20 10 30 0 c S', toMm);
    expect(r.paths).toHaveLength(3);
    expect(r.paths[0].points).toEqual([[10, 10], [20, 10], [20, 20]]); // масштаб ×2 + сдвиг применены
    expect(r.paths[1].closed).toBe(true);
    expect(r.paths[1].points[0]).toEqual([100, 100]);
    expect(r.paths[2].points.length).toBeGreaterThan(10); // кривая разбита на отрезки
    expect(r.paths[2].points.at(-1)).toEqual([30, 0]);
  });

  it('parseContentStream: текст и объекты считаются, но не превращаются в пути; n сбрасывает путь', () => {
    const r = parseContentStream('BT /F1 12 Tf (Hi) Tj ET /Im1 Do 0 0 10 10 re n 0 0 m 1 1 l S', (x, y) => [x, y]);
    expect(r.textOps).toBe(1);
    expect(r.objectOps).toBe(1);
    expect(r.paths).toHaveLength(1);
  });

  it('извлекает пути из реального PDF, y-ось перевёрнута в систему «сверху вниз», мм', async () => {
    const pages = await extractPdfPages(new Uint8Array(await makePdf({ lines: true })));
    expect(pages).toHaveLength(1);
    expect(pages[0].widthMm).toBeCloseTo(210, 0);
    expect(pages[0].paths.length).toBeGreaterThanOrEqual(2);
    // прямоугольник x=80..280pt → 28.2..98.8 мм; y=600..700pt от низа → сверху 50..85 мм
    const rect = pages[0].paths.find((p) => p.closed)!;
    const xs = rect.points.map((p) => p[0]);
    const ys = rect.points.map((p) => p[1]);
    expect(Math.min(...xs)).toBeCloseTo(28.22, 1);
    expect(Math.max(...xs)).toBeCloseTo(98.79, 1);
    expect(Math.min(...ys)).toBeCloseTo((841.89 - 700) * 0.352778, 1);
  });
});

describe('предварительная проверка (preflight)', () => {
  it('чисто векторный PDF в пределах полей → автоматическая печать возможна', async () => {
    const a = await analyzeFile({ ...base, kind: 'pdf', data: await makePdf() });
    expect(a.reasons.filter((r) => r.severity === 'blocking')).toEqual([]);
    expect(a.autoPlottable).toBe(true);
    expect(a.pageCount).toBe(1);
    expect(a.geometry[0].paths.length).toBeGreaterThan(0);
  });

  it('PDF с текстом → ручная проверка (текст не угадываем)', async () => {
    const a = await analyzeFile({ ...base, kind: 'pdf', data: await makePdf({ text: true }) });
    expect(a.autoPlottable).toBe(false);
    expect(a.reasons.map((r) => r.code)).toContain('TEXT_NOT_VECTORIZED');
  });

  it('элементы за полями → блокирующая причина', async () => {
    const a = await analyzeFile({ ...base, kind: 'pdf', data: await makePdf({ outOfBounds: true }) });
    expect(a.reasons.map((r) => r.code)).toContain('OUT_OF_BOUNDS');
    expect(a.autoPlottable).toBe(false);
  });

  it('несовпадение числа страниц и формата бумаги', async () => {
    const a = await analyzeFile({ ...base, orderedPages: 3, kind: 'pdf', data: await makePdf({ size: [420, 595] }) });
    const codes = a.reasons.map((r) => r.code);
    expect(codes).toContain('PAGE_COUNT_MISMATCH');
    expect(codes).toContain('PAGE_SIZE_MISMATCH');
  });

  it('математическое содержимое даёт предупреждение, но не блокирует само по себе', async () => {
    const a = await analyzeFile({ ...base, hasMathContent: true, kind: 'pdf', data: await makePdf() });
    expect(a.reasons.find((r) => r.code === 'MATH_CONTENT')?.severity).toBe('warning');
    expect(a.autoPlottable).toBe(true);
  });

  it('растр и DOCX всегда уходят на ручную проверку', async () => {
    const png = await analyzeFile({ ...base, kind: 'png', data: PNG_1x1 });
    expect(png.reasons.map((r) => r.code)).toContain('RASTER_NEEDS_VECTORIZATION');
    expect(png.reasons.map((r) => r.code)).toContain('LOW_RESOLUTION');
    expect(png.autoPlottable).toBe(false);
    const jpg = await analyzeFile({ ...base, kind: 'jpg', data: JPG_MIN });
    expect(jpg.autoPlottable).toBe(false);
    const docx = await analyzeFile({ ...base, kind: 'docx', data: Buffer.from('PK') });
    expect(docx.reasons.map((r) => r.code)).toContain('DOCX_NEEDS_CONVERSION');
  });

  it('повреждённый PDF не роняет систему', async () => {
    const a = await analyzeFile({ ...base, kind: 'pdf', data: Buffer.from('%PDF-1.4 garbage') });
    expect(a.reasons.map((r) => r.code)).toContain('PDF_UNREADABLE');
    expect(a.autoPlottable).toBe(false);
  });
});

describe('SVG и оптимизация', () => {
  it('экспорт в SVG содержит пути в мм и подсвечивает выход за поля', () => {
    const svg = pageToSvg(
      { index: 0, widthMm: 210, heightMm: 297, paths: [{ points: [[20, 20], [50, 50]] }, { points: [[1, 1], [5, 5]] }] },
      paper,
    );
    expect(svg).toContain('width="210mm"');
    expect(svg).toContain('d="M20 20 L50 50"');
    expect(svg).toContain('#e5484d'); // красный слой для out-of-bounds
  });

  it('оптимизация порядка сохраняет геометрию (только порядок/направление)', () => {
    const paths = [
      { points: [[100, 100], [110, 110]] as [number, number][] },
      { points: [[0, 0], [10, 0]] as [number, number][] },
      { points: [[12, 0], [30, 0]] as [number, number][] },
    ];
    const out = optimizeOrder(paths);
    expect(out).toHaveLength(3);
    expect(out[0].points).toEqual([[0, 0], [10, 0]]);
    const norm = (ps: typeof out) => ps.map((p) => JSON.stringify([...p.points].sort())).sort();
    expect(norm(out)).toEqual(norm(paths));
  });
});

describe('MockPlotterAdapter', () => {
  it('имитирует работу и запоминает страницы', async () => {
    const a = new MockPlotterAdapter({ msPerPath: 0 });
    expect((await a.getStatus()).state).toBe('disconnected');
    await a.connect();
    expect((await a.getStatus()).state).toBe('idle');
    await a.plotPage({ orderId: 1, pageIndex: 0, totalPages: 1, widthMm: 210, heightMm: 297, paths: [{ points: [[1, 1], [2, 2]] }] });
    expect(a.plotted).toEqual([{ orderId: 1, pageIndex: 0, paths: 1 }]);
  });
  it('падает без подключения и на заданной странице', async () => {
    const a = new MockPlotterAdapter({ msPerPath: 0, failOnPage: 0 });
    const job = { orderId: 1, pageIndex: 0, totalPages: 1, widthMm: 1, heightMm: 1, paths: [] };
    await expect(a.plotPage(job)).rejects.toThrow(/не подключён/);
    await a.connect();
    await expect(a.plotPage(job)).rejects.toThrow(/сбоя/);
  });
});

describe('PlotterService (очередь + БД)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await makeHarness();
  });
  beforeEach(async () => {
    await resetDb();
  });

  async function newOrder(pdf: Buffer, pages = 1, ext = 'pdf') {
    const user = await h.c.users.upsertFromTelegram({ id: 42, first_name: 'T' });
    const file = await h.c.files.store(user.id, `a.${ext}`, pdf);
    const { order } = await h.c.orders.create({
      userId: user.id, categoryId: 1, serviceId: 1, pages, tablePages: 0, schemePages: 0, graphPages: 0, file, idempotencyKey: crypto.randomUUID(),
    });
    return order;
  }

  it('векторный PDF: задача READY, превью SVG, очередь → печать на mock → статусы заказа обновляются', async () => {
    const order = await newOrder(await makePdf({ pages: 2 }), 2);
    const job = await h.c.plotter.getJob(order.id);
    expect(job?.status).toBe('READY');
    expect(await h.c.plotter.getPageSvg(order.id, 2)).toContain('<svg');

    await h.c.orders.transition(order.id, 'CONFIRMED', { type: 'ADMIN' });
    await h.c.orders.transition(order.id, 'QUEUED', { type: 'ADMIN' });
    expect((await h.c.plotter.getJob(order.id))?.status).toBe('QUEUED');

    const done = await h.c.plotter.processNext();
    expect(done?.status).toBe('COMPLETED');
    expect(done?.donePages).toBe(2);
    expect(h.adapter.plotted.map((p) => p.pageIndex)).toEqual([0, 1]);
    const after = await h.c.orders.get(order.id);
    expect(after.status).toBe('AWAITING_RESULT_REVIEW');
    expect(after.history.map((x) => x.toStatus)).toContain('PROCESSING');
    expect(await h.c.plotter.processNext()).toBeNull(); // очередь пуста
  });

  it('файл с текстом: NEEDS_REVIEW, в очередь нельзя без ручного одобрения, автопечать его не берёт', async () => {
    const order = await newOrder(await makePdf({ text: true }));
    expect((await h.c.plotter.getJob(order.id))?.status).toBe('NEEDS_REVIEW');
    await h.c.orders.transition(order.id, 'CONFIRMED', { type: 'ADMIN' });
    await expect(h.c.orders.transition(order.id, 'QUEUED', { type: 'ADMIN' })).rejects.toThrow(/ручной проверки/);
    expect((await h.c.orders.get(order.id)).status).toBe('CONFIRMED'); // статус не изменился

    await h.c.plotter.approveReview(order.id, 'admin:test');
    await h.c.orders.transition(order.id, 'QUEUED', { type: 'ADMIN' });
    expect(await h.c.plotter.processNext()).toBeNull(); // нужна ручная обработка — не печатаем неполный результат
    expect((await h.c.plotter.getJob(order.id))?.status).toBe('QUEUED');
  });

  it('сбой устройства: задача FAILED, заказ не теряется; повтор возможен', async () => {
    const h2 = await makeHarness();
    const bad = new MockPlotterAdapter({ msPerPath: 0, failOnPage: 0 });
    const c2 = createContainer(h2.c.config, { adapter: bad, sender: null });
    const user = await c2.users.upsertFromTelegram({ id: 77, first_name: 'T' });
    const file = await c2.files.store(user.id, 'a.pdf', await makePdf());
    const { order } = await c2.orders.create({ userId: user.id, categoryId: 1, serviceId: 1, pages: 1, tablePages: 0, schemePages: 0, graphPages: 0, file, idempotencyKey: crypto.randomUUID() });
    await c2.orders.transition(order.id, 'CONFIRMED', { type: 'ADMIN' });
    await c2.orders.transition(order.id, 'QUEUED', { type: 'ADMIN' });
    const res = await c2.plotter.processNext();
    expect(res?.status).toBe('FAILED');
    expect(res?.error).toMatch(/сбоя/);
    expect((await c2.orders.get(order.id)).status).toBe('PROCESSING');
    expect((await c2.plotter.retry(order.id)).status).toBe('QUEUED');
  });

  it('отмена заказа отменяет задачу плоттера', async () => {
    const order = await newOrder(await makePdf());
    await h.c.orders.transition(order.id, 'CANCELLED', { type: 'ADMIN' }, 'тест');
    expect((await h.c.plotter.getJob(order.id))?.status).toBe('CANCELLED');
  });

});
