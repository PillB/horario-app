import { legalConstraintsFor, mergeConstraints } from '../assignerConstraints';
import { restDaysRequired } from '@/services/shiftAssigner';

describe('legalConstraintsFor', () => {
  it('maps hard limits only', () => {
    // Spain's weekly rest is a warning (it may be accumulated over 14 days), so it stays out.
    expect(legalConstraintsFor('ES', '2026-10-19')).toEqual({ minRestHoursBetweenShifts: 12, maxDailyHours: 9, maxWeeklyHours: undefined, weeklyRestHours: undefined, weeklyRestDays: undefined });
    expect(legalConstraintsFor('FR', '2026-10-19')).toEqual({ minRestHoursBetweenShifts: 11, maxDailyHours: 10, maxWeeklyHours: 48, weeklyRestHours: 35, weeklyRestDays: undefined });
    expect(legalConstraintsFor('MX', '2030-01-07')).toEqual({
      minRestHoursBetweenShifts: undefined, maxDailyHours: 12, maxWeeklyHours: undefined, weeklyRestHours: 24, weeklyRestDays: undefined,
      // Overtime caps (CHG-127): 4 h a day on at most 4 days, and the weekly cap, dated.
      overtime: expect.objectContaining({ dailyMax: 4, daysPerWeekMax: 4 }),
    });
  });

  it('leaves warnings out (Peru rest, generic limits)', () => {
    expect(legalConstraintsFor('PE', '2026-10-19').minRestHoursBetweenShifts).toBeUndefined();
    expect(legalConstraintsFor('GENERIC', '2026-10-19')).toEqual({ minRestHoursBetweenShifts: undefined, maxDailyHours: undefined, maxWeeklyHours: undefined, weeklyRestHours: undefined, weeklyRestDays: undefined });
  });

  it('maps weekly rest only where missing it is a violation (CHG-125)', () => {
    expect(legalConstraintsFor('DE', '2026-12-14').weeklyRestHours).toBe(35);
    expect(legalConstraintsFor('PE', '2026-12-14').weeklyRestHours).toBe(24);
    expect(legalConstraintsFor('CA-AB', '2026-12-14').weeklyRestHours).toBeUndefined(); // warning
    expect(legalConstraintsFor('CA-BC', '2026-12-14').weeklyRestHours).toBeUndefined(); // paid premium
    expect(legalConstraintsFor('BR', '2026-12-14')).toMatchObject({ weeklyRestHours: 24 });
  });

  // Codex review on PR 73: one number for the whole run let an overnight shift on the Sunday
  // before Brazil's change (2026-12-16) take a day off from the stricter week after it.
  it("keeps Brazil's days-off rule dated, so each week resolves its own count", () => {
    const rule = legalConstraintsFor('BR', '2026-12-07').weeklyRestDays;
    expect(rule).toEqual([{ from: '1988-10-05', value: 1 }, { from: '2026-12-16', value: 2 }]);
    expect(restDaysRequired(rule!, '2026-12-07')).toBe(1);
    expect(restDaysRequired(rule!, '2026-12-14')).toBe(2); // the week across the change takes the stricter
    expect(restDaysRequired(rule!, '2026-12-21')).toBe(2);
    expect(restDaysRequired(3, '2026-12-07')).toBe(3);
  });
});

describe('mergeConstraints', () => {
  it('keeps the stricter value per field', () => {
    expect(mergeConstraints({ maxDailyHours: 8, minRestHoursBetweenShifts: 10 }, { maxDailyHours: 9, minRestHoursBetweenShifts: 12, maxWeeklyHours: 48 }))
      .toEqual({ maxDailyHours: 8, maxWeeklyHours: 48, minRestHoursBetweenShifts: 12, weeklyRestHours: undefined, weeklyRestDays: undefined });
    expect(mergeConstraints(undefined, {})).toEqual({ maxDailyHours: undefined, maxWeeklyHours: undefined, minRestHoursBetweenShifts: undefined, weeklyRestHours: undefined, weeklyRestDays: undefined });
    // Rest is a minimum: the longer one is the stricter.
    expect(mergeConstraints({ weeklyRestHours: 36, weeklyRestDays: 1 }, { weeklyRestHours: 35, weeklyRestDays: 2 }))
      .toMatchObject({ weeklyRestHours: 36, weeklyRestDays: 2 });
  });

  it('raises a dated days-off rule by a business floor, date by date', () => {
    const legal = { weeklyRestDays: [{ from: '1988-10-05', value: 1 }, { from: '2026-12-16', value: 2 }] };
    const floorOf = (n: number) => mergeConstraints({ weeklyRestDays: n }, legal).weeklyRestDays!;
    expect([restDaysRequired(floorOf(2), '2026-12-07'), restDaysRequired(floorOf(2), '2026-12-21')]).toEqual([2, 2]);
    expect([restDaysRequired(floorOf(1), '2026-12-07'), restDaysRequired(floorOf(1), '2026-12-21')]).toEqual([1, 2]);
    expect([restDaysRequired(floorOf(3), '2026-12-07'), restDaysRequired(floorOf(3), '2026-12-21')]).toEqual([3, 3]);
  });
});
