import { describe, expect, it } from 'vitest';
import { calculatePrice } from '../src/services/PricingService';
import { formatMoney, parseMoneyToMinor } from '../src/utils/money';
import { periodStarts } from '../src/utils/time';

const tariffs = {
  PLAIN: { name: 'Обычная', priceMinor: 1500 },
  TABLES: { name: 'Таблицы', priceMinor: 2000 },
  SCHEMES: { name: 'Схемы', priceMinor: 2500 },
  GRAPHS: { name: 'Графики', priceMinor: 3000 },
};

describe('calculatePrice', () => {
  it('обычные страницы: 10 × 15 грн', () => {
    const r = calculatePrice({ pages: 10 }, tariffs);
    expect(r.totalMinor).toBe(15000);
    expect(r.lines).toHaveLength(1);
  });

  it('смешанный заказ без пересечений: остаток считается по обычному тарифу', () => {
    const r = calculatePrice({ pages: 10, tablePages: 2, schemePages: 1, graphPages: 1 }, tariffs);
    // 6×15 + 2×20 + 1×25 + 1×30
    expect(r.totalMinor).toBe(9000 + 4000 + 2500 + 3000);
    expect(r.lines.reduce((s, l) => s + l.pages, 0)).toBe(10);
  });

  it('нет двойного начисления: страниц в расчёте никогда не больше, чем в заказе', () => {
    // 4 страницы, все «с таблицами», все «со схемами», все «с графиками» → платим 4 × 30, а не 4×(20+25+30)
    const r = calculatePrice({ pages: 4, tablePages: 4, schemePages: 4, graphPages: 4 }, tariffs);
    expect(r.totalMinor).toBe(4 * 3000);
    expect(r.lines.reduce((s, l) => s + l.pages, 0)).toBe(4);
  });

  it('более дорогой тариф забирает страницы первым', () => {
    const r = calculatePrice({ pages: 5, tablePages: 4, schemePages: 3 }, tariffs);
    // 3 схемы (25) + 2 таблицы (20) из оставшихся
    expect(r.totalMinor).toBe(3 * 2500 + 2 * 2000);
  });

  it('использует изменённые администратором тарифы', () => {
    const r = calculatePrice({ pages: 2 }, { ...tariffs, PLAIN: { name: 'Обычная', priceMinor: 1750 } });
    expect(r.totalMinor).toBe(3500);
  });

  it('отклоняет некорректные данные', () => {
    expect(() => calculatePrice({ pages: 0 }, tariffs)).toThrow();
    expect(() => calculatePrice({ pages: 1.5 }, tariffs)).toThrow();
    expect(() => calculatePrice({ pages: 3, tablePages: 4 }, tariffs)).toThrow();
    expect(() => calculatePrice({ pages: 3, graphPages: -1 }, tariffs)).toThrow();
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
    const wed = new Date(2026, 11, 16, 15, 30); // ср 16.12.2026
    const p = periodStarts(wed);
    expect(p.day).toEqual(new Date(2026, 11, 16));
    expect(p.week).toEqual(new Date(2026, 11, 14));
    expect(p.month).toEqual(new Date(2026, 11, 1));
  });
});
