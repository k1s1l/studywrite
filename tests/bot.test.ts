import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeHarness, makePdf, JPG_MIN, PNG_1x1, resetDb, ADMIN_TG_ID, type Harness } from './helpers';

let h: Harness;
const U = 7001;
beforeAll(async () => {
  h = await makeHarness();
});
beforeEach(async () => {
  await resetDb();
  h.calls.length = 0;
});

const last = (id = U) => h.texts(id).at(-1) ?? '';
const buttons = (id = U): string[] => {
  const msgs = h.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method) && Number(c.payload.chat_id) === id);
  const rm = msgs.at(-1)?.payload.reply_markup;
  return (rm?.inline_keyboard ?? []).flat().map((b: any) => `${b.text}|${b.callback_data}`);
};
const cb = (part: string, id = U) => buttons(id).find((b) => b.includes(part))?.split('|')[1];
const tapButton = async (label: string, id = U) => {
  const data = buttons(id).find((b) => b.startsWith(label) || b.includes(label))?.split('|')[1];
  if (!data) throw new Error(`Кнопка «${label}» не найдена. Есть: ${buttons(id).join(' ; ')}`);
  await h.tap(id, data);
};

describe('главное меню', () => {
  it('/start показывает приветствие и 6 кнопок', async () => {
    await h.say(U, '/start');
    expect(last()).toContain('Добро пожаловать в StudyWrite!');
    expect(last()).toContain('Сервис подготовки и оформления учебных материалов.');
    const labels = buttons().map((b) => b.split('|')[0]);
    expect(labels).toEqual(['📝 Новый заказ', '📚 Каталог услуг', '📦 Мои заказы', '💰 Прайс-лист', 'ℹ️ О проекте', '💬 Поддержка']);
    expect(await h.c.db.user.count()).toBe(1);
  });

  it('каждая кнопка меню работает', async () => {
    await h.say(U, '/start');
    for (const [data, expected] of [
      ['m:cat', 'Каталог услуг'],
      ['m:price', 'Переписывание'],
      ['m:orders', 'Активные заказы'],
      ['m:about', 'О проекте StudyWrite'],
      ['m:support', 'Поддержка'],
      ['m:new', 'Выберите предмет'],
    ] as const) {
      await h.tap(U, data);
      expect(last()).toContain(expected);
    }
  });

  it('прайс-лист: пакеты и доплаты из БД', async () => {
    await h.c.pricing.updateTariff('GRAPHS', { priceMinor: 3550 });
    await h.tap(U, 'm:price');
    expect(last()).toContain('1 страница — <b>20 грн</b>');
    expect(last()).toContain('30 страниц — <b>400 грн</b>');
    expect(last()).toContain('+35,50 грн</b> за страницу');
    await h.tap(U, 'm:cat');
    expect(last()).toContain('от <b>13,33 грн</b> за страницу');
  });
});

async function wizardUntilFile() {
  await h.tap(U, 'm:new');
  expect(buttons().filter((b) => b.includes('w:cat:'))).toHaveLength(8);
  expect(buttons().map((b) => b.split('|')[0])).toEqual(
    expect.arrayContaining(['➗ Математика', '📐 Геометрия', '⚛️ Физика', '🧪 Химия', '🇺🇦 Украинский язык', '🇬🇧 Английский язык', '🏛️ История', '📚 Другие предметы']),
  );
  await tapButton('➗ Математика');
  expect(last()).toContain('Загрузите файл');
}

describe('оформление заказа', () => {
  it('полный сценарий: PDF с автоопределением страниц, оформление, параметры, расчёт, подтверждение', async () => {
    await wizardUntilFile();
    await h.sendDocument(U, { name: 'algebra.pdf', mime: 'application/pdf', data: await makePdf({ pages: 3 }) });
    expect(h.texts().some((t) => t.includes('Файл принят'))).toBe(true);
    expect(last()).toContain('найдено: <b>3 страницы</b>');
    await tapButton('✅ Да, 3');

    expect(buttons().filter((b) => b.includes('w:svc:'))).toHaveLength(4);
    await tapButton('🔠 Почерк с заголовками');
    // включаем таблицы и графики
    await h.tap(U, 'w:ex:t');
    await h.tap(U, 'w:ex:g');
    expect(buttons().filter((b) => b.startsWith('✅')).length).toBe(2);
    await h.tap(U, 'w:ex:next');
    expect(last()).toContain('таблицы');
    await h.say(U, '2'); // таблицы на 2 страницах
    expect(last()).toContain('графики');
    await tapButton('На всех 3');
    expect(last()).toContain('пожелания');
    await h.say(U, 'Подчеркнуть заголовки <b>красным</b>');
    // пакет 3 стр. = 60 грн; доплата за графики 3 × 30 забирает все страницы → за таблицы не доплачиваем
    expect(last()).toContain('Проверьте заказ');
    expect(last()).toContain('Итого: 150 грн');
    expect(last()).toContain('&lt;b&gt;красным&lt;/b&gt;'); // пользовательский ввод экранирован

    await h.tap(U, cb('w:ok:')!);
    const orders = await h.c.db.order.findMany({ include: { files: true } });
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ pages: 3, tablePages: 2, graphPages: 3, schemePages: 0, priceMinor: 15000, categoryId: 1 });
    expect(orders[0].comment).toContain('красным');
    expect(await h.c.users.getSession(orders[0].userId)).toBeNull(); // черновик очищен
    await h.c.notifier.idle();
    const texts = h.texts(U).join('\n');
    expect(texts).toContain('Заказ #1 создан');
    expect(texts).toContain('Заказ #1 принят');
    expect(texts).toContain('файл проверяется');
  });

  it('двойное нажатие «Подтвердить» не создаёт второй заказ', async () => {
    await wizardUntilFile();
    await h.sendDocument(U, { name: 'a.png', mime: 'image/png', data: PNG_1x1 });
    // PNG → 1 страница определяется автоматически
    await tapButton('✅ Да, 1');
    await tapButton('✏️ Обычный почерк');
    await h.tap(U, 'w:ex:next');
    await h.tap(U, 'w:skip');
    const confirm = cb('w:ok:')!;
    await Promise.all([h.tap(U, confirm), h.tap(U, confirm)]);
    await h.tap(U, confirm);
    expect(await h.c.db.order.count()).toBe(1);
  });

  it('PDF без автоопределения / ручной ввод страниц с валидацией', async () => {
    await wizardUntilFile();
    await h.sendDocument(U, { name: 'a.pdf', mime: 'application/pdf', data: await makePdf({ pages: 2 }) });
    await h.tap(U, 'w:pg:other');
    for (const bad of ['0', '-3', 'abc', '2.5', '99999', '']) {
      await h.say(U, bad || ' ');
      expect(last()).toMatch(/Введите целое число/);
    }
    await h.say(U, '5');
    expect(last()).toContain('Выберите оформление');
  });

  it('отклоняет неподдерживаемые и подменённые файлы, слишком большие; шаг не продвигается', async () => {
    await wizardUntilFile();
    await h.sendDocument(U, { name: 'virus.exe', mime: 'application/octet-stream', data: Buffer.from('MZ') });
    expect(last()).toContain('Неподдерживаемый формат');
    await h.sendDocument(U, { name: 'fake.pdf', mime: 'application/pdf', data: Buffer.from('not really a pdf') });
    expect(last()).toContain('не соответствует');
    await h.sendDocument(U, { name: 'huge.pdf', mime: 'application/pdf', size: 5 * 1024 * 1024, data: Buffer.from('%PDF-') });
    expect(last()).toContain('слишком большой');
    const s = await h.c.users.getSession((await h.c.db.user.findFirstOrThrow()).id);
    expect(s?.step).toBe('file');
    expect(await h.c.db.order.count()).toBe(0);
  });

  it('принимает сжатое фото как JPG', async () => {
    await wizardUntilFile();
    await h.sendPhoto(U, JPG_MIN);
    expect(h.texts().some((t) => t.includes('Файл принят'))).toBe(true);
    expect(last()).toContain('1 страница');
  });

  it('отмена оформления очищает черновик и загруженный файл', async () => {
    await wizardUntilFile();
    await h.sendDocument(U, { name: 'a.pdf', mime: 'application/pdf', data: await makePdf() });
    await h.tap(U, 'w:cancel');
    expect(last()).toContain('отменено');
    expect(await h.c.db.userSession.count()).toBe(0);
    await h.tap(U, 'w:svc:1'); // устаревшая кнопка
    expect(h.calls.at(-1)!.method).toBe('answerCallbackQuery');
  });

  it('файл вне шага загрузки не принимается молча', async () => {
    await h.sendDocument(U, { name: 'a.pdf', mime: 'application/pdf', data: await makePdf() });
    expect(last()).toContain('Новый заказ');
    expect(await h.c.db.orderFile.count()).toBe(0);
  });

  it('одностраничный заказ не спрашивает число страниц для таблиц', async () => {
    await wizardUntilFile();
    await h.sendDocument(U, { name: 'a.png', mime: 'image/png', data: PNG_1x1 });
    await tapButton('✅ Да, 1');
    await tapButton('📊 Материалы с таблицами и схемами'); // пресет: таблицы + схемы
    await h.tap(U, 'w:ex:next');
    expect(last()).toContain('пожелания'); // сразу к комментарию
    await h.tap(U, 'w:skip');
    expect(last()).toContain('Итого: 50 грн'); // 20 грн за страницу + одна доплата 30 (рисунки), таблицы не суммируются
  });
});

describe('личный кабинет', () => {
  async function place(userId = U) {
    await h.tap(userId, 'm:new');
    await tapButton('➗ Математика', userId);
    await h.sendDocument(userId, { name: 'a.pdf', mime: 'application/pdf', data: await makePdf({ pages: 2 }) });
    await tapButton('✅ Да, 2', userId);
    await tapButton('✏️ Обычный почерк', userId);
    await h.tap(userId, 'w:ex:next');
    await h.tap(userId, 'w:skip');
    await h.tap(userId, cb('w:ok:', userId)!);
  }

  it('список заказов, карточка с историей и стоимостью, вкладки активные/история', async () => {
    await place();
    await h.tap(U, 'm:orders');
    expect(last()).toContain('Активные заказы</b> (1)');
    expect(buttons().some((b) => b.includes('#1') && b.includes('40 грн'))).toBe(true);
    await h.tap(U, 'o:v:1:a:1');
    expect(last()).toContain('Заказ #1');
    expect(last()).toContain('Ожидает проверки файла');
    expect(last()).toContain('Итого: 40 грн');
    expect(last()).toContain('История');
    await h.tap(U, 'o:l:h:1');
    expect(last()).toContain('История пока пуста');
  });

  it('отмена в два шага; после начала выполнения кнопки отмены нет', async () => {
    await place();
    await h.tap(U, 'o:v:1:a:1');
    expect(buttons().some((b) => b.includes('Отменить заказ'))).toBe(true);
    await h.tap(U, 'o:cx:1:a:1');
    expect(last()).toContain('Отменить заказ #1?');
    await h.tap(U, 'o:cy:1');
    expect((await h.c.orders.get(1)).status).toBe('CANCELLED');
    expect(last()).toContain('Отменён');
    await h.c.notifier.idle();
    expect(h.texts(U).join('\n')).toContain('Заказ #1 отменён');

    await place();
    for (const s of ['CONFIRMED', 'QUEUED', 'PROCESSING'] as const) await h.c.orders.transition(2, s, { type: 'ADMIN' });
    await h.tap(U, 'o:v:2:a:1');
    expect(buttons().some((b) => b.includes('Отменить заказ'))).toBe(false);
    await h.tap(U, 'o:cy:2'); // принудительный вызов
    expect((await h.c.orders.get(2)).status).toBe('PROCESSING');
  });

  it('пользователь не видит и не может отменить чужой заказ', async () => {
    await place();
    await h.tap(8002, 'o:v:1:a:1');
    expect(h.calls.at(-1)!.method).toBe('answerCallbackQuery');
    await h.tap(8002, 'o:cy:1');
    expect((await h.c.orders.get(1)).status).toBe('AWAITING_FILE_REVIEW');
  });
});

describe('поддержка', () => {
  it('сообщение сохраняется и пересылается администратору; ответ из панели доходит клиенту', async () => {
    await h.tap(U, 'sp:write');
    expect(last()).toContain('Напишите ваше сообщение');
    await h.say(U, 'Когда будет готов мой заказ?');
    expect(last()).toContain('Сообщение отправлено');
    expect(await h.c.db.supportMessage.count({ where: { direction: 'IN' } })).toBe(1);
    expect(h.texts(ADMIN_TG_ID).join('')).toContain('Когда будет готов мой заказ?');
    const user = await h.c.db.user.findFirstOrThrow();
    await h.c.support.reply(user.id, 'Завтра!');
    expect(h.texts(U).join('')).toContain('Завтра!');
  });
});

describe('доступ администратора и защита', () => {
  it('/admin доступна только администратору по Telegram ID', async () => {
    await h.say(U, '/admin');
    expect(h.texts(U).join('')).not.toContain('Админ');
    await h.say(ADMIN_TG_ID, '/admin');
    expect(h.texts(ADMIN_TG_ID).join('')).toContain('Админ');
  });

  it('админские кнопки не работают для обычных пользователей, работают для админа', async () => {
    const user = await h.c.users.upsertFromTelegram({ id: U, first_name: 'S' });
    const file = await h.c.files.store(user.id, 'a.pdf', await makePdf());
    const { order } = await h.c.orders.create({ userId: user.id, categoryId: 1, serviceId: 1, pages: 1, tablePages: 0, schemePages: 0, graphPages: 0, file, idempotencyKey: crypto.randomUUID() });
    await h.tap(U, `adm:ok:${order.id}`);
    expect((await h.c.orders.get(order.id)).status).toBe('AWAITING_FILE_REVIEW');
    await h.tap(ADMIN_TG_ID, `adm:ok:${order.id}`);
    expect((await h.c.orders.get(order.id)).status).toBe('CONFIRMED');
    await h.tap(ADMIN_TG_ID, `adm:file:${order.id}`);
    expect(h.calls.some((c) => c.method === 'sendDocument')).toBe(true);
  });

  it('заблокированный пользователь не может пользоваться ботом', async () => {
    const u = await h.c.users.upsertFromTelegram({ id: U, first_name: 'S' });
    await h.c.users.setBlocked(u.id, true);
    await h.say(U, '/start');
    expect(last()).toContain('ограничен');
    expect(last()).not.toContain('Добро пожаловать');
  });

  it('ограничение частоты запросов', async () => {
    const hl = await makeHarness({ RATE_LIMIT_MAX: '3', RATE_LIMIT_WINDOW_SEC: '60' });
    for (let i = 0; i < 6; i++) await hl.say(U, '/start');
    const welcomes = hl.texts(U).filter((t) => t.includes('Добро пожаловать')).length;
    expect(welcomes).toBe(3);
    expect(hl.texts(U).some((t) => t.includes('Слишком много запросов'))).toBe(true);
  });

  it('группы игнорируются', async () => {
    await h.bot.handleUpdate({ update_id: 1, message: { message_id: 1, date: 0, chat: { id: -100, type: 'group', title: 'g' }, from: { id: U, is_bot: false, first_name: 'S' }, text: '/start', entities: [{ type: 'bot_command', offset: 0, length: 6 }] } } as any);
    expect(h.calls.filter((c) => c.method === 'sendMessage')).toHaveLength(0);
  });
});
