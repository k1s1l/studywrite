import type { ActorType, Order, OrderStatus } from '@prisma/client';
import { Markup } from 'telegraf';
import type { Db } from '../database/prisma';
import { STATUS_LABELS } from '../types';
import { formatMoney } from '../utils/money';
import { logger } from '../utils/logger';
import type { FileService } from './FileService';

/** Подмножество Telegram API, которое нужно уведомлениям (легко подменить в тестах). */
export interface Sender {
  sendMessage(chatId: number | string, text: string, extra?: any): Promise<unknown>;
  sendPhoto(chatId: number | string, photo: any, extra?: any): Promise<unknown>;
  sendMediaGroup(chatId: number | string, media: any[]): Promise<unknown>;
}

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export class NotificationService {
  private sender: Sender | null;

  constructor(
    private readonly db: Db,
    private readonly files: FileService,
    sender: Sender | null,
    private readonly adminIds: number[],
    private readonly adminPanelUrl: string,
  ) {
    this.sender = sender;
  }

  private chain: Promise<unknown> = Promise.resolve();

  /** Уведомления выполняются строго по очереди, чтобы «принят» всегда приходил раньше «проверяется». */
  schedule(fn: () => Promise<void>): Promise<unknown> {
    this.chain = this.chain.then(fn).catch((e) => logger.error({ err: e }, 'ошибка уведомления'));
    return this.chain;
  }

  /** Дождаться отправки всех поставленных уведомлений (нужно в тестах и при остановке). */
  idle(): Promise<unknown> {
    return this.chain;
  }

  get enabled(): boolean {
    return this.sender !== null;
  }

  /** Безопасная отправка: недоступный чат (бот заблокирован) не должен ломать бизнес-процесс. */
  private async safe<T>(chatId: number | string, fn: (s: Sender) => Promise<T>): Promise<T | null> {
    if (!this.sender) return null;
    try {
      return await fn(this.sender);
    } catch (e: any) {
      logger.warn({ chatId, err: e?.response?.description ?? e?.message }, 'не удалось отправить сообщение в Telegram');
      return null;
    }
  }

  async sendToUser(userId: number, text: string, extra: object = {}): Promise<boolean> {
    const user = await this.db.user.findUnique({ where: { id: userId } });
    if (!user) return false;
    const r = await this.safe(user.telegramId.toString(), (s) => s.sendMessage(user.telegramId.toString(), text, { parse_mode: 'HTML', ...extra }));
    return r !== null;
  }

  async notifyAdmins(text: string, extra: object = {}): Promise<void> {
    await Promise.all(this.adminIds.map((id) => this.safe(id, (s) => s.sendMessage(id, text, { parse_mode: 'HTML', ...extra }))));
  }

  // ── События заказа ───────────────────────────────────────
  async onOrderCreated(orderId: number): Promise<void> {
    const order = await this.db.order.findUnique({ where: { id: orderId }, include: { user: true, category: true, service: true, files: true } });
    if (!order) return;
    await this.sendToUser(
      order.userId,
      `✅ <b>Заказ #${order.id} принят</b>\n\n${order.category.emoji} ${esc(order.category.name)} · ${order.pages} стр.\n💰 ${formatMoney(order.priceMinor)}\n\nМы скоро проверим ваш файл и сообщим о результате.`,
    );
    const who = order.user.username ? `@${esc(order.user.username)}` : esc(order.user.firstName ?? `id ${order.user.telegramId}`);
    await this.notifyAdmins(
      `🆕 <b>Новый заказ #${order.id}</b>\n${who} · ${order.category.emoji} ${esc(order.category.name)}\n${order.pages} стр. · ${formatMoney(order.priceMinor)}\n📎 ${esc(order.files[0]?.originalName ?? '')}\n\n<a href="${esc(this.adminPanelUrl)}">Открыть панель</a>`,
      { link_preview_options: { is_disabled: true }, ...adminOrderKeyboard(order.id) },
    );
  }

  async onStatusChanged(p: { orderId: number; from: OrderStatus | null; to: OrderStatus; actor: ActorType; note?: string }): Promise<void> {
    const order = await this.db.order.findUnique({ where: { id: p.orderId } });
    if (!order) return;
    const n = `#${order.id}`;
    switch (p.to) {
      case 'AWAITING_FILE_REVIEW':
        return void (await this.sendToUser(order.userId, `🔍 <b>Заказ ${n}: файл проверяется</b>\nМы проверяем формат, количество страниц и содержимое.`));
      case 'CONFIRMED':
        return void (await this.sendToUser(order.userId, `✅ <b>Заказ ${n} подтверждён</b>\nФайл проверен, заказ принят в работу.`));
      case 'QUEUED':
        return void (await this.sendToUser(order.userId, `📋 <b>Заказ ${n} отправлен в очередь</b>\nМы сообщим, когда начнём выполнение.`));
      case 'PROCESSING':
        return void (await this.sendToUser(order.userId, `✍️ <b>Заказ ${n} выполняется</b>\nМатериалы переносятся на бумагу.`));
      case 'COMPLETED':
        return void (await this.sendCompletion(order));
      case 'CANCELLED': {
        const byClient = p.actor === 'USER';
        const reason = !byClient && p.note ? `\nПричина: ${esc(p.note)}` : '';
        return void (await this.sendToUser(order.userId, `🚫 <b>Заказ ${n} отменён</b>${byClient ? '' : ' администратором'}${reason}\nЕсли это ошибка — напишите в поддержку.`));
      }
      case 'AWAITING_CONFIRMATION':
      case 'AWAITING_RESULT_REVIEW':
        return; // внутренние статусы, клиента не беспокоим
    }
  }

  private async sendCompletion(order: Order): Promise<void> {
    const user = await this.db.user.findUnique({ where: { id: order.userId } });
    if (!user) return;
    const chat = user.telegramId.toString();
    const caption = `🎉 <b>Заказ #${order.id} выполнен!</b>\nСпасибо, что выбрали StudyWrite. Фото результата ниже.`;
    const photos = await this.db.resultPhoto.findMany({ where: { orderId: order.id }, orderBy: { id: 'asc' } });
    if (photos.length === 0) {
      await this.sendToUser(order.userId, `🎉 <b>Заказ #${order.id} выполнен!</b>\nСпасибо, что выбрали StudyWrite.`);
      return;
    }
    let sentAll = true;
    for (let i = 0; i < photos.length; i += 10) {
      const chunk = photos.slice(i, i + 10);
      const first = i === 0;
      const r = await this.safe(chat, (s) =>
        chunk.length === 1
          ? s.sendPhoto(chat, { source: this.files.resolve(chunk[0].storedPath) }, first ? { caption, parse_mode: 'HTML' } : {})
          : s.sendMediaGroup(
              chat,
              chunk.map((ph, idx) => ({
                type: 'photo',
                media: { source: this.files.resolve(ph.storedPath) },
                ...(first && idx === 0 ? { caption, parse_mode: 'HTML' } : {}),
              })),
            ),
      );
      if (r === null) sentAll = false;
    }
    if (sentAll) await this.db.resultPhoto.updateMany({ where: { orderId: order.id }, data: { sentAt: new Date() } });
    else await this.sendToUser(order.userId, caption);
  }
}

export function adminOrderKeyboard(orderId: number) {
  return Markup.inlineKeyboard([
    [Markup.button.callback('✅ Подтвердить', `adm:ok:${orderId}`), Markup.button.callback('🚫 Отклонить', `adm:no:${orderId}`)],
    [Markup.button.callback('📎 Получить файл', `adm:file:${orderId}`)],
  ]);
}
