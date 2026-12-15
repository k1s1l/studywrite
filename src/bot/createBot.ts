import { Telegraf } from 'telegraf';
import type { Container } from '../container';
import { logger } from '../utils/logger';
import { registerAdminHandlers } from './handlers/admin';
import { registerMenuHandlers } from './handlers/menu';
import { registerOrderHandlers } from './handlers/orders';
import { registerSupportHandlers } from './handlers/support';
import { handleError, privateOnly, rateLimit, userContext } from './middleware';
import { mainMenu } from './keyboards';
import { registerOrderWizard } from './scenes/orderWizard';

export function createBot(c: Container, token: string): Telegraf {
  const bot = new Telegraf(token, { handlerTimeout: 120_000 });

  bot.use(privateOnly);
  bot.use(rateLimit(c.config.rateLimit.max, c.config.rateLimit.windowMs));
  bot.use(userContext(c));

  registerMenuHandlers(bot, c);
  registerAdminHandlers(bot, c);
  registerOrderWizard(bot, c);
  registerSupportHandlers(bot, c);
  registerOrderHandlers(bot, c);

  // всё остальное — подсказка с меню
  bot.on('message', async (ctx) => {
    await ctx.reply('Выберите действие в меню:', mainMenu());
  });
  bot.on('callback_query', async (ctx) => {
    await ctx.answerCbQuery('Эта кнопка устарела. Откройте меню: /start').catch(() => undefined);
  });

  bot.catch((err, ctx) => void handleError(err, ctx));
  logger.debug('бот сконфигурирован');
  return bot;
}
