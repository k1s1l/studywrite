/** Деньги хранятся в копейках (целые числа), чтобы не накапливать ошибки округления. */
export function formatMoney(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const hryvnias = Math.floor(abs / 100);
  const kop = abs % 100;
  return kop === 0 ? `${sign}${hryvnias} грн` : `${sign}${hryvnias},${String(kop).padStart(2, '0')} грн`;
}

/** "17,5" | "17.50" → 1750. Возвращает null для некорректного ввода. */
export function parseMoneyToMinor(input: string | number): number | null {
  const s = String(input).trim().replace(',', '.');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}
