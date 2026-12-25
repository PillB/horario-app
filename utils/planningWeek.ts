/**
 * Which Monday-to-Sunday week the roster step opens on (CHG-157, UX walkthrough
 * 2026-12-20: on a Saturday night it opened on a week with one day left while
 * the manager was planning the next one).
 *
 * 1. The earliest week, from this one on, that still has a draft shift on a day
 *    not yet past: that is unfinished work.
 * 2. Otherwise, from Thursday on, next week: a week posted at least 7 days ahead
 *    (the posting habit on Home) has to be built by then.
 * 3. Otherwise this week.
 */
import { addDaysToKey, isoWeekDates, weekdayOfKey } from '@/utils/dateKeys';

/** Monday of the ISO week that contains `key`. */
export const weekStartOf = (key: string): string => isoWeekDates(key)[0];

/** Thursday (4), Friday, Saturday and Sunday (0) look ahead to next week. */
const looksAhead = (today: string): boolean => {
  const weekday = weekdayOfKey(today);
  return weekday === 0 || weekday >= 4;
};

export const defaultPlanningWeek = (
  today: string,
  shifts: readonly { date: string; status: string }[],
): string => {
  const draftWeeks = shifts
    .filter((shift) => shift.status === 'Draft' && shift.date >= today)
    .map((shift) => weekStartOf(shift.date))
    .sort();
  if (draftWeeks.length > 0) return draftWeeks[0];
  const thisWeek = weekStartOf(today);
  return looksAhead(today) ? addDaysToKey(thisWeek, 7) : thisWeek;
};

/**
 * The date the shift form and "Fill the week" use for a chosen week: its Monday,
 * or today when the week has already started (a run fills from that date on,
 * `autoAssignWeekDates`, so a past Monday would refill days already worked).
 */
export const formDateForWeek = (weekStart: string, today: string): string =>
  weekStart < today && addDaysToKey(weekStart, 6) >= today ? today : weekStart;
