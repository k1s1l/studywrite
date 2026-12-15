import type { PrismaClient, TariffCode } from '@prisma/client';

/** Идемпотентное наполнение справочников. Существующие цены и названия НЕ перезаписываются. */
export async function seed(prisma: PrismaClient): Promise<void> {
  const tariffs: { code: TariffCode; name: string; description: string; priceMinor: number }[] = [
    { code: 'PLAIN', name: 'Обычная страница', description: 'Текст без таблиц и схем', priceMinor: 1500 },
    { code: 'TABLES', name: 'Страница с таблицами', description: 'Таблицы, сетки, расчётные таблицы', priceMinor: 2000 },
    { code: 'SCHEMES', name: 'Страница со схемами', description: 'Геометрические чертежи и схемы', priceMinor: 2500 },
    { code: 'GRAPHS', name: 'Страница со сложными графиками', description: 'Графики функций, диаграммы', priceMinor: 3000 },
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

