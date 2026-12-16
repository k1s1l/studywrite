import type { Telegraf } from 'telegraf';
import type { Container } from '../../container';
import { esc } from '../../services/NotificationService';
import { formatMoney } from '../../utils/money';
import { backToMenu, catalogKb, mainMenu } from '../keyboards';
import { ABOUT, minPerPage, priceListText, WELCOME } from '../texts';
import { getUser, type Ctx } from '../types';
import { answer, show } from '../ui';

export function registerMenuHandlers(bot: Telegraf, c: Container): void {
  const home = async (ctx: Ctx) => {
    // выход в меню прерывает незавершённые диалоги (но не удаляет черновик заказа молча — он сбрасывается новым заказом)
    await answer(ctx);
    await show(ctx, WELCOME, mainMenu());
  };

  bot.start(async (ctx: Ctx) => {
    const s = await c.users.getSession(getUser(ctx).id);
    if (s?.scene === 'support') await c.users.clearSession(getUser(ctx).id);
    await ctx.reply(WELCOME, { parse_mode: 'HTML', ...mainMenu() });
  });
  bot.command('menu', async (ctx: Ctx) => void (await ctx.reply(WELCOME, { parse_mode: 'HTML', ...mainMenu() })));
  bot.action('m:home', home);

  bot.action('m:cat', async (ctx: Ctx) => {
    await answer(ctx);
    const [services, categories, tiers] = await Promise.all([c.catalog.activeServices(), c.catalog.activeCategories(), c.pricing.getVolumeTiers()]);
    const from = tiers.length ? minPerPage(tiers) : 0;
    const text =
      '<b>📚 Каталог услуг</b>\n\n<b>Варианты оформления</b>\n' +
      services.map((s) => `${s.emoji} <b>${esc(s.name)}</b>\n<i>${esc(s.description)}</i>`).join('\n\n') +
      '\n\n<b>Предметы</b>\n' +
      categories.map((x) => `${x.emoji} ${esc(x.name)}`).join(' · ') +
      `\n\n💰 Переписывание — от <b>${formatMoney(from)}</b> за страницу: чем больше объём, тем дешевле (см. «Прайс-лист»).`;
    await show(ctx, text, catalogKb());
  });

  bot.action('m:price', async (ctx: Ctx) => {
    await answer(ctx);
    const [tiers, surcharges] = await Promise.all([c.pricing.getVolumeTiers(), c.pricing.getTariffs()]);
    const text = '<b>💰 Прайс-лист</b>\n\n' + priceListText(tiers, surcharges) + '\n\n<i>Точная сумма показывается перед подтверждением заказа.</i>';
    await show(ctx, text, catalogKb());
  });

  bot.action('m:about', async (ctx: Ctx) => {
    await answer(ctx);
    await show(ctx, ABOUT, backToMenu());
  });
}
