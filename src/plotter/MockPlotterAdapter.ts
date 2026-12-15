import type { PlotPageJob, PlotterAdapter, PlotterStatus } from './PlotterAdapter';

export interface MockOptions {
  msPerPath?: number;
  /** Номер страницы (с 0), на которой имитировать сбой — для тестов */
  failOnPage?: number;
}

/** Тестовая реализация: ничего не рисует, имитирует работу устройства и запоминает «нарисованное». */
export class MockPlotterAdapter implements PlotterAdapter {
  readonly name = 'mock';
  readonly plotted: { orderId: number; pageIndex: number; paths: number }[] = [];
  private connected = false;
  private busy = false;

  constructor(private readonly opts: MockOptions = {}) {}

  async connect(): Promise<void> {
    this.connected = true;
  }
  async disconnect(): Promise<void> {
    this.connected = false;
  }
  async getStatus(): Promise<PlotterStatus> {
    if (!this.connected) return { adapter: this.name, state: 'disconnected', detail: 'Имитация: устройство не подключено' };
    return { adapter: this.name, state: this.busy ? 'busy' : 'idle', detail: 'Имитация: физический плоттер не используется' };
  }

  async plotPage(job: PlotPageJob, signal?: AbortSignal): Promise<void> {
    if (!this.connected) throw new Error('Плоттер не подключён');
    if (this.busy) throw new Error('Плоттер занят');
    this.busy = true;
    try {
      if (this.opts.failOnPage === job.pageIndex) throw new Error(`Имитация сбоя на странице ${job.pageIndex + 1}`);
      const delay = this.opts.msPerPath ?? 1;
      for (const _path of job.paths) {
        if (signal?.aborted) throw new Error('Печать прервана');
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      }
      this.plotted.push({ orderId: job.orderId, pageIndex: job.pageIndex, paths: job.paths.length });
    } finally {
      this.busy = false;
    }
  }
}
