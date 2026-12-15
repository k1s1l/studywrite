import type { PlotPath } from './types';

export interface PlotterStatus {
  adapter: string;
  state: 'disconnected' | 'idle' | 'busy' | 'error';
  detail?: string;
}

/** Задание на одну страницу: траектории в мм, перо опускается на каждом пути целиком. */
export interface PlotPageJob {
  orderId: number;
  pageIndex: number; // с 0
  totalPages: number;
  widthMm: number;
  heightMm: number;
  paths: PlotPath[];
}

/**
 * Контракт драйвера плоттера. Всё остальное приложение работает только с этим интерфейсом.
 * Чтобы подключить реальное устройство (AxiDraw, GRBL, HPGL и т. п.), реализуйте этот интерфейс
 * и зарегистрируйте адаптер в createAdapter.ts — остальной код менять не нужно.
 */
export interface PlotterAdapter {
  readonly name: string;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  getStatus(): Promise<PlotterStatus>;
  /**
   * Нарисовать одну страницу. Должна завершаться только когда страница реально закончена
   * (после этого оператор меняет лист). При abort — поднять перо и выбросить ошибку.
   */
  plotPage(job: PlotPageJob, signal?: AbortSignal): Promise<void>;
}
