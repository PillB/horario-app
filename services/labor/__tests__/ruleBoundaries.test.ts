/**
 * Every pack's rest and break limits, at the limit and one step past it (CHG-121). The
 * mutation run on the engine showed that most comparisons (`<` against `<=`, `+ EPS`
 * against `- EPS`) survived: tests checked clear cases, far from the limit, so an
 * off-by-one in the law's wording ("more than 6 hours" against "6 hours or more") went
 * unnoticed. Each case reads the limit from the pack and checks both sides of it, so a
 * new pack is covered the day it is added.
 */
import { addDaysToKey } from '@/utils/dateKeys';
import { zonedShiftSpan } from '@/utils/zonedTime';
import { evaluateShifts, resolveDated, resolvePack } from '../engine';
import { JURISDICTIONS } from '../jurisdictions';
import type { LaborShift } from '../types';

const DAY = '2026-11-03'; // a Tuesday, no DST change in any zone used
const MIN = 60_000;
let n = 0;

const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
/** A shift starting `startMin` minutes after midnight of `date`, lasting `lengthMin`, with optional breaks (minutes after its start). */
function shift(date: string, startMin: number, lengthMin: number, tz: string, breaks: Array<[number, number]> = []): LaborShift {
  const span = zonedShiftSpan(addDaysToKey(date, Math.floor(startMin / 1440)), hhmm(startMin), hhmm(startMin + lengthMin), tz);
  return { id: `b${++n}`, ...span, breaks: breaks.map(([from, len]) => ({ start: span.start + from * MIN, end: span.start + (from + len) * MIN })) };
}

const ZONED = JURISDICTIONS.filter((j) => j.timeZone).map((j) => ({ code: j.code, tz: j.timeZone as string, pack: resolvePack(j.code) }));
const rules = (code: string, tz: string, shifts: LaborShift[], rule: string) =>
  evaluateShifts({ jurisdiction: code, timeZone: tz }, { id: 'w' }, shifts).findings.filter((f) => f.rule === rule);

describe('rest between shifts: exactly the minimum is allowed, 15 minutes less is not', () => {
  const cases = ZONED.filter(({ pack }) => {
    const r = pack.restBetweenShifts;
    return r && r.exemptIfPairTotalHoursLte === undefined && !r.afterNightDuty;
  });

  it('covers the packs that have a plain minimum', () => {
    expect(cases.length).toBeGreaterThanOrEqual(16);
  });

  it.each(cases.map((c) => [c.code, c] as const))('%s', (_code, { code, tz, pack }) => {
    const minH = resolveDated(pack.restBetweenShifts!.minHours, DAY);
    // Two 4 h shifts, so no daily, weekly or break rule is near its limit.
    const first = shift(DAY, 6 * 60, 4 * 60, tz);
    const at = (gapMin: number) => [first, shift(DAY, 10 * 60 + gapMin, 4 * 60, tz)];
    expect(rules(code, tz, at(minH * 60), 'rest.betweenShifts')).toEqual([]);
    const short = rules(code, tz, at(minH * 60 - 15), 'rest.betweenShifts');
    expect(short.map((f) => f.hours)).toEqual([minH - 0.25]);
    expect(short[0].verdict).toBe(pack.restBetweenShifts!.onlyOnShiftChange ? 'review' : pack.restBetweenShifts!.verdict ?? 'violation');
  });
});

describe('minimum breaks: the lowest trigger, on both sides, and a break one minute short', () => {
  const cases = ZONED.filter(({ pack }) => {
    const b = pack.breaks;
    return b && !b.measure && !b.minBlockMinutes && b.triggers.length === 1 && b.triggers[0].afterHours >= 1;
  });

  it('covers the packs with one plain trigger', () => {
    expect(cases.length).toBeGreaterThanOrEqual(12);
  });

  it.each(cases.map((c) => [c.code, c] as const))('%s', (_code, { code, tz, pack }) => {
    const t = pack.breaks!.triggers[0];
    const limit = Math.round(t.afterHours * 60);
    const findings = (lengthMin: number, breaks: Array<[number, number]> = []) =>
      rules(code, tz, [shift(DAY, 8 * 60, lengthMin, tz, breaks)], 'breaks.minimum');
    // Exactly at the trigger: required only when the law says "reaches" (inclusive).
    expect(findings(limit).length).toBe(t.inclusive ? 1 : 0);
    expect(findings(limit + 15).map((f) => f.verdict)).toEqual([pack.breaks!.verdict ?? 'violation']);
    // A shift long enough that the break leaves it past the trigger: the full break passes, one minute less does not.
    const long = limit + t.minMinutes + 60;
    expect(findings(long, [[120, t.minMinutes]])).toEqual([]);
    expect(findings(long, [[120, t.minMinutes - 1]])).toHaveLength(1);
  });
});
