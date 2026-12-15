import type { Category, Service, Tariff } from '@prisma/client';
import { Markup } from 'telegraf';

export const mainMenu = () =>
  Markup.inlineKeyboard([
    [Markup.button.callback('📝 Новый заказ', 'm:new'), Markup.button.callback('📚 Каталог услуг', 'm:cat')],
    [Markup.button.callback('📦 Мои заказы', 'm:orders'), Markup.button.callback('💰 Прайс-лист', 'm:price')],
    [Markup.button.callback('ℹ️ О проекте', 'm:about'), Markup.button.callback('💬 Поддержка', 'm:support')],
  ]);

export const backToMenu = () => Markup.inlineKeyboard([[Markup.button.callback('🏠 Главное меню', 'm:home')]]);

export const cancelRow = () => [Markup.button.callback('❌ Отменить оформление', 'w:cancel')];

export const categoriesKb = (cats: Category[]) =>
  Markup.inlineKeyboard([
    ...chunk(
      cats.map((c) => Markup.button.callback(`${c.emoji} ${c.name}`, `w:cat:${c.id}`),),
      2,
    ),
    cancelRow(),
  ]);

export const fileStepKb = () => Markup.inlineKeyboard([cancelRow()]);

export const pagesDetectedKb = (n: number) =>
  Markup.inlineKeyboard([
    [Markup.button.callback(`✅ Да, ${n} ${plural(n)}`, 'w:pg:use'), Markup.button.callback('✏️ Указать другое', 'w:pg:other')],
    cancelRow(),
  ]);

export const servicesKb = (services: Service[]) =>
  Markup.inlineKeyboard([...services.map((s) => [Markup.button.callback(`${s.emoji} ${s.name}`, `w:svc:${s.id}`)]), cancelRow()]);

export const extrasKb = (f: { tables: boolean; schemes: boolean; graphs: boolean }) =>
  Markup.inlineKeyboard([
    [Markup.button.callback(`${f.tables ? '✅' : '⬜'} Таблицы`, 'w:ex:t')],
    [Markup.button.callback(`${f.schemes ? '✅' : '⬜'} Геометрические чертежи и схемы`, 'w:ex:s')],
    [Markup.button.callback(`${f.graphs ? '✅' : '⬜'} Графики`, 'w:ex:g')],
    [Markup.button.callback('Далее ▶️', 'w:ex:next')],
    cancelRow(),
  ]);

export const countKb = (pages: number) =>
  Markup.inlineKeyboard([[Markup.button.callback(`На всех ${pages} ${plural(pages)}`, 'w:cnt:all')], cancelRow()]);

export const commentKb = () => Markup.inlineKeyboard([[Markup.button.callback('Пропустить ▶️', 'w:skip')], cancelRow()]);

export const confirmKb = (token: string) =>
  Markup.inlineKeyboard([
    [Markup.button.callback('✅ Подтвердить заказ', `w:ok:${token}`)],
    [Markup.button.callback('🔄 Начать заново', 'w:restart'), Markup.button.callback('❌ Отмена', 'w:cancel')],
  ]);

export const afterOrderKb = (orderId: number) =>
  Markup.inlineKeyboard([
    [Markup.button.callback('📦 Мои заказы', 'm:orders'), Markup.button.callback(`🔎 Заказ #${orderId}`, `o:v:${orderId}:a:1`)],
    [Markup.button.callback('🏠 Главное меню', 'm:home')],
  ]);

export const catalogKb = () =>
  Markup.inlineKeyboard([[Markup.button.callback('📝 Оформить заказ', 'm:new')], [Markup.button.callback('🏠 Главное меню', 'm:home')]]);

export const supportKb = () =>
  Markup.inlineKeyboard([[Markup.button.callback('✉️ Написать сообщение', 'sp:write')], [Markup.button.callback('🏠 Главное меню', 'm:home')]]);

export const supportCancelKb = () => Markup.inlineKeyboard([[Markup.button.callback('❌ Отмена', 'sp:cancel')]]);

export const tabsRow = (tab: 'a' | 'h') => [
  Markup.button.callback(`${tab === 'a' ? '• ' : ''}Активные`, 'o:l:a:1'),
  Markup.button.callback(`${tab === 'h' ? '• ' : ''}История`, 'o:l:h:1'),
];

export function pricesText(tariffs: Tariff[], fmt: (n: number) => string): string {
  return tariffs.map((t) => `• ${t.name} — <b>${fmt(t.priceMinor)}</b>\n   <i>${t.description}</i>`).join('\n');
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export function plural(n: number): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'страница';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'страницы';
  return 'страниц';
}
