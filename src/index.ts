import './utils/bigint';
import fs from 'node:fs/promises';
import { Telegram } from 'telegraf';
import { createAdminApp } from './admin/server';
import { createBot } from './bot/createBot';
import { createSiteApp } from './site/server';
import { assertAdminConfig, loadConfig } from './config/env';
import { createContainer } from './container';
import { seed } from './database/seed';
import { logger } from './utils/logger';

async function main(): Promise<void> {
  const config = loadConfig();
  assertAdminConfig(config);
  await fs.mkdir(config.uploadDir, { recursive: true });

  // Клиент Telegram API нужен уведомлениям (контейнеру) до запуска приёма сообщений ботом
  const telegram = config.botToken ? new Telegram(config.botToken) : null;
  const c = createContainer(config, { sender: telegram });
  await c.db.$connect();
  await seed(c.db); // идемпотентно: создаёт тарифы/предметы/оформления только если их ещё нет

  const server = createAdminApp(c).listen(config.port, () => logger.info(`Админ-панель: http://localhost:${config.port}`));

  const site = config.sitePort
    ? createSiteApp(c).listen(config.sitePort, () => logger.info(`Сайт «Ваш почерк»: http://localhost:${config.sitePort}`))
    : null;
  const purge = () =>
    void c.handwriting
      .purgeStale()
      .then((n) => n && logger.info(`Удалено неиспользуемых почерков: ${n}`))
      .catch((err) => logger.error({ err }, 'purgeStale'));
  purge();
  const purgeTimer = setInterval(purge, 24 * 3_600_000);
  purgeTimer.unref();

  let tgBot: ReturnType<typeof createBot> | null = null;
  if (config.botToken) {
    tgBot = createBot(c, config.botToken);
    const me = await tgBot.telegram.getMe();
    await tgBot.telegram.setMyCommands([
      { command: 'start', description: 'Главное меню' },
      { command: 'new', description: 'Новый заказ' },
      { command: 'orders', description: 'Мои заказы' },
      { command: 'support', description: 'Поддержка' },
    ]);
    void tgBot.launch({ dropPendingUpdates: false }).catch((e) => {
      logger.fatal({ err: e }, 'бот остановлен из-за ошибки');
      process.exit(1);
    });
    logger.info(`Бот запущен: @${me.username}`);
    if (config.adminTelegramIds.length === 0) logger.warn('ADMIN_TELEGRAM_IDS пуст: уведомления администраторам отправляться не будут');
  } else {
    logger.warn('BOT_TOKEN не задан — запущена только админ-панель. См. README → «Подключение бота».');
  }

  if (config.plotter.autorun) c.plotter.startWorker();

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info(`${signal}: останавливаюсь…`);
    tgBot?.stop(signal);
    await c.plotter.stopWorker();
    await c.notifier.idle();
    await new Promise<void>((r) => server.close(() => r()));
    if (site) await new Promise<void>((r) => site.close(() => r()));
    await c.db.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandledRejection'));
}

main().catch((err) => {
  logger.fatal({ err }, 'не удалось запустить приложение');
  process.exit(1);
});
