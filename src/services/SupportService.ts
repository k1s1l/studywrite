import type { Db } from '../database/prisma';
import { AppError } from '../utils/errors';
import type { NotificationService } from './NotificationService';
import { esc } from './NotificationService';

export class SupportService {
  constructor(
    private readonly db: Db,
    private readonly notifier: NotificationService,
  ) {}

  /** Обращение клиента: сохраняем и пересылаем администраторам. */
  async receive(userId: number, text: string): Promise<void> {
    const clean = text.trim();
    if (clean.length < 2 || clean.length > 2000) throw new AppError('Сообщение должно содержать от 2 до 2000 символов.', 'BAD_TEXT');
    const user = await this.db.user.findUniqueOrThrow({ where: { id: userId } });
    await this.db.supportMessage.create({ data: { userId, direction: 'IN', text: clean } });
    const who = user.username ? `@${esc(user.username)}` : esc(user.firstName ?? String(user.telegramId));
    await this.notifier.notifyAdmins(`💬 <b>Обращение в поддержку</b>\n${who} (id ${user.telegramId})\n\n${esc(clean)}\n\n<i>Ответить можно в админ-панели → «Поддержка».</i>`);
  }

  /** Ответ администратора клиенту (через бота). */
  async reply(userId: number, text: string): Promise<void> {
    const clean = text.trim();
    if (clean.length < 1 || clean.length > 3000) throw new AppError('Ответ должен содержать от 1 до 3000 символов.', 'BAD_TEXT');
    const delivered = await this.notifier.sendToUser(userId, `💬 <b>Ответ поддержки StudyWrite</b>\n\n${esc(clean)}`);
    await this.db.supportMessage.create({ data: { userId, direction: 'OUT', text: clean } });
    if (!delivered) throw new AppError('Сообщение сохранено, но Telegram не принял его (бот заблокирован клиентом или отключён).', 'NOT_DELIVERED', 502);
  }

  async threads() {
    const users = await this.db.user.findMany({
      where: { supportMessages: { some: {} } },
      include: { supportMessages: { orderBy: { id: 'desc' }, take: 1 } },
    });
    return users
      .map((u) => ({ userId: u.id, name: u.username ? `@${u.username}` : (u.firstName ?? String(u.telegramId)), last: u.supportMessages[0] }))
      .sort((a, b) => b.last.id - a.last.id);
  }

  messages(userId: number) {
    return this.db.supportMessage.findMany({ where: { userId }, orderBy: { id: 'asc' }, take: 200 });
  }
}
