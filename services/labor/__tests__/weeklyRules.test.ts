/**
 * Weekly rules of the labor engine, hand-worked (CHG-121). The scheduled mutation run on the
 * engine found these branches covered by no test or by tests that did not check the numbers:
 * Mexico's weekly overtime cap and its art. 68 margin at 3×, the stricter cap across a reform
 * date, overtime days per week, ordinary hours above the weekly limit, and the multi-week
 * averages (France 44 h over 12 weeks, Great Britain 48 h over 17 weeks with the opt-out).
 * Every expected number below is worked out in the comment beside it.
 */
import { addDaysToKey } from '@/utils/dateKeys';
import { zonedShiftSpan } from '@/utils/zonedTime';
import { evaluateShifts } from '../engine';
import type { Finding, LaborShift, LaborWorker } from '../types';

let n = 0;
const shift = (date: string, from: string, to: string, tz: string): LaborShift => ({
  id: `w${++n}`, ...zonedShiftSpan(date, from, to, tz), breaks: [],
});

/** `days` shifts a week (Monday on), for `weeks` weeks from the Monday `first`. */
const weeks = (first: string, count: number, days: number, from: string, to: string, tz: string) =>
  Array.from({ length: count }, (_, w) =>
    Array.from({ length: days }, (_, d) => shift(addDaysToKey(first, w * 7 + d), from, to, tz))).flat();

const MX = 'America/Mexico_City';
const run = (jurisdiction: string, tz: string, shifts: LaborShift[], worker: LaborWorker = { id: 'w' }) =>
  evaluateShifts({ jurisdiction, timeZone: tz }, worker, shifts).findings;
const only = (findings: Finding[], rule: string) =>
  findings.filter((f) => f.rule === rule).map((f) => ({ verdict: f.verdict, hours: f.hours, multiplier: f.multiplier, message: f.message }));

describe('Mexico weekly overtime cap (LFT 66 and 68, 2026 reform)', () => {
  // 2026-11-02 is a Monday. 8 h ordinary a day; 08:00–19:00 = 11 h = 3 h overtime a day.
  it('9 h of overtime (3 days × 3 h) is at the 2026 cap: no finding', () => {
    expect(only(run('MX', MX, weeks('2026-11-02', 1, 3, '08:00', '19:00', MX)), 'weekly.overtimeMax')).toEqual([]);
  });

  it('12 h (4 days × 3 h) is 3 h over the 9 h cap: inside the 4 h margin, paid at 3× and refusable', () => {
    expect(only(run('MX', MX, weeks('2026-11-02', 1, 4, '08:00', '19:00', MX)), 'weekly.overtimeMax')).toEqual([{
      verdict: 'premium', hours: 3, multiplier: 3,
      message: '12 h of overtime this week exceeds the 9 h weekly limit: the 3 h above it are paid at 3× and the worker may refuse them.',
    }]);
  });

  it('13 h (3 × 3 h + 1 × 4 h) uses the whole 4 h margin and is still a premium, not a violation', () => {
    const shifts = [...weeks('2026-11-02', 1, 3, '08:00', '19:00', MX), shift('2026-11-05', '08:00', '20:00', MX)];
    expect(only(run('MX', MX, shifts), 'weekly.overtimeMax').map((f) => [f.verdict, f.hours])).toEqual([['premium', 4]]);
  });

  it('16 h (4 days × 4 h) is 7 h over the cap, more than the 4 h margin: a violation for all 16 h', () => {
    expect(only(run('MX', MX, weeks('2026-11-02', 1, 4, '08:00', '20:00', MX)), 'weekly.overtimeMax')).toEqual([{
      verdict: 'violation', hours: 16, multiplier: undefined,
      message: '16 h of overtime this week exceeds the 9 h weekly limit by more than the 4 h that may be worked at 3×.',
    }]);
  });

  it('a week across 2028-01-01 (cap 9 → 10) uses the stricter 9 h; the next week uses 10 h', () => {
    // 2027-12-27 and 2028-01-03 are Mondays. 12 h of overtime in each week.
    const findings = run('MX', MX, [...weeks('2027-12-27', 1, 4, '08:00', '19:00', MX), ...weeks('2028-01-03', 1, 4, '08:00', '19:00', MX)]);
    expect(only(findings, 'weekly.overtimeMax').map((f) => [f.hours, f.message.split(':')[0]])).toEqual([
      [3, '12 h of overtime this week exceeds the 9 h weekly limit'],
      [2, '12 h of overtime this week exceeds the 10 h weekly limit'],
    ]);
    // The ordinary limit also changes in that week (46 h → 44 h): flagged once, for review.
    expect(only(findings, 'weekly.limitChanges')).toEqual([{
      verdict: 'review', hours: undefined, multiplier: undefined,
      message: 'The weekly limit changes from 46 h to 44 h during this week; the stricter 44 h is applied.',
    }]);
  });

  // 08:00–17:00 = 9 h = 1 h overtime a day.
  it('overtime on 5 days breaks the 4-days-a-week rule; on 4 days it does not', () => {
    const five = only(run('MX', MX, weeks('2026-11-02', 1, 5, '08:00', '17:00', MX)), 'weekly.overtimeDays');
    expect(five).toEqual([{ verdict: 'violation', hours: undefined, multiplier: undefined, message: 'Overtime on 5 days this week; at most 4 days are allowed.' }]);
    expect(only(run('MX', MX, weeks('2026-11-02', 1, 4, '08:00', '17:00', MX)), 'weekly.overtimeDays')).toEqual([]);
  });

  it('ordinary hours above the weekly limit are overtime: 6 × 8 h = 48 h is 2 h over the 46 h of 2027, none in 2026', () => {
    // 2027-01-04 is a Monday; the 2027 weekly limit is 46 h (transitorio 2º).
    expect(only(run('MX', MX, weeks('2027-01-04', 1, 6, '08:00', '16:00', MX)), 'weekly.overtime')).toEqual([{
      verdict: 'premium', hours: 2, multiplier: undefined, message: '2 h above the 46 h weekly limit are overtime.',
    }]);
    expect(only(run('MX', MX, weeks('2026-11-02', 1, 6, '08:00', '16:00', MX)), 'weekly.overtime')).toEqual([]);
  });
});

describe('multi-week averages', () => {
  const FR = 'Europe/Paris';
  // 2026-09-07 is a Monday. 08:00–17:00 = 9 h; 5 days = 45 h a week.
  it('France: 12 weeks at 45 h average above 44 h: a violation naming the mean', () => {
    expect(only(run('FR', FR, weeks('2026-09-07', 12, 5, '08:00', '17:00', FR)), 'weekly.average')).toEqual([{
      verdict: 'violation', hours: 45, multiplier: undefined, message: 'Average of 45 h/week over 12 weeks exceeds 44 h.',
    }]);
  });

  it('France: 12 weeks at exactly 44 h (5 × 8 h 48 min) is at the limit: no finding', () => {
    expect(only(run('FR', FR, weeks('2026-09-07', 12, 5, '08:00', '16:48', FR)), 'weekly.average')).toEqual([]);
  });

  it('France: a 13th lighter week does not hide 12 heavy ones (every 12-week window is checked)', () => {
    const shifts = [...weeks('2026-09-07', 1, 1, '08:00', '12:00', FR), ...weeks('2026-09-14', 12, 5, '08:00', '17:00', FR)];
    expect(only(run('FR', FR, shifts), 'weekly.average').map((f) => [f.verdict, f.hours])).toEqual([['violation', 45]]);
  });

  it('France: 2 weeks at 45 h are only on track to exceed: 528 − 90 = 438 h left for 10 weeks', () => {
    expect(only(run('FR', FR, weeks('2026-09-07', 2, 5, '08:00', '17:00', FR)), 'weekly.average')).toEqual([{
      verdict: 'warning', hours: 438, multiplier: undefined,
      message: 'On track to exceed the 44 h average over 12 weeks: 438 h left for the other 10 weeks (43.8 h/week).',
    }]);
  });

  it('France: fewer weeks than the period that already exceed its total are a violation', () => {
    // 11 weeks × 6 days × 9 h = 594 h > 44 × 12 = 528 h, mean 54 h.
    expect(only(run('FR', FR, weeks('2026-09-07', 11, 6, '08:00', '17:00', FR)), 'weekly.average')).toEqual([{
      verdict: 'violation', hours: 54, multiplier: undefined, message: 'These weeks alone exceed the 44 h average over 12 weeks.',
    }]);
  });

  it('Great Britain: 17 weeks at 50 h break the 48 h average unless the worker signed the opt-out', () => {
    const GB = 'Europe/London';
    const shifts = weeks('2026-06-01', 17, 5, '08:00', '18:00', GB);
    expect(only(run('GB', GB, shifts), 'weekly.average')).toEqual([{
      verdict: 'violation', hours: 50, multiplier: undefined, message: 'Average of 50 h/week over 17 weeks exceeds 48 h without a signed opt-out.',
    }]);
    expect(only(run('GB', GB, shifts, { id: 'w', weeklyLimitOptOut: true }), 'weekly.average')).toEqual([]);
  });

  it('France: hours in one week above the 48 h maximum, and above 35 h as overtime', () => {
    const findings = run('FR', FR, weeks('2026-09-07', 1, 6, '08:00', '17:00', FR));
    expect(only(findings, 'weekly.max').map((f) => [f.verdict, f.hours, f.message])).toEqual([['violation', 54, '54 h in one week exceeds the 48 h maximum.']]);
    expect(only(findings, 'weekly.overtime').map((f) => f.hours)).toEqual([19]);
    expect(only(run('FR', FR, weeks('2026-09-07', 1, 5, '08:00', '17:36', FR)), 'weekly.max')).toEqual([]);
  });
});
