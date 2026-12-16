import crypto from 'node:crypto';
import type { Telegraf } from 'telegraf';
import { z } from 'zod';
import type { Container } from '../../container';
import type { StoredFile } from '../../services/FileService';
import { esc } from '../../services/NotificationService';
import { AppError } from '../../utils/errors';
import { formatBytes } from '../../utils/files';
import { logger } from '../../utils/logger';
import { formatMoney } from '../../utils/money';
import {
  afterOrderKb, categoriesKb, commentKb, confirmKb, countKb, extrasKb, fileStepKb, mainMenu, pagesDetectedKb, plural, servicesKb,
} from '../keyboards';
import { breakdownText } from '../texts';
import { getUser, type Ctx } from '../types';
import { answer, show } from '../ui';

export const SCENE = 'order';
type Extra = 'tables' | 'schemes' | 'graphs';
const EXTRA_LABEL: Record<Extra, string> = { tables: 'таблицы', schemes: 'геометрические рисунки / чертежи', graphs: 'графики и схемы' };

/** Черновик заказа, хранится в БД (UserSession.data) и переживает перезапуск бота. */
interface Draft {
  token: string;
  categoryId?: number;
  file?: StoredFile;
  pages?: number;
  serviceId?: number;
  flags: Record<Extra, boolean>;
  counts: Partial<Record<Extra, number>>;
  queue: Extra[]; // для каких параметров ещё нужно узнать число страниц
  comment?: string | null;
}

const pagesSchema = z.coerce.number().int().min(1);
const commentSchema = z.string().trim().min(1).max(500);

export function registerOrderWizard(bot: Telegraf, c: Container): void {
  // ── helpers ──────────────────────────────────────────────
  const load = async (ctx: Ctx, step?: string): Promise<{ draft: Draft; step: string } | null> => {
    const s = await c.users.getSession(getUser(ctx).id);
    if (!s || s.scene !== SCENE) {
      await answer(ctx, 'Оформление устарело. Начните заново: «Новый заказ».', true);
      return null;
    }
    if (step && s.step !== step) {
      await answer(ctx, 'Этот шаг уже пройден');
      return null;
    }
    return { draft: s.data as Draft, step: s.step };
  };
  const save = (ctx: Ctx, draft: Draft, step: string) => c.users.setSession(getUser(ctx).id, { scene: SCENE, step, data: draft as any });

  const discardFile = async (draft?: Draft) => {
    if (draft?.file) await c.files.remove(draft.file.storedPath).catch(() => undefined);
  };

  const stepProgress = (n: number) => `<i>Шаг ${n} из 7</i>\n\n`;

  const askCategory = async (ctx: Ctx) => {
    const cats = await c.catalog.activeCategories();
    if (!cats.length) throw new AppError('Приём заказов временно приостановлен.', 'NO_CATEGORIES');
    await show(ctx, `${stepProgress(1)}<b>📝 Новый заказ</b>\nВыберите предмет:`, categoriesKb(cats));
  };

  const askFile = (ctx: Ctx, note = '') =>
    show(
      ctx,
      `${note}${stepProgress(2)}<b>Загрузите файл с материалами</b>\n\n` +
        `Форматы: PDF, DOCX, PNG, JPG\nМаксимальный размер: ${formatBytes(c.config.maxFileSizeBytes)}\n\n` +
        '📎 Отправьте файл <b>как документ</b> (так сохраняется качество).',
      fileStepKb(),
    );

  const askPages = async (ctx: Ctx, draft: Draft) => {
    const det = draft.file?.detectedPages ?? null;
    if (det && det <= c.config.maxPages) {
      await save(ctx, draft, 'pages');
      await show(ctx, `${stepProgress(3)}<b>Количество страниц</b>\n📄 В файле найдено: <b>${det} ${plural(det)}</b>.\nИспользовать это количество?`, pagesDetectedKb(det));
    } else {
      await askPagesInput(ctx, draft, det ? `В файле ${det} стр. — это больше лимита ${c.config.maxPages}.\n` : 'Автоматически определить число страниц не удалось.\n');
    }
  };

  const askPagesInput = async (ctx: Ctx, draft: Draft, prefix = '') => {
    await save(ctx, draft, 'pages_input');
    await show(ctx, `${stepProgress(3)}<b>Количество страниц</b>\n${prefix}Введите число от 1 до ${c.config.maxPages}:`, fileStepKb());
  };

  const askService = async (ctx: Ctx, draft: Draft) => {
    const services = await c.catalog.activeServices();
    if (!services.length) throw new AppError('Варианты оформления временно недоступны.', 'NO_SERVICES');
    await save(ctx, draft, 'style');
    const list = services.map((s) => `${s.emoji} <b>${esc(s.name)}</b> — ${esc(s.description)}`).join('\n');
    await show(ctx, `${stepProgress(4)}<b>Выберите оформление</b>\n\n${list}`, servicesKb(services));
  };

  const askExtras = async (ctx: Ctx, draft: Draft) => {
    await save(ctx, draft, 'extras');
    const s = await c.pricing.getTariffs();
    const price = (code: string) => formatMoney(s.find((t) => t.code === code)?.priceMinor ?? 0);
    await show(
      ctx,
      `${stepProgress(5)}<b>Дополнительные параметры</b>\nОтметьте, что есть в ваших материалах:\n\n` +
        `📊 Таблицы — +${price('TABLES')} за страницу\n📐 Рисунки и чертежи — +${price('SCHEMES')} за страницу\n📈 Графики и схемы — +${price('GRAPHS')} за страницу\n\n` +
        '<i>Если на странице несколько элементов, берётся одна доплата — самая большая.</i>',
      extrasKb(draft.flags),
    );
  };

  const askNextCount = async (ctx: Ctx, draft: Draft) => {
    const pages = draft.pages!;
    // если страница одна — число очевидно, не спрашиваем
    while (draft.queue.length && pages === 1) draft.counts[draft.queue.shift()!] = 1;
    if (!draft.queue.length) return askComment(ctx, draft);
    const what = draft.queue[0];
    await save(ctx, draft, 'count');
    await show(
      ctx,
      `${stepProgress(5)}<b>На скольких страницах: ${EXTRA_LABEL[what]}?</b>\nВведите число от 1 до ${pages} или нажмите кнопку.`,
      countKb(pages),
    );
  };

  const askComment = async (ctx: Ctx, draft: Draft) => {
    await save(ctx, draft, 'comment');
    await show(ctx, `${stepProgress(6)}<b>Дополнительные пожелания</b>\nНапишите комментарий к заказу (до 500 символов) или пропустите шаг.`, commentKb());
  };

  const showSummary = async (ctx: Ctx, draft: Draft) => {
    const price = await c.pricing.calculate({
      pages: draft.pages!,
      tablePages: draft.counts.tables ?? 0,
      schemePages: draft.counts.schemes ?? 0,
      graphPages: draft.counts.graphs ?? 0,
    });
    const [cat, svc] = await Promise.all([
      c.db.category.findUniqueOrThrow({ where: { id: draft.categoryId! } }),
      c.db.service.findUniqueOrThrow({ where: { id: draft.serviceId! } }),
    ]);
    await save(ctx, draft, 'confirm');
    const extras = (['tables', 'schemes', 'graphs'] as Extra[]).filter((k) => draft.counts[k]).map((k) => `${EXTRA_LABEL[k]} — ${draft.counts[k]} стр.`);
    const text =
      `${stepProgress(7)}<b>Проверьте заказ</b>\n\n` +
      `${cat.emoji} ${esc(cat.name)}\n${svc.emoji} ${esc(svc.name)}\n` +
      `📎 ${esc(draft.file!.originalName)} (${formatBytes(draft.file!.sizeBytes)})\n` +
      `📄 ${draft.pages} ${plural(draft.pages!)}\n` +
      (extras.length ? `➕ ${extras.join('; ')}\n` : '') +
      (draft.comment ? `📝 ${esc(draft.comment)}\n` : '') +
      `\n${breakdownText(price)}\n\nНажмите «Подтвердить», чтобы создать заказ.`;
    await show(ctx, text, confirmKb(draft.token));
  };

  const start = async (ctx: Ctx) => {
    const user = getUser(ctx);
    const old = await c.users.getSession(user.id);
    if (old?.scene === SCENE) await discardFile(old.data as Draft);
    const draft: Draft = { token: crypto.randomUUID(), flags: { tables: false, schemes: false, graphs: false }, counts: {}, queue: [] };
    await save(ctx, draft, 'category');
    await answer(ctx);
    await askCategory(ctx);
  };

  const cancel = async (ctx: Ctx) => {
    const s = await c.users.getSession(getUser(ctx).id);
    if (s?.scene === SCENE) await discardFile(s.data as Draft);
    await c.users.clearSession(getUser(ctx).id);
    await answer(ctx, 'Оформление отменено');
    await show(ctx, 'Оформление заказа отменено.', mainMenu());
  };

  // ── входы ────────────────────────────────────────────────
  bot.action('m:new', start);
  bot.command('new', start);
  bot.action('w:restart', start);
  bot.action('w:cancel', cancel);

  bot.action(/^w:cat:(\d+)$/, async (ctx: Ctx) => {
    const st = await load(ctx, 'category');
    if (!st) return;
    const cat = await c.db.category.findUnique({ where: { id: Number(ctx.match![1]) } });
    if (!cat?.isActive) return void (await answer(ctx, 'Категория недоступна', true));
    st.draft.categoryId = cat.id;
    await save(ctx, st.draft, 'file');
    await answer(ctx);
    await askFile(ctx);
  });

  // файл: документ или сжатое фото
  const onFile = async (ctx: Ctx) => {
    const user = getUser(ctx);
    const s = await c.users.getSession(user.id);
    if (!s || s.scene !== SCENE || s.step !== 'file') {
      await ctx.reply('Чтобы оформить заказ, нажмите «📝 Новый заказ» в меню и следуйте шагам.', {
        reply_markup: mainMenu().reply_markup,
      });
      return;
    }
    const draft = s.data as Draft;
    const msg: any = ctx.message;
    let fileId: string;
    let name: string;
    let mime: string | undefined;
    let size: number | undefined;
    if (msg.document) {
      ({ file_id: fileId, file_name: name = 'file', mime_type: mime, file_size: size } = msg.document);
      c.files.precheck(name, mime, size);
    } else {
      const photo = msg.photo[msg.photo.length - 1];
      fileId = photo.file_id;
      name = 'photo.jpg';
      mime = 'image/jpeg';
      size = photo.file_size;
      c.files.precheck(name, mime, size);
    }

    await ctx.sendChatAction('upload_document').catch(() => undefined);
    const link = await ctx.telegram.getFileLink(fileId);
    const res = await fetch(link.href, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new AppError('Не удалось получить файл от Telegram. Попробуйте отправить его ещё раз.', 'DOWNLOAD_FAILED');
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > c.config.maxFileSizeBytes) c.files.precheck(name, mime, declared);
    const buf = Buffer.from(await res.arrayBuffer());

    const stored = await c.files.store(user.id, name, buf); // проверка по содержимому
    await discardFile(draft);
    draft.file = stored;
    const sizeText = formatBytes(stored.sizeBytes);
    await ctx.reply(`✅ Файл принят: <b>${esc(stored.originalName)}</b> (${sizeText})`, { parse_mode: 'HTML' });
    await askPages(ctx, draft);
  };
  bot.on('document', onFile);
  bot.on('photo', onFile);

  bot.action('w:pg:use', async (ctx: Ctx) => {
    const st = await load(ctx, 'pages');
    if (!st) return;
    st.draft.pages = st.draft.file!.detectedPages!;
    await answer(ctx);
    await askService(ctx, st.draft);
  });
  bot.action('w:pg:other', async (ctx: Ctx) => {
    const st = await load(ctx, 'pages');
    if (!st) return;
    await answer(ctx);
    await askPagesInput(ctx, st.draft);
  });

  bot.action(/^w:svc:(\d+)$/, async (ctx: Ctx) => {
    const st = await load(ctx, 'style');
    if (!st) return;
    const svc = await c.db.service.findUnique({ where: { id: Number(ctx.match![1]) } });
    if (!svc?.isActive) return void (await answer(ctx, 'Услуга недоступна', true));
    st.draft.serviceId = svc.id;
    st.draft.flags = { tables: svc.presetTables, schemes: svc.presetSchemes, graphs: false };
    await answer(ctx);
    await askExtras(ctx, st.draft);
  });

  const toggle = (key: 'tables' | 'schemes' | 'graphs', code: string) =>
    bot.action(`w:ex:${code}`, async (ctx: Ctx) => {
      const st = await load(ctx, 'extras');
      if (!st) return;
      st.draft.flags[key] = !st.draft.flags[key];
      await answer(ctx);
      await askExtras(ctx, st.draft);
    });
  toggle('tables', 't');
  toggle('schemes', 's');
  toggle('graphs', 'g');

  bot.action('w:ex:next', async (ctx: Ctx) => {
    const st = await load(ctx, 'extras');
    if (!st) return;
    st.draft.counts = {};
    st.draft.queue = (['tables', 'schemes', 'graphs'] as Extra[]).filter((k) => st.draft.flags[k]);
    await answer(ctx);
    await askNextCount(ctx, st.draft);
  });

  bot.action('w:cnt:all', async (ctx: Ctx) => {
    const st = await load(ctx, 'count');
    if (!st) return;
    st.draft.counts[st.draft.queue.shift()!] = st.draft.pages!;
    await answer(ctx);
    await askNextCount(ctx, st.draft);
  });

  bot.action('w:skip', async (ctx: Ctx) => {
    const st = await load(ctx, 'comment');
    if (!st) return;
    st.draft.comment = null;
    await answer(ctx);
    await showSummary(ctx, st.draft);
  });

  // ── текстовый ввод по шагам ──────────────────────────────
  bot.on('text', async (ctx: Ctx, next) => {
    const user = getUser(ctx);
    const s = await c.users.getSession(user.id);
    if (!s || s.scene !== SCENE) return next();
    const draft = s.data as Draft;
    const text: string = (ctx.message as any).text;
    if (text.startsWith('/')) return next();

    switch (s.step) {
      case 'pages_input': {
        const r = pagesSchema.safeParse(text.trim());
        if (!r.success || r.data > c.config.maxPages) {
          return void (await ctx.reply(`⚠️ Введите целое число от 1 до ${c.config.maxPages}.`));
        }
        draft.pages = r.data;
        return askService(ctx, draft);
      }
      case 'count': {
        const r = pagesSchema.safeParse(text.trim());
        if (!r.success || r.data > draft.pages!) return void (await ctx.reply(`⚠️ Введите число от 1 до ${draft.pages}.`));
        draft.counts[draft.queue.shift()!] = r.data;
        return askNextCount(ctx, draft);
      }
      case 'comment': {
        const r = commentSchema.safeParse(text);
        if (!r.success) return void (await ctx.reply('⚠️ Комментарий должен содержать от 1 до 500 символов. Или нажмите «Пропустить».'));
        draft.comment = r.data;
        return showSummary(ctx, draft);
      }
      default:
        return void (await ctx.reply('Пожалуйста, используйте кнопки под сообщением или загрузите файл, если это требуется на текущем шаге.'));
    }
  });

  // ── подтверждение ────────────────────────────────────────
  bot.action(/^w:ok:([0-9a-f-]{36})$/, async (ctx: Ctx) => {
    const user = getUser(ctx);
    const token = ctx.match![1];
    // повторное нажатие после создания заказа
    const existing = await c.db.order.findUnique({ where: { idempotencyKey: token } });
    if (existing) {
      await answer(ctx, `Заказ #${existing.id} уже оформлен`);
      return;
    }
    const s = await c.users.getSession(user.id);
    if (!s || s.scene !== SCENE || s.step !== 'confirm' || (s.data as Draft).token !== token) {
      await answer(ctx, 'Это подтверждение устарело. Начните оформление заново.', true);
      return;
    }
    const d = s.data as Draft;
    await answer(ctx);
    const { order, created } = await c.orders.create({
      userId: user.id,
      categoryId: d.categoryId!,
      serviceId: d.serviceId!,
      pages: d.pages!,
      tablePages: d.counts.tables ?? 0,
      schemePages: d.counts.schemes ?? 0,
      graphPages: d.counts.graphs ?? 0,
      comment: d.comment,
      file: d.file!,
      idempotencyKey: token,
    });
    await c.users.clearSession(user.id);
    if (!created) logger.info({ orderId: order.id }, 'повторное подтверждение — дубль не создан');
    await show(
      ctx,
      `✅ <b>Заказ #${order.id} создан!</b>\nСтоимость: <b>${formatMoney(order.priceMinor)}</b>\n\nМы проверим файл и сообщим о каждом этапе. Следить за статусом можно в «📦 Мои заказы».`,
      afterOrderKb(order.id),
    );
  });
}
