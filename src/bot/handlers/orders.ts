import { Markup, type Telegraf } from 'telegraf';
import type { Container } from '../../container';
import { USER_CANCELLABLE } from '../../types';
import { formatMoney } from '../../utils/money';
import { plural, tabsRow } from '../keyboards';
import { orderCard, statusLine } from '../texts';
import { getUser, type Ctx } from '../types';
import { answer, show } from '../ui';

const PAGE_SIZE = 5;

export function registerOrderHandlers(bot: Telegraf, c: Container): void {
  const showList = async (ctx: Ctx, tab: 'a' | 'h', page: number) => {
    const user = getUser(ctx);
    const res = await c.orders.listForUser(user.id, { page, pageSize: PAGE_SIZE, active: tab === 'a' });
    const title = tab === 'a' ? 'Активные заказы' : 'История заказов';
    let text = `<b>📦 ${title}</b>`;
    if (res.total === 0) {
      text += tab === 'a' ? '\n\nАктивных заказов нет. Нажмите «Новый заказ», чтобы оформить первый.' : '\n\nИстория пока пуста.';
    } else {
      text += ` (${res.total})\nСтраница ${res.page} из ${res.pages}\n\nВыберите заказ:`;
    }
    const rows = res.items.map((o) => [
      Markup.button.callback(`#${o.id} · ${statusLine(o.status)} · ${formatMoney(o.priceMinor)}`, `o:v:${o.id}:${tab}:${res.page}`),
    ]);
    const nav = [];
    if (res.page > 1) nav.push(Markup.button.callback('◀️', `o:l:${tab}:${res.page - 1}`));
    if (res.page < res.pages) nav.push(Markup.button.callback('▶️', `o:l:${tab}:${res.page + 1}`));
    const kb = Markup.inlineKeyboard([
      tabsRow(tab),
      ...rows,
      ...(nav.length ? [nav] : []),
      [Markup.button.callback('📝 Новый заказ', 'm:new'), Markup.button.callback('🏠 Меню', 'm:home')],
    ]);
    await show(ctx, text, kb);
  };

  bot.action('m:orders', async (ctx: Ctx) => {
    await answer(ctx);
    await showList(ctx, 'a', 1);
  });
  bot.command('orders', async (ctx: Ctx) => showList(ctx, 'a', 1));

  bot.action(/^o:l:([ah]):(\d+)$/, async (ctx: Ctx) => {
    await answer(ctx);
    await showList(ctx, ctx.match![1] as 'a' | 'h', Number(ctx.match![2]));
  });

  const showOrder = async (ctx: Ctx, id: number, tab: string, page: string) => {
    const user = getUser(ctx);
    const order = await c.orders.getForUser(id, user.id);
    const history = await c.db.orderStatusHistory.findMany({ where: { orderId: id, NOT: { fromStatus: null, toStatus: 'AWAITING_CONFIRMATION' } }, orderBy: { id: 'asc' } });
    const text = orderCard({ ...order, history });
    const rows = [];
    if (USER_CANCELLABLE.includes(order.status)) rows.push([Markup.button.callback('🚫 Отменить заказ', `o:cx:${id}:${tab}:${page}`)]);
    rows.push([Markup.button.callback('💬 Вопрос по заказу', `sp:o:${id}`)]);
    rows.push([Markup.button.callback('⬅️ К списку', `o:l:${tab}:${page}`), Markup.button.callback('🏠 Меню', 'm:home')]);
    await show(ctx, text, Markup.inlineKeyboard(rows));
  };

  bot.action(/^o:v:(\d+):([ah]):(\d+)$/, async (ctx: Ctx) => {
    await answer(ctx);
    await showOrder(ctx, Number(ctx.match![1]), ctx.match![2], ctx.match![3]);
  });

  // отмена в два шага: подтверждение защищает от случайного нажатия
  bot.action(/^o:cx:(\d+):([ah]):(\d+)$/, async (ctx: Ctx) => {
    await answer(ctx);
    const [, id, tab, page] = ctx.match!;
    const order = await c.orders.getForUser(Number(id), getUser(ctx).id);
    if (!USER_CANCELLABLE.includes(order.status)) {
      return void (await answer(ctx, 'Заказ уже выполняется или завершён — отменить нельзя.', true));
    }
    await show(
      ctx,
      `<b>Отменить заказ #${order.id}?</b>\nСтоимость: ${formatMoney(order.priceMinor)}. Это действие нельзя отменить.`,
      Markup.inlineKeyboard([[Markup.button.callback('Да, отменить', `o:cy:${id}`), Markup.button.callback('Нет, оставить', `o:v:${id}:${tab}:${page}`)]]),
    );
  });

  bot.action(/^o:cy:(\d+)$/, async (ctx: Ctx) => {
    const id = Number(ctx.match![1]);
    const user = getUser(ctx);
    const order = await c.orders.getForUser(id, user.id);
    if (order.status === 'CANCELLED') return void (await answer(ctx, 'Заказ уже отменён'));
    await c.orders.cancelByUser(id, user.id);
    await answer(ctx, `Заказ #${id} отменён`);
    await showOrder(ctx, id, 'h', '1');
  });

  void plural;
}
