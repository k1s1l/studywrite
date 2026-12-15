import type { Context } from 'telegraf';
import type { InlineKeyboardMarkup } from 'telegraf/types';

type Keyboard = { reply_markup: InlineKeyboardMarkup };

/** Показывает экран: редактирует сообщение по нажатию кнопки, иначе отправляет новое. */
export async function show(ctx: Context, text: string, kb?: Keyboard): Promise<void> {
  const extra = { parse_mode: 'HTML' as const, link_preview_options: { is_disabled: true }, ...(kb ?? {}) };
  if (ctx.callbackQuery) {
    try {
      await ctx.editMessageText(text, extra);
      return;
    } catch (e: any) {
      const d: string = e?.response?.description ?? '';
      if (d.includes('message is not modified')) return;
      // сообщение нельзя отредактировать (например, документ) — отправим новое
    }
  }
  await ctx.reply(text, extra);
}

export async function answer(ctx: Context, text?: string, alert = false): Promise<void> {
  if (ctx.callbackQuery) await ctx.answerCbQuery(text, { show_alert: alert }).catch(() => undefined);
}

export function isAdminId(ids: number[], id: number | undefined): boolean {
  return id !== undefined && ids.includes(id);
}
