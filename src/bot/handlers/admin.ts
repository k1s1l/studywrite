import type { Telegraf } from 'telegraf';
import type { Container } from '../../container';
import { AppError } from '../../utils/errors';
import { formatMoney } from '../../utils/money';
import { isAdminId } from '../ui';
import type { Ctx } from '../types';

/** Администраторы определяются по Telegram ID из ADMIN_TELEGRAM_IDS. Любое действие перепроверяет ID. */
export function registerAdminHandlers(bot: Telegraf, c: Container): void {
  const guard = (ctx: Ctx) => {
    if (!isAdminId(c.config.adminTelegramIds, ctx.from?.id)) throw new AppError('Недостаточно прав', 'FORBIDDEN', 403);
  };
  const label = (ctx: Ctx) => `tg:${ctx.from!.id}`;

  bot.command('admin', async (ctx: Ctx) => {
    if (!isAdminId(c.config.adminTelegramIds, ctx.from?.id)) return; // для остальных команды «не существует»
    const s = await c.stats.summary();
    await ctx.reply(
      `<b>🛠 Админ</b>\nЗаказов: сегодня ${s.orders.today} · неделя ${s.orders.week} · месяц ${s.orders.month}\nВыручка (выполненные): ${formatMoney(s.revenueMinor)}\nВ работе: ${s.pipelineOrders} на ${formatMoney(s.pipelineMinor)}\n\n<a href="${c.config.adminPanelUrl}">Открыть панель</a>`,
      { parse_mode: 'HTML', link_preview_options: { is_disabled: true } },
    );
  });

  bot.action(/^adm:ok:(\d+)$/, async (ctx: Ctx) => {
    guard(ctx);
    const id = Number(ctx.match![1]);
    await c.orders.transition(id, 'CONFIRMED', { type: 'ADMIN', label: label(ctx) }, 'Подтверждён в Telegram');
    await ctx.answerCbQuery(`Заказ #${id} подтверждён`);
    await ctx.editMessageReplyMarkup(undefined).catch(() => undefined);
  });

  bot.action(/^adm:no:(\d+)$/, async (ctx: Ctx) => {
    guard(ctx);
    const id = Number(ctx.match![1]);
    await c.orders.transition(id, 'CANCELLED', { type: 'ADMIN', label: label(ctx) }, 'Отклонён администратором');
    await ctx.answerCbQuery(`Заказ #${id} отклонён`);
    await ctx.editMessageReplyMarkup(undefined).catch(() => undefined);
  });

  bot.action(/^adm:file:(\d+)$/, async (ctx: Ctx) => {
    guard(ctx);
    const order = await c.orders.get(Number(ctx.match![1]));
    const f = order.files[0];
    if (!f) throw new AppError('У заказа нет файла', 'NO_FILE');
    await ctx.answerCbQuery();
    await ctx.replyWithDocument({ source: c.files.resolve(f.storedPath), filename: f.originalName });
  });
}
