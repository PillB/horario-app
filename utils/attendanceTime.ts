/**
 * Attendance times on screen (CHG-111): an instant shown, and typed back, as
 * the business zone's wall clock ("2026-11-30 08:05"), never the device's.
 */
import { isDateKey } from '@/utils/dateKeys';
import { wallClockAt, zonedToUtc } from '@/utils/zonedTime';

const pad = (n: number) => String(n).padStart(2, '0');

/** "HH:MM" of instant `ms` in `timeZone`. */
export const localClock = (ms: number, timeZone: string): string => {
  const { minuteOfDay } = wallClockAt(ms, timeZone);
  return `${pad(Math.floor(minuteOfDay / 60))}:${pad(minuteOfDay % 60)}`;
};

/** "YYYY-MM-DD HH:MM" of instant `ms` in `timeZone`. */
export const localDateTime = (ms: number, timeZone: string): string => `${wallClockAt(ms, timeZone).dateKey} ${localClock(ms, timeZone)}`;

const LOCAL_PATTERN = /^(\d{4}-\d{2}-\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * The ISO instant (UTC, "…Z") at which `timeZone`'s wall clock reads `text`
 * ("YYYY-MM-DD HH:MM"); null when the text is not a real date and time. A time
 * inside a spring-forward gap reads as just after the gap; a time that happens
 * twice (fall back) is the earlier one (zonedToUtc).
 */
export const parseLocalDateTime = (text: string, timeZone: string): string | null => {
  const match = LOCAL_PATTERN.exec(text.trim());
  if (!match || !isDateKey(match[1])) return null;
  const ms = zonedToUtc(match[1], Number(match[2]) * 60 + Number(match[3]), timeZone);
  return new Date(ms).toISOString();
};
