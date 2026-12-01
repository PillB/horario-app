/**
 * The roster calendar's weeks run Monday to Sunday (CHG-111), the same weeks as Home,
 * Analytics, auto-assign, week publish and the labor rules. Before, the calendar started
 * on Sunday, so "this week" on the roster was not the week Home and auto-assign meant.
 */
import { buildMonthGrid, getMondayOfWeek } from '../scheduler/WeekCalendar';

const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

describe('WeekCalendar weeks start on Monday', () => {
  it('puts a Sunday in the week that began the Monday before', () => {
    expect(key(getMondayOfWeek(new Date(2026, 10, 29)))).toBe('2026-11-23'); // Sunday 29 Nov
    expect(key(getMondayOfWeek(new Date(2026, 10, 30)))).toBe('2026-11-30'); // Monday
    expect(key(getMondayOfWeek(new Date(2026, 11, 2)))).toBe('2026-11-30'); // Wednesday
  });

  it('lays the month out in Monday-to-Sunday columns', () => {
    // December 2026 starts on a Tuesday: one blank Monday cell (30 Nov) before the 1st.
    const dec = buildMonthGrid(new Date(2026, 11, 1));
    expect(dec[0].key).toBe('2026-11-30');
    expect(dec[0].inMonth).toBe(false);
    expect(dec[1].key).toBe('2026-12-01');
    expect(dec.length % 7).toBe(0);
    // Every row starts on a Monday.
    for (let i = 0; i < dec.length; i += 7) expect(dec[i].date.getDay()).toBe(1);
    // November 2026 starts on a Sunday: six blank cells, not none.
    expect(buildMonthGrid(new Date(2026, 10, 1)).findIndex((c) => c.inMonth)).toBe(6);
  });
});
