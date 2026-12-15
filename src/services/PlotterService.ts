import fs from 'node:fs/promises';
import path from 'node:path';
import type { PlotJob, Prisma } from '@prisma/client';
import type { Db } from '../database/prisma';
import type { PlotterAdapter } from '../plotter/PlotterAdapter';
import { analyzeFile } from '../plotter/preflight';
import { pageToSvg } from '../plotter/svg';
import type { FileAnalysis, PaperSpec, PlotPageGeometry } from '../plotter/types';
import { AppError, NotFoundError } from '../utils/errors';
import { logger } from '../utils/logger';
import type { FileService } from './FileService';
import { extractPdfPages } from '../plotter/pdfVector';
import { optimizeOrder } from '../plotter/svg';

export interface PlotterListener {
  onStarted?(orderId: number): Promise<void> | void;
  onFinished?(orderId: number): Promise<void> | void;
  onFailed?(orderId: number, error: string): Promise<void> | void;
}

/**
 * Подготовка файлов и очередь печати. Работает только через интерфейс PlotterAdapter.
 *
 * Жизненный цикл PlotJob:
 *   PREPARING → (NEEDS_REVIEW → [ручное одобрение]) → READY → QUEUED → RUNNING → COMPLETED | FAILED
 * Автоматически печатаются только задачи без блокирующих причин; остальные выполняет оператор вручную.
 */
export class PlotterService {
  private listener: PlotterListener = {};
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private abort: AbortController | null = null;

  constructor(
    private readonly db: Db,
    private readonly files: FileService,
    private readonly adapter: PlotterAdapter,
    private readonly paper: PaperSpec,
    private readonly pollIntervalMs = 5000,
  ) {}

  setListener(l: PlotterListener): void {
    this.listener = l;
  }

  // ── Подготовка ───────────────────────────────────────────
  /** Анализирует файл заказа, строит траектории и превью, создаёт/обновляет PlotJob. */
  async prepareJob(orderId: number): Promise<PlotJob> {
    const order = await this.db.order.findUnique({ where: { id: orderId }, include: { files: { orderBy: { id: 'asc' } } } });
    if (!order) throw new NotFoundError('Заказ');
    const file = order.files[0];
    if (!file) throw new AppError('У заказа нет файла', 'NO_FILE');

    let analysis: FileAnalysis | null = null;
    let failure: string | null = null;
    try {
      const data = await this.files.read(file.storedPath);
      analysis = await analyzeFile({
        kind: file.ext === 'jpeg' ? 'jpg' : (file.ext as 'pdf' | 'docx' | 'png' | 'jpg'),
        data,
        orderedPages: order.pages,
        hasMathContent: order.tablePages + order.schemePages + order.graphPages > 0,
        paper: this.paper,
      });
      await this.writePreviews(orderId, analysis.geometry);
    } catch (e) {
      failure = (e as Error).message;
      logger.error({ err: e, orderId }, 'plotter: анализ файла не удался');
    }

    const reasons = analysis?.reasons ?? [
      { code: 'ANALYSIS_FAILED', severity: 'blocking', message: `Не удалось проанализировать файл: ${failure}` },
    ];
    const needsReview = reasons.some((r) => r.severity === 'blocking');
    const { geometry: _g, ...analysisJson } = analysis ?? ({} as FileAnalysis);
    const data: Prisma.PlotJobUncheckedCreateInput = {
      orderId,
      status: needsReview ? 'NEEDS_REVIEW' : 'READY',
      totalPages: analysis?.pageCount ?? order.pages,
      adapter: this.adapter.name,
      reasons: reasons as unknown as Prisma.InputJsonValue,
      analysis: analysis ? (analysisJson as unknown as Prisma.InputJsonValue) : undefined,
      error: failure,
      donePages: 0,
    };
    return this.db.plotJob.upsert({ where: { orderId }, create: data, update: { ...data, reviewedBy: null, reviewedAt: null } });
  }

  private previewPath(orderId: number, page: number): string {
    return this.files.resolve(path.join('plotter', String(orderId), `page-${page}.svg`));
  }

  private async writePreviews(orderId: number, geometry: PlotPageGeometry[]): Promise<void> {
    const dir = path.dirname(this.previewPath(orderId, 1));
    await fs.rm(dir, { recursive: true, force: true });
    if (!geometry.length) return;
    await fs.mkdir(dir, { recursive: true });
    await Promise.all(geometry.map((g) => fs.writeFile(this.previewPath(orderId, g.index + 1), pageToSvg(g, this.paper))));
  }

  /** SVG-превью/экспорт страницы (нумерация с 1). Для растровых файлов и DOCX превью нет. */
  async getPageSvg(orderId: number, page: number): Promise<string> {
    if (!Number.isInteger(page) || page < 1) throw new AppError('Некорректный номер страницы', 'BAD_PAGE');
    try {
      return await fs.readFile(this.previewPath(orderId, page), 'utf8');
    } catch {
      throw new NotFoundError('Превью страницы (доступно только для векторных PDF)');
    }
  }

  /** Ручное подтверждение: оператор проверил файл и берёт ответственность за дальнейшую обработку. */
  async approveReview(orderId: number, reviewer: string): Promise<PlotJob> {
    const job = await this.requireJob(orderId);
    if (job.status !== 'NEEDS_REVIEW') throw new AppError('Задача не ожидает ручной проверки', 'BAD_JOB_STATE', 409);
    return this.db.plotJob.update({ where: { orderId }, data: { status: 'READY', reviewedBy: reviewer, reviewedAt: new Date() } });
  }

  // ── Очередь ──────────────────────────────────────────────
  async enqueue(orderId: number): Promise<PlotJob> {
    const job = await this.requireJob(orderId);
    if (job.status === 'QUEUED') return job;
    if (job.status !== 'READY') {
      throw new AppError(
        job.status === 'NEEDS_REVIEW'
          ? 'Файл требует ручной проверки — одобрите его в карточке заказа перед постановкой в очередь'
          : `Задачу нельзя поставить в очередь из состояния ${job.status}`,
        'JOB_NOT_READY',
        409,
      );
    }
    return this.db.plotJob.update({ where: { orderId }, data: { status: 'QUEUED', queuedAt: new Date() } });
  }

  /** Убирает задачу из очереди (если не выполняется). */
  async release(orderId: number): Promise<void> {
    await this.db.plotJob.updateMany({ where: { orderId, status: 'QUEUED' }, data: { status: 'READY', queuedAt: null } });
  }

  async cancelJob(orderId: number): Promise<void> {
    const job = await this.db.plotJob.findUnique({ where: { orderId } });
    if (!job) return;
    if (job.status === 'RUNNING') this.abort?.abort();
    if (job.status !== 'COMPLETED') {
      await this.db.plotJob.update({ where: { orderId }, data: { status: 'CANCELLED', finishedAt: new Date() } });
    }
  }

  async markCompleted(orderId: number): Promise<void> {
    await this.db.plotJob.updateMany({
      where: { orderId, status: { in: ['READY', 'QUEUED', 'NEEDS_REVIEW'] } },
      data: { status: 'COMPLETED', finishedAt: new Date() },
    });
  }

  async retry(orderId: number): Promise<PlotJob> {
    const job = await this.requireJob(orderId);
    if (job.status !== 'FAILED' && job.status !== 'CANCELLED') throw new AppError('Повторить можно только неудавшуюся задачу', 'BAD_JOB_STATE', 409);
    return this.db.plotJob.update({ where: { orderId }, data: { status: 'QUEUED', queuedAt: new Date(), error: null, donePages: 0, finishedAt: null } });
  }

  async listJobs(opts: { status?: PlotJob['status'][] } = {}) {
    return this.db.plotJob.findMany({
      where: opts.status ? { status: { in: opts.status } } : undefined,
      orderBy: [{ queuedAt: 'asc' }, { createdAt: 'desc' }],
      take: 200,
      include: { order: { select: { id: true, pages: true, status: true, user: { select: { firstName: true, username: true } } } } },
    });
  }

  async getJob(orderId: number): Promise<PlotJob | null> {
    return this.db.plotJob.findUnique({ where: { orderId } });
  }

  async status() {
    const [device, queued, running] = await Promise.all([
      this.adapter.getStatus(),
      this.db.plotJob.count({ where: { status: 'QUEUED' } }),
      this.db.plotJob.count({ where: { status: 'RUNNING' } }),
    ]);
    return { device, queued, running, autorun: this.timer !== null, paper: this.paper };
  }

  // ── Исполнение ───────────────────────────────────────────
  /** Берёт самую старую автоматически печатаемую задачу из очереди и выполняет её. */
  async processNext(): Promise<PlotJob | null> {
    if (this.busy) return null;
    this.busy = true;
    try {
      const candidates = await this.db.plotJob.findMany({ where: { status: 'QUEUED' }, orderBy: { queuedAt: 'asc' }, take: 20 });
      const next = candidates.find((j) => (j.analysis as { autoPlottable?: boolean } | null)?.autoPlottable === true);
      if (!next) return null;
      const claimed = await this.db.plotJob.updateMany({
        where: { id: next.id, status: 'QUEUED' },
        data: { status: 'RUNNING', startedAt: new Date(), donePages: 0, error: null },
      });
      if (claimed.count === 0) return null;
      return await this.run(next.orderId);
    } finally {
      this.busy = false;
    }
  }

  private async run(orderId: number): Promise<PlotJob> {
    this.abort = new AbortController();
    try {
      await this.adapter.connect();
      await this.listener.onStarted?.(orderId);
      const file = await this.db.orderFile.findFirst({ where: { orderId }, orderBy: { id: 'asc' } });
      if (!file) throw new Error('Файл заказа не найден');
      const pages = await extractPdfPages(new Uint8Array(await this.files.read(file.storedPath)));
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        await this.adapter.plotPage(
          { orderId, pageIndex: i, totalPages: pages.length, widthMm: p.widthMm, heightMm: p.heightMm, paths: optimizeOrder(p.paths) },
          this.abort.signal,
        );
        await this.db.plotJob.update({ where: { orderId }, data: { donePages: i + 1 } });
      }
      const done = await this.db.plotJob.update({ where: { orderId }, data: { status: 'COMPLETED', finishedAt: new Date() } });
      await this.listener.onFinished?.(orderId);
      return done;
    } catch (e) {
      const msg = (e as Error).message;
      logger.error({ err: e, orderId }, 'plotter: ошибка печати');
      const cancelled = (await this.db.plotJob.findUnique({ where: { orderId } }))?.status === 'CANCELLED';
      const failed = cancelled ? await this.requireJob(orderId) : await this.db.plotJob.update({ where: { orderId }, data: { status: 'FAILED', error: msg, finishedAt: new Date() } });
      if (!cancelled) await this.listener.onFailed?.(orderId, msg);
      return failed;
    } finally {
      this.abort = null;
    }
  }

  startWorker(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.processNext().catch((e) => logger.error({ err: e }, 'plotter: сбой воркера'));
    }, this.pollIntervalMs);
    logger.info({ adapter: this.adapter.name }, 'plotter: автоматическая очередь запущена');
  }

  async stopWorker(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.adapter.disconnect().catch(() => undefined);
  }

  private async requireJob(orderId: number): Promise<PlotJob> {
    const job = await this.db.plotJob.findUnique({ where: { orderId } });
    if (!job) throw new NotFoundError('Задача плоттера');
    return job;
  }
}
