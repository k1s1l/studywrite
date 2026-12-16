import type { Category, Order, OrderStatus, Service } from '@prisma/client';
import { esc } from '../services/NotificationService';
import { STATUS_EMOJI, STATUS_LABELS, type PriceBreakdown } from '../types';
import { formatMoney } from '../utils/money';
import { plural } from './keyboards';
import type { Tariff, VolumeTier } from '@prisma/client';

/** Прайс-лист: пакеты объёма и доплаты. */
export function priceListText(tiers: VolumeTier[], surcharges: Tariff[]): string {
  const pk = tiers.map((t) => {
    const per = t.minPages > 1 ? ` <i>(${formatMoney(Math.round(t.priceMinor / t.minPages))}/стр.)</i>` : '';
    return `• ${t.minPages} ${plural(t.minPages)} — <b>${formatMoney(t.priceMinor)}</b>${per}`;
  });
  const sc = surcharges.map((t) => `• ${esc(t.name)} — <b>+${formatMoney(t.priceMinor)}</b> за страницу`);
  return (
    '<b>✍️ Переписывание</b>\n' + pk.join('\n') +
    '\n<i>Промежуточный объём считается по ближайшему меньшему пакету; меньший объём никогда не стоит дороже большего.</i>' +
    '\n\n<b>➕ Доплаты</b>\n' + sc.join('\n') +
    '\n<i>Если на странице несколько элементов, берётся одна доплата — самая большая.</i>'
  );
}

/** Минимальная цена страницы (для каталога). */
export function minPerPage(tiers: VolumeTier[]): number {
  return Math.min(...tiers.map((t) => Math.round(t.priceMinor / t.minPages)));
}

export const WELCOME =
  '<b>Добро пожаловать в StudyWrite!</b>\n' +
  'Сервис подготовки и оформления учебных материалов.\n' +
  'Загружайте свои материалы, выбирайте параметры заказа и получайте готовый результат.';

export const ABOUT =
  '<b>ℹ️ О проекте StudyWrite</b>\n\n' +
  'StudyWrite — сервис автоматизированной подготовки и оформления учебных материалов.\n\n' +
  '1️⃣ Вы загружаете готовый файл (PDF, DOCX, PNG, JPG)\n' +
  '2️⃣ Выбираете предмет, оформление и параметры\n' +
  '3️⃣ Видите точную стоимость и подтверждаете заказ\n' +
  '4️⃣ Мы проверяем файл и выполняем заказ — вы получаете уведомления о каждом этапе и фото результата.\n\n' +
  'Формулы, чертежи и графики мы не «додумываем» и не исправляем: если файл невозможно обработать корректно, он проверяется вручную.';

export function breakdownText(b: PriceBreakdown): string {
  const lines = b.lines.map((l) =>
    l.kind === 'base'
      ? `• ${esc(l.label)}: ${formatMoney(l.totalMinor)}`
      : `• ${esc(l.label)}${l.kind === 'surcharge' ? ' (доплата)' : ''}: ${l.pages} × ${formatMoney(l.unitMinor)} = ${formatMoney(l.totalMinor)}`,
  );
  return `${lines.join('\n')}\n<b>Итого: ${formatMoney(b.totalMinor)}</b> (${b.totalPages} ${plural(b.totalPages)})`;
}

export function statusLine(s: OrderStatus): string {
  return `${STATUS_EMOJI[s]} ${STATUS_LABELS[s]}`;
}

export function orderCard(
  o: Order & { category: Category; service: Service; files?: { originalName: string }[]; history?: { toStatus: OrderStatus; createdAt: Date }[] },
): string {
  const extras: string[] = [];
  if (o.tablePages) extras.push(`таблицы — ${o.tablePages} стр.`);
  if (o.schemePages) extras.push(`чертежи/схемы — ${o.schemePages} стр.`);
  if (o.graphPages) extras.push(`графики — ${o.graphPages} стр.`);
  const parts = [
    `<b>Заказ #${o.id}</b>  ${statusLine(o.status)}`,
    '',
    `${o.category.emoji} ${esc(o.category.name)}`,
    `${o.service.emoji} ${esc(o.service.name)}`,
    `📄 ${o.pages} ${plural(o.pages)}${extras.length ? ` (${extras.join(', ')})` : ''}`,
  ];
  if (o.files?.[0]) parts.push(`📎 ${esc(o.files[0].originalName)}`);
  if (o.comment) parts.push(`📝 ${esc(o.comment)}`);
  parts.push('', breakdownText(o.priceBreakdown as unknown as PriceBreakdown));
  if (o.priceOverridden) parts.push(`<i>Итоговая стоимость скорректирована администратором: ${formatMoney(o.priceMinor)}</i>`);
  if (o.cancelReason && o.status === 'CANCELLED') parts.push(`\nПричина отмены: ${esc(o.cancelReason)}`);
  if (o.history?.length) {
    const fmt = (d: Date) => d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const items = o.history.filter((h) => h.toStatus).slice(-6);
    parts.push('', '<b>История:</b>', ...items.map((h) => `${fmt(h.createdAt)} — ${STATUS_LABELS[h.toStatus]}`));
  }
  return parts.join('\n');
}
