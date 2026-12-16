import type { PrismaClient, TariffCode } from '@prisma/client';

/** Идемпотентное наполнение справочников. Существующие цены и названия НЕ перезаписываются. */
export async function seed(prisma: PrismaClient): Promise<void> {
  // Пакеты объёма: цена за N страниц (в копейках). Создаются, только если их ещё нет.
  if ((await prisma.volumeTier.count()) === 0) {
    await prisma.volumeTier.createMany({
      data: [
        { minPages: 1, priceMinor: 2000 },
        { minPages: 5, priceMinor: 9000 },
        { minPages: 10, priceMinor: 16000 },
        { minPages: 15, priceMinor: 22000 },
        { minPages: 20, priceMinor: 28000 },
        { minPages: 30, priceMinor: 40000 },
      ],
    });
  }

  // Доплаты за страницу с особыми элементами
  const tariffs: { code: TariffCode; name: string; description: string; priceMinor: number }[] = [
    { code: 'TABLES', name: 'Оформление таблиц', description: 'Доплата за страницу с таблицами', priceMinor: 2000 },
    { code: 'SCHEMES', name: 'Геометрические рисунки', description: 'Доплата за страницу с чертежами и рисунками', priceMinor: 3000 },
    { code: 'GRAPHS', name: 'Графики и схемы', description: 'Доплата за страницу с графиками и схемами', priceMinor: 3000 },
  ];
  for (const t of tariffs) {
    await prisma.tariff.upsert({ where: { code: t.code }, update: {}, create: t });
  }

  const categories = [
    ['math', 'Математика', '➗'],
    ['geometry', 'Геометрия', '📐'],
    ['physics', 'Физика', '⚛️'],
    ['chemistry', 'Химия', '🧪'],
    ['ukrainian', 'Украинский язык', '🇺🇦'],
    ['english', 'Английский язык', '🇬🇧'],
    ['history', 'История', '🏛️'],
    ['other', 'Другие предметы', '📚'],
  ] as const;
  for (const [i, [slug, name, emoji]] of categories.entries()) {
    await prisma.category.upsert({ where: { slug }, update: {}, create: { slug, name, emoji, sortOrder: i } });
  }

  const services = [
    { code: 'REGULAR', name: 'Обычный почерк', emoji: '✏️', description: 'Стандартное аккуратное оформление текста.', presetTables: false, presetSchemes: false },
    { code: 'NEAT', name: 'Аккуратный почерк', emoji: '🖋️', description: 'Ровный каллиграфичный почерк, выверенные интервалы.', presetTables: false, presetSchemes: false },
    { code: 'HEADINGS', name: 'Почерк с заголовками', emoji: '🔠', description: 'Выделенные заголовки и подзаголовки, подчёркивания.', presetTables: false, presetSchemes: false },
    { code: 'TABLES_SCHEMES', name: 'Материалы с таблицами и схемами', emoji: '📊', description: 'Таблицы, чертежи и схемы с линейными элементами.', presetTables: true, presetSchemes: true },
  ];
  for (const [i, s] of services.entries()) {
    await prisma.service.upsert({ where: { code: s.code }, update: {}, create: { ...s, sortOrder: i } });
  }
}

