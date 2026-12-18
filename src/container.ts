import type { AppConfig } from './config/env';
import { createPrisma, type Db } from './database/prisma';
import { HandwritingService } from './handwriting/HandwritingService';
import { createAdapter } from './plotter/createAdapter';
import type { PlotterAdapter } from './plotter/PlotterAdapter';
import { CatalogService } from './services/CatalogService';
import { FileService } from './services/FileService';
import { NotificationService, type Sender } from './services/NotificationService';
import { OrderService } from './services/OrderService';
import { PlotterService } from './services/PlotterService';
import { PricingService } from './services/PricingService';
import { StatsService } from './services/StatsService';
import { SupportService } from './services/SupportService';
import { UserService } from './services/UserService';
import { logger } from './utils/logger';

export interface Container {
  config: AppConfig;
  db: Db;
  users: UserService;
  catalog: CatalogService;
  pricing: PricingService;
  files: FileService;
  plotter: PlotterService;
  orders: OrderService;
  notifier: NotificationService;
  support: SupportService;
  stats: StatsService;
  handwriting: HandwritingService;
}

/** Композиция зависимостей. Sender и адаптер плоттера можно подменить (тесты, реальное устройство). */
export function createContainer(
  config: AppConfig,
  deps: { db?: Db; sender?: Sender | null; adapter?: PlotterAdapter } = {},
): Container {
  const db = deps.db ?? createPrisma(config.databaseUrl);
  const files = new FileService(config.uploadDir, config.maxFileSizeBytes);
  const users = new UserService(db);
  const catalog = new CatalogService(db);
  const pricing = new PricingService(db);
  const adapter = deps.adapter ?? createAdapter(config.plotter.adapter);
  const plotter = new PlotterService(
    db,
    files,
    adapter,
    { widthMm: config.plotter.paperWidthMm, heightMm: config.plotter.paperHeightMm, marginMm: config.plotter.marginMm },
    config.plotter.pollIntervalMs,
  );
  const orders = new OrderService(db, pricing, plotter, { maxPages: config.maxPages });
  const notifier = new NotificationService(db, files, deps.sender ?? null, config.adminTelegramIds, config.adminPanelUrl);
  const support = new SupportService(db, notifier);
  const stats = new StatsService(db);
  const handwriting = new HandwritingService(db, config.uploadDir);

  // Уведомления клиентам и администраторам
  orders.events.on('created', ({ orderId }) => void notifier.schedule(() => notifier.onOrderCreated(orderId)));
  orders.events.on('statusChanged', (e) => void notifier.schedule(() => notifier.onStatusChanged(e)));

  // Плоттер → статусы заказа
  plotter.setListener({
    onStarted: async (orderId) => {
      await orders.transition(orderId, 'PROCESSING', { type: 'PLOTTER', label: adapter.name }, 'Печать начата');
    },
    onFinished: async (orderId) => {
      await orders.transition(orderId, 'AWAITING_RESULT_REVIEW', { type: 'PLOTTER', label: adapter.name }, 'Печать завершена, ожидается проверка результата');
    },
    onFailed: async (orderId, error) => {
      logger.error({ orderId, error }, 'печать не удалась — заказ остаётся «В обработке», требуется вмешательство администратора');
    },
  });

  return { config, db, users, catalog, pricing, files, plotter, orders, notifier, support, stats, handwriting };
}
