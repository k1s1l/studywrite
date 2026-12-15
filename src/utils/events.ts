import { EventEmitter } from 'node:events';

/** Минимальный типизированный эмиттер. */
export class TypedEmitter<Events extends Record<string, unknown>> {
  private readonly ee = new EventEmitter();
  on<K extends keyof Events & string>(event: K, fn: (payload: Events[K]) => void | Promise<void>): void {
    this.ee.on(event, fn as (...a: unknown[]) => void);
  }
  emit<K extends keyof Events & string>(event: K, payload: Events[K]): void {
    for (const fn of this.ee.listeners(event)) {
      try {
        const r = (fn as (p: unknown) => unknown)(payload);
        if (r && typeof (r as Promise<unknown>).catch === 'function') (r as Promise<unknown>).catch(() => undefined);
      } catch {
        /* слушатели не должны ломать бизнес-логику */
      }
    }
  }
}
