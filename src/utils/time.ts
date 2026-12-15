/** Начала периодов (локальное время сервера): сегодня, неделя (с понедельника), месяц. */
export function periodStarts(now: Date = new Date()) {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dow = (day.getDay() + 6) % 7; // 0 = понедельник
  const week = new Date(day);
  week.setDate(day.getDate() - dow);
  const month = new Date(now.getFullYear(), now.getMonth(), 1);
  return { day, week, month };
}
