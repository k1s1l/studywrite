import type { Tariff, TariffCode } from '@prisma/client';
import type { Db } from '../database/prisma';
import { AppError } from '../utils/errors';
import type { PriceBreakdown, PriceLine } from '../types';

export interface PriceInput {
  pages: number;
  tablePages?: number;
  schemePages?: number;
  graphPages?: number;
}

type TariffMap = Record<TariffCode, Pick<Tariff, 'name' | 'priceMinor'>>;

/** Порядок приоритета: самая дорогая категория «забирает» страницы первой. */
const PRIORITY: TariffCode[] = ['GRAPHS', 'SCHEMES', 'TABLES'];

/**
 * Чистая функция расчёта.
 *
 * Правило «без двойного начисления»: каждая страница оплачивается ровно один раз — по самому дорогому
 * тарифу из тех, что к ней относятся. Пользователь указывает, сколько страниц содержит графики / схемы / таблицы;
 * пересечения заранее неизвестны, поэтому страницы распределяются от самого дорогого тарифа к дешёвому,
 * а суммарно «особых» страниц не может быть больше, чем страниц в заказе. Остальные — по обычному тарифу.
 * Итоговую цену администратор может скорректировать при проверке файла.
 */
export function calculatePrice(input: PriceInput, tariffs: TariffMap): PriceBreakdown {
  const { pages } = input;
  if (!Number.isInteger(pages) || pages < 1) throw new AppError('Количество страниц должно быть целым числом ≥ 1', 'BAD_PAGES');
  const requested: Record<'GRAPHS' | 'SCHEMES' | 'TABLES', number> = {
    GRAPHS: input.graphPages ?? 0,
    SCHEMES: input.schemePages ?? 0,
    TABLES: input.tablePages ?? 0,
  };
  for (const [k, v] of Object.entries(requested)) {
    if (!Number.isInteger(v) || v < 0 || v > pages) {
      throw new AppError(`Некорректное число страниц (${k}): ${v}`, 'BAD_EXTRA_PAGES');
    }
  }

  let remaining = pages;
  const lines: PriceLine[] = [];
  for (const code of PRIORITY) {
    const n = Math.min(requested[code as 'GRAPHS' | 'SCHEMES' | 'TABLES'], remaining);
    if (n > 0) {
      lines.push(makeLine(code, n, tariffs));
      remaining -= n;
    }
  }
  if (remaining > 0) lines.push(makeLine('PLAIN', remaining, tariffs));

  const order: TariffCode[] = ['PLAIN', 'TABLES', 'SCHEMES', 'GRAPHS'];
  lines.sort((a, b) => order.indexOf(a.code) - order.indexOf(b.code));
  return { lines, totalPages: pages, totalMinor: lines.reduce((s, l) => s + l.totalMinor, 0) };
}

function makeLine(code: TariffCode, pages: number, tariffs: TariffMap): PriceLine {
  const t = tariffs[code];
  if (!t) throw new AppError(`Тариф ${code} не настроен`, 'NO_TARIFF', 500);
  return { code, label: t.name, pages, unitMinor: t.priceMinor, totalMinor: pages * t.priceMinor };
}

export class PricingService {
  constructor(private readonly db: Db) {}

  async getTariffs(): Promise<Tariff[]> {
    const rows = await this.db.tariff.findMany();
    const order: TariffCode[] = ['PLAIN', 'TABLES', 'SCHEMES', 'GRAPHS'];
    return rows.sort((a, b) => order.indexOf(a.code) - order.indexOf(b.code));
  }

  async getTariffMap(): Promise<TariffMap> {
    const rows = await this.getTariffs();
    const map = Object.fromEntries(rows.map((t) => [t.code, t])) as unknown as TariffMap;
    for (const c of ['PLAIN', 'TABLES', 'SCHEMES', 'GRAPHS'] as TariffCode[]) {
      if (!map[c]) throw new AppError(`Тариф ${c} отсутствует в БД — выполните npm run db:seed`, 'NO_TARIFF', 500);
    }
    return map;
  }

  async calculate(input: PriceInput): Promise<PriceBreakdown> {
    return calculatePrice(input, await this.getTariffMap());
  }

  async updateTariff(code: TariffCode, data: { priceMinor?: number; name?: string; description?: string }): Promise<Tariff> {
    if (data.priceMinor !== undefined && (!Number.isInteger(data.priceMinor) || data.priceMinor < 0 || data.priceMinor > 10_000_000)) {
      throw new AppError('Некорректная цена', 'BAD_PRICE');
    }
    return this.db.tariff.update({ where: { code }, data });
  }
}
