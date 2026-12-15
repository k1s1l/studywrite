import type { Context, MiddlewareFn } from 'telegraf';
import type { Container } from '../../container';
import { AppError } from '../../utils/errors';
import { logger } from '../../utils/logger';

/** Работаем только в личных чатах. */
export const privateOnly: MiddlewareFn<Context> = async (ctx, next) => {
  if (ctx.chat && ctx.chat.type !== 'private') return;
  return next();
};

/** Ограничение частоты: скользящее окно на пользователя. Лишние обновления отбрасываются. */
export function rateLimit(max: number, windowMs: number): MiddlewareFn<Context> {
  const hits = new Map<number, number[]>();
  const warned = new Map<number, number>();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [id, ts] of hits) if (!ts.some((t) => now - t < windowMs)) hits.delete(id);
    for (const [id, t] of warned) if (now - t > windowMs) warned.delete(id);
  }, 60_000);
  timer.unref();

  return async (ctx, next) => {
    const id = ctx.from?.id;
    if (!id) return next();
    const now = Date.now();
    const ts = (hits.get(id) ?? []).filter((t) => now - t < windowMs);
    ts.push(now);
    hits.set(id, ts);
    if (ts.length > max) {
      if (!warned.has(id)) {
        warned.set(id, now);
        logger.warn({ userId: id }, 'rate limit exceeded');
        if (ctx.callbackQuery) await ctx.answerCbQuery('Слишком много запросов, подождите немного').catch(() => undefined);
        else await ctx.reply('⏳ Слишком много запросов. Подождите несколько секунд.').catch(() => undefined);
      }
      return;
    }
    return next();
  };
}

/** Регистрирует пользователя, кладёт его в ctx.state, блокирует заблокированных. */
export function userContext(c: Container): MiddlewareFn<Context> {
  return async (ctx, next) => {
    if (!ctx.from || ctx.from.is_bot) return;
    const user = await c.users.upsertFromTelegram(ctx.from);
    if (user.isBlocked) {
      const text = 'Ваш доступ к сервису ограничен. Обратитесь в поддержку.';
      if (ctx.callbackQuery) await ctx.answerCbQuery(text, { show_alert: true }).catch(() => undefined);
      else await ctx.reply(text).catch(() => undefined);
      return;
    }
    ctx.state.user = user;
    ctx.state.isAdmin = c.config.adminTelegramIds.includes(ctx.from.id);
    return next();
  };
}

/** Единая обработка ошибок: бизнес-ошибки показываем пользователю, остальное логируем. */
export async function handleError(err: unknown, ctx: Context): Promise<void> {
  if (err instanceof AppError) {
    await (ctx.callbackQuery ? ctx.answerCbQuery(err.message, { show_alert: true }) : ctx.reply(`⚠️ ${err.message}`)).catch(() => undefined);
    return;
  }
  logger.error({ err, updateType: ctx.updateType, userId: ctx.from?.id }, 'необработанная ошибка бота');
  const text = '⚠️ Что-то пошло не так. Попробуйте ещё раз или вернитесь в /start.';
  await (ctx.callbackQuery ? ctx.answerCbQuery(text, { show_alert: true }) : ctx.reply(text)).catch(() => undefined);
}
