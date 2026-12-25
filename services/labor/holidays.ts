/**
 * Public holidays of a rule pack (CHG-160, UX walkthrough 2026-12-20 problem 6: Friday
 * 25 December was scheduled like any Friday). A pack lists its fixed-date holidays and
 * the ones that follow Easter; dates outside the years the list is known for give none,
 * so a stale list stays silent instead of wrong (the drift check names it).
 */
import { addDaysToKey } from '@/utils/dateKeys';

import type { DateKey, HolidayRule } from './types';

export type PublicHoliday = { date: DateKey; name: string };

const pad = (n: number) => String(n).padStart(2, '0');

/** Easter Sunday of a Gregorian year (anonymous Gregorian algorithm, Meeus/Jones/Butcher). */
export function easterSunday(year: number): DateKey {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** The holidays of one year, by date; empty outside the years the rule covers. */
export function holidaysOfYear(rule: HolidayRule, year: number): PublicHoliday[] {
  if (`${year}-12-31` < rule.knownFrom || `${year}-01-01` > rule.knownTo) return [];
  const easter = easterSunday(year);
  const all: PublicHoliday[] = [
    ...rule.fixed.map((h) => ({ date: `${year}-${h.monthDay}`, name: h.name })),
    ...(rule.easter ?? []).map((h) => ({ date: addDaysToKey(easter, h.offset), name: h.name })),
  ];
  return all
    .filter((h) => h.date >= rule.knownFrom && h.date <= rule.knownTo)
    .sort((x, y) => x.date.localeCompare(y.date));
}

/** The holiday on `date`, or null. */
export function holidayOn(rule: HolidayRule | undefined, date: DateKey): PublicHoliday | null {
  if (!rule) return null;
  return holidaysOfYear(rule, Number(date.slice(0, 4))).find((h) => h.date === date) ?? null;
}

/** Holidays on the given dates, as date → name. */
export function holidaysOnDates(rule: HolidayRule | undefined, dates: readonly DateKey[]): Record<DateKey, string> {
  const out: Record<DateKey, string> = {};
  for (const date of dates) {
    const h = holidayOn(rule, date);
    if (h) out[date] = h.name;
  }
  return out;
}
