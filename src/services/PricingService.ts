import type { Tariff, TariffCode, VolumeTier } from '@prisma/client';
import type { Db } from '../database/prisma';
import { AppError } from '../utils/errors';
import type { PriceBreakdown, PriceLine } from '../types';

export interface PriceInput {
  pages: number;
  tablePages?: number;
  schemePages?: number;
  graphPages?: number;
}

export type TierLike = Pick<VolumeTier, 'minPages' | 'priceMinor'>;
export type SurchargeMap = Record<TariffCode, Pick<Tariff, 'name' | 'priceMinor'>>;
export interface PriceList {
  tiers: TierLike[];
  surcharges: SurchargeMap;
}

export const SURCHARGE_ORDER: TariffCode[] = ['TABLES', 'SCHEMES', 'GRAPHS'];

/**
 * Цена переписывания N страниц по пакетам объёма.
 *
 * Берётся ближайший пакет «не больше N», а страницы сверх него — по цене одной страницы этого пакета
 * (7 стр. = пакет 5 стр. + 2 × 18 грн). Сумма округляется до гривны и никогда не превышает цену
 * следующего пакета, поэтому меньший объём не бывает дороже большего (9 стр. ≤ 10 стр.).
 */
export function basePrice(pages: number, tiers: TierLike[]): number {
  if (!Number.isInteger(pages) || pages < 1) throw new AppError('Количество страниц должно быть целым числом ≥ 1', 'BAD_PAGES');
  const sorted = [...tiers].sort((a, b) => a.minPages - b.minPages);
  if (!sorted.length || sorted[0].minPages !== 1) throw new AppError('Не настроен пакет на 1 страницу', 'NO_TIERS', 500);
  let tier = sorted[0];
  for (const t of sorted) if (t.minPages <= pages) tier = t;
  const exact = tier.priceMinor + ((pages - tier.minPages) * tier.priceMinor) / tier.minPages;
  let price = Math.round(exact / 100) * 100;
  const next = sorted.find((t) => t.minPages > pages);
  if (next && next.priceMinor < price) price = next.priceMinor;
  return price;
}

/**
 * Полный расчёт: пакетная цена + доплаты за страницы с таблицами / рисунками / графиками.
 *
 * Правило «без двойного начисления»: доплата за страницу берётся один раз — самая большая из подходящих.
 * Клиент указывает, сколько страниц содержит каждый элемент; пересечения заранее неизвестны, поэтому
 * страницы распределяются от самой дорогой доплаты к дешёвой, и «особых» страниц не может быть больше,
 * чем всего страниц в заказе. Итог администратор может скорректировать при проверке файла.
 */
export function calculatePrice(input: PriceInput, list: PriceList): PriceBreakdown {
  const { pages } = input;
  const base = basePrice(pages, list.tiers);
  const requested: Record<TariffCode, number> = {
    TABLES: input.tablePages ?? 0,
    SCHEMES: input.schemePages ?? 0,
    GRAPHS: input.graphPages ?? 0,
  };
  for (const [k, v] of Object.entries(requested)) {
    if (!Number.isInteger(v) || v < 0 || v > pages) throw new AppError(`Некорректное число страниц (${k}): ${v}`, 'BAD_EXTRA_PAGES');
  }

  const lines: PriceLine[] = [
    { code: 'BASE', kind: 'base', label: `Переписывание, ${pages} стр.`, pages, unitMinor: Math.round(base / pages), totalMinor: base },
  ];
  // от самой дорогой доплаты к дешёвой; при равной цене — в фиксированном порядке
  const byPrice = [...SURCHARGE_ORDER].sort(
    (a, b) => list.surcharges[b].priceMinor - list.surcharges[a].priceMinor || SURCHARGE_ORDER.indexOf(b) - SURCHARGE_ORDER.indexOf(a),
  );
  let remaining = pages;
  const extra: PriceLine[] = [];
  for (const code of byPrice) {
    const s = list.surcharges[code];
    if (!s) throw new AppError(`Доплата ${code} не настроена`, 'NO_TARIFF', 500);
    const n = Math.min(requested[code], remaining);
    if (n > 0) {
      extra.push({ code, kind: 'surcharge', label: s.name, pages: n, unitMinor: s.priceMinor, totalMinor: n * s.priceMinor });
      remaining -= n;
    }
  }
  extra.sort((a, b) => SURCHARGE_ORDER.indexOf(a.code as TariffCode) - SURCHARGE_ORDER.indexOf(b.code as TariffCode));
  lines.push(...extra);
  return { lines, totalPages: pages, totalMinor: lines.reduce((s, l) => s + l.totalMinor, 0) };
}

/** Проверка списка пакетов перед сохранением. */
export function validateTiers(tiers: TierLike[]): TierLike[] {
  const sorted = [...tiers].sort((a, b) => a.minPages - b.minPages);
  if (!sorted.length || sorted[0].minPages !== 1) throw new AppError('Должен быть пакет на 1 страницу', 'BAD_TIERS');
  if (sorted.length > 30) throw new AppError('Слишком много пакетов (максимум 30)', 'BAD_TIERS');
  for (let i = 0; i < sorted.length; i++) {
    const t = sorted[i];
    if (!Number.isInteger(t.minPages) || t.minPages < 1 || t.minPages > 10_000) throw new AppError(`Некорректный объём пакета: ${t.minPages}`, 'BAD_TIERS');
    if (!Number.isInteger(t.priceMinor) || t.priceMinor <= 0 || t.priceMinor > 100_000_000) throw new AppError(`Некорректная цена пакета на ${t.minPages} стр.`, 'BAD_TIERS');
    if (i > 0 && t.minPages === sorted[i - 1].minPages) throw new AppError(`Пакет на ${t.minPages} стр. указан дважды`, 'BAD_TIERS');
    if (i > 0 && t.priceMinor <= sorted[i - 1].priceMinor) {
      throw new AppError(`Пакет на ${t.minPages} стр. должен стоить дороже пакета на ${sorted[i - 1].minPages} стр.`, 'BAD_TIERS');
    }
  }
  return sorted;
}

export class PricingService {
  constructor(private readonly db: Db) {}

  /** Доплаты за страницу (таблицы, рисунки, графики). */
  async getTariffs(): Promise<Tariff[]> {
    const rows = await this.db.tariff.findMany();
    return rows.sort((a, b) => SURCHARGE_ORDER.indexOf(a.code) - SURCHARGE_ORDER.indexOf(b.code));
  }

  getVolumeTiers(): Promise<VolumeTier[]> {
    return this.db.volumeTier.findMany({ orderBy: { minPages: 'asc' } });
  }

  async getPriceList(): Promise<PriceList> {
    const [tiers, rows] = await Promise.all([this.getVolumeTiers(), this.getTariffs()]);
    const surcharges = Object.fromEntries(rows.map((t) => [t.code, t])) as unknown as SurchargeMap;
    for (const c of SURCHARGE_ORDER) {
      if (!surcharges[c]) throw new AppError(`Доплата ${c} отсутствует в БД — выполните npm run db:seed`, 'NO_TARIFF', 500);
    }
    if (!tiers.length) throw new AppError('Пакеты цен не настроены — выполните npm run db:seed', 'NO_TIERS', 500);
    return { tiers, surcharges };
  }

  async calculate(input: PriceInput): Promise<PriceBreakdown> {
    return calculatePrice(input, await this.getPriceList());
  }

  async updateTariff(code: TariffCode, data: { priceMinor?: number; name?: string; description?: string }): Promise<Tariff> {
    if (data.priceMinor !== undefined && (!Number.isInteger(data.priceMinor) || data.priceMinor < 0 || data.priceMinor > 10_000_000)) {
      throw new AppError('Некорректная цена', 'BAD_PRICE');
    }
    return this.db.tariff.update({ where: { code }, data });
  }

  /** Полная замена списка пакетов (атомарно). */
  async setVolumeTiers(tiers: TierLike[]): Promise<VolumeTier[]> {
    const valid = validateTiers(tiers);
    await this.db.$transaction([
      this.db.volumeTier.deleteMany(),
      this.db.volumeTier.createMany({ data: valid.map((t) => ({ minPages: t.minPages, priceMinor: t.priceMinor })) }),
    ]);
    return this.getVolumeTiers();
  }
}
