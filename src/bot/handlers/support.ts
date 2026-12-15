import type { Telegraf } from 'telegraf';
import type { Container } from '../../container';
import { esc } from '../../services/NotificationService';
import { backToMenu, supportCancelKb, supportKb } from '../keyboards';
import { getUser, type Ctx } from '../types';
import { answer, show } from '../ui';

export const SUPPORT_SCENE = 'support';

export function registerSupportHandlers(bot: Telegraf, c: Container): void {
  const contact = c.config.supportUsername ? `\nИли напишите нам напрямую: @${esc(c.config.supportUsername)}` : '';

  bot.action('m:support', async (ctx: Ctx) => {
    await answer(ctx);
    await show(ctx, `<b>💬 Поддержка</b>\nЕсть вопрос по заказу или сервису? Напишите нам — мы ответим прямо здесь, в боте.${contact}`, supportKb());
  });
  bot.command('support', async (ctx: Ctx) => {
    await ctx.reply(`<b>💬 Поддержка</b>\nЕсть вопрос по заказу или сервису? Напишите нам — мы ответим прямо здесь, в боте.${contact}`, { parse_mode: 'HTML', ...supportKb() });
  });

  bot.action('sp:write', async (ctx: Ctx) => {
    await c.users.setSession(getUser(ctx).id, { scene: SUPPORT_SCENE, step: 'message', data: {} });
    await answer(ctx);
    await show(ctx, '✉️ Напишите ваше сообщение одним текстом (до 2000 символов).', supportCancelKb());
  });

  bot.action(/^sp:o:(\d+)$/, async (ctx: Ctx) => {
    const orderId = Number(ctx.match![1]);
    await c.orders.getForUser(orderId, getUser(ctx).id); // проверка владельца
    await c.users.setSession(getUser(ctx).id, { scene: SUPPORT_SCENE, step: 'message', data: { orderId } });
    await answer(ctx);
    await show(ctx, `✉️ Напишите вопрос по заказу <b>#${orderId}</b> одним сообщением.`, supportCancelKb());
  });

  bot.action('sp:cancel', async (ctx: Ctx) => {
    await c.users.clearSession(getUser(ctx).id);
    await answer(ctx, 'Отменено');
    await show(ctx, 'Отправка сообщения отменена.', backToMenu());
  });

  bot.on('text', async (ctx: Ctx, next) => {
    const user = getUser(ctx);
    const s = await c.users.getSession(user.id);
    if (!s || s.scene !== SUPPORT_SCENE) return next();
    const text: string = (ctx.message as any).text;
    if (text.startsWith('/')) return next();
    const orderId = s.data.orderId as number | undefined;
    await c.support.receive(user.id, orderId ? `[Заказ #${orderId}] ${text}` : text);
    await c.users.clearSession(user.id);
    await ctx.reply('✅ Сообщение отправлено. Мы ответим здесь, в боте.', { parse_mode: 'HTML', ...backToMenu() });
  });
}
