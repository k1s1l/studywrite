import { describe, expect, it } from 'vitest';
import { basePrice, calculatePrice, validateTiers, type PriceList } from '../src/services/PricingService';
import { formatMoney, parseMoneyToMinor } from '../src/utils/money';
import { periodStarts } from '../src/utils/time';

// прайс StudyWrite
const tiers = [
  { minPages: 1, priceMinor: 2000 },
  { minPages: 5, priceMinor: 9000 },
  { minPages: 10, priceMinor: 16000 },
  { minPages: 15, priceMinor: 22000 },
  { minPages: 20, priceMinor: 28000 },
  { minPages: 30, priceMinor: 40000 },
];
const list: PriceList = {
  tiers,
  surcharges: {
    TABLES: { name: 'Оформление таблиц', priceMinor: 2000 },
    SCHEMES: { name: 'Геометрические рисунки', priceMinor: 3000 },
    GRAPHS: { name: 'Графики и схемы', priceMinor: 3000 },
  },
};

describe('basePrice — пакеты объёма', () => {
  it('ровно по пакетам — цены из прайса', () => {
    expect([1, 5, 10, 15, 20, 30].map((n) => basePrice(n, tiers))).toEqual([2000, 9000, 16000, 22000, 28000, 40000]);
  });

  it('между пакетами: пакет + страницы по его цене за страницу', () => {
    expect(basePrice(2, tiers)).toBe(4000); // 1 стр. × 2
    expect(basePrice(7, tiers)).toBe(12600); // 90 + 2 × 18
    expect(basePrice(12, tiers)).toBe(19200); // 160 + 2 × 16
    expect(basePrice(35, tiers)).toBe(46700); // 400 + 5 × 13,33 ≈ 466,67 → 467
    expect(basePrice(100, tiers)).toBe(133300);
  });

  it('не дороже следующего пакета', () => {
    expect(basePrice(4, tiers)).toBe(8000);
    expect(basePrice(9, tiers)).toBe(16000); // 90 + 4 × 18 = 162 → ограничено пакетом 10 стр.
    expect(basePrice(14, tiers)).toBe(22000); // 224 → 220
    expect(basePrice(29, tiers)).toBe(40000); // 406 → 400
  });

  it('цена никогда не падает с ростом объёма и всегда в целых гривнах', () => {
    let prev = 0;
    for (let n = 1; n <= 200; n++) {
      const p = basePrice(n, tiers);
      expect(p).toBeGreaterThanOrEqual(prev);
      expect(p % 100).toBe(0);
      prev = p;
    }
  });

  it('порядок пакетов в БД не важен; без пакета на 1 стр. — ошибка', () => {
    expect(basePrice(7, [...tiers].reverse())).toBe(12600);
    expect(() => basePrice(3, [{ minPages: 5, priceMinor: 9000 }])).toThrow();
    expect(() => basePrice(0, tiers)).toThrow();
    expect(() => basePrice(1.5, tiers)).toThrow();
  });
});

describe('calculatePrice — пакет + доплаты', () => {
  it('без доплат — только пакет', () => {
    const r = calculatePrice({ pages: 10 }, list);
    expect(r.totalMinor).toBe(16000);
    expect(r.lines).toEqual([expect.objectContaining({ code: 'BASE', kind: 'base', totalMinor: 16000 })]);
  });

  it('доплата за каждую страницу с элементом', () => {
    // 10 стр.: 2 с таблицами, 3 с графиками
    const r = calculatePrice({ pages: 10, tablePages: 2, graphPages: 3 }, list);
    expect(r.totalMinor).toBe(16000 + 2 * 2000 + 3 * 3000);
  });

  it('нет двойной доплаты: на странице с несколькими элементами берётся одна, самая большая', () => {
    // все 4 страницы содержат и таблицы, и рисунки, и графики → 4 × 30, а не 4 × (20+30+30)
    const r = calculatePrice({ pages: 4, tablePages: 4, schemePages: 4, graphPages: 4 }, list);
    expect(r.totalMinor).toBe(8000 + 4 * 3000);
    const extraPages = r.lines.filter((l) => l.kind === 'surcharge').reduce((s, l) => s + l.pages, 0);
    expect(extraPages).toBe(4);
  });

  it('более дорогая доплата забирает страницы первой', () => {
    const r = calculatePrice({ pages: 5, tablePages: 4, schemePages: 3 }, list);
    expect(r.totalMinor).toBe(9000 + 3 * 3000 + 2 * 2000);
  });

  it('использует цены, изменённые администратором', () => {
    const r = calculatePrice({ pages: 1, tablePages: 1 }, { ...list, surcharges: { ...list.surcharges, TABLES: { name: 'T', priceMinor: 2500 } } });
    expect(r.totalMinor).toBe(4500);
  });

  it('отклоняет некорректные данные', () => {
    expect(() => calculatePrice({ pages: 0 }, list)).toThrow();
    expect(() => calculatePrice({ pages: 3, tablePages: 4 }, list)).toThrow();
    expect(() => calculatePrice({ pages: 3, graphPages: -1 }, list)).toThrow();
  });
});

describe('validateTiers', () => {
  it('принимает корректный прайс и сортирует его', () => {
    expect(validateTiers([...tiers].reverse()).map((t) => t.minPages)).toEqual([1, 5, 10, 15, 20, 30]);
  });
  it('отклоняет: нет пакета на 1 стр., дубли, падение цены, нули', () => {
    expect(() => validateTiers([{ minPages: 5, priceMinor: 9000 }])).toThrow(/1 страницу/);
    expect(() => validateTiers([{ minPages: 1, priceMinor: 2000 }, { minPages: 1, priceMinor: 3000 }])).toThrow(/дважды/);
    expect(() => validateTiers([{ minPages: 1, priceMinor: 2000 }, { minPages: 5, priceMinor: 1500 }])).toThrow(/дороже/);
    expect(() => validateTiers([{ minPages: 1, priceMinor: 0 }])).toThrow();
    expect(() => validateTiers([])).toThrow();
  });
});

describe('money / time utils', () => {
  it('форматирует копейки', () => {
    expect(formatMoney(1500)).toBe('15 грн');
    expect(formatMoney(1750)).toBe('17,50 грн');
    expect(formatMoney(5)).toBe('0,05 грн');
  });
  it('парсит ввод суммы', () => {
    expect(parseMoneyToMinor('17,5')).toBe(1750);
    expect(parseMoneyToMinor('15')).toBe(1500);
    expect(parseMoneyToMinor('-1')).toBeNull();
    expect(parseMoneyToMinor('abc')).toBeNull();
    expect(parseMoneyToMinor('1.234')).toBeNull();
  });
  it('периоды: неделя начинается с понедельника', () => {
    const wed = new Date(2026, 11, 16, 15, 30);
    const p = periodStarts(wed);
    expect(p.day).toEqual(new Date(2026, 11, 16));
    expect(p.week).toEqual(new Date(2026, 11, 14));
    expect(p.month).toEqual(new Date(2026, 11, 1));
  });
});
