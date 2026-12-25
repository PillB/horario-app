/**
 * Turns a jurisdiction's hard limits into the auto-assigner's constraints, so
 * auto-assign never proposes a schedule the law forbids. Only rules whose
 * verdict is a violation become constraints; warnings and premiums are shown
 * by the engine but don't block.
 */
import type { OvertimeLimits } from '@/services/overtimeLimits';
import type { LaborConstraints, WeeklyRestDays } from '@/services/shiftAssigner';
import { DAILY_REST_CAP_HOURS, DEFAULT_SPLIT_SHIFT_GAP_HOURS, resolveDated, resolvePack } from './engine';
import { applyOverrides } from './overrides';
import type { DailyOrdinaryRule, DateKey, LocationOverride, RulePack, ShiftKindLimits } from './types';

const minDefined = (...values: (number | undefined)[]): number | undefined => {
  const defined = values.filter((v): v is number => v !== undefined);
  return defined.length ? Math.min(...defined) : undefined;
};

const maxDefined = (...values: (number | undefined)[]): number | undefined => {
  const defined = values.filter((v): v is number => v !== undefined);
  return defined.length ? Math.max(...defined) : undefined;
};

/** A rule exists and breaking it is a violation (the default verdict). */
const isViolation = <T extends { verdict?: string }>(rule: T | undefined): rule is T =>
  rule !== undefined && (rule.verdict ?? 'violation') === 'violation';

const restBetweenShiftsHours = (pack: RulePack, date: DateKey): number | undefined => {
  const rest = pack.restBetweenShifts;
  return isViolation(rest) && !rest.onlyOnShiftChange ? resolveDated(rest.minHours, date) : undefined;
};

const dailyHours = (pack: RulePack, date: DateKey): number | undefined => {
  const ordinary = pack.dailyOrdinaryMax;
  const ordinaryHours = ordinary && ordinary.excess === 'violation' ? resolveDated(ordinary.hours, date) : undefined;
  return minDefined(
    typeof ordinaryHours === 'number' ? ordinaryHours : undefined,
    isViolation(pack.dailyTotalMax) ? pack.dailyTotalMax.hours : undefined,
  );
};

/**
 * The law's days-off rule as dated values, so each week of a run (and the week an overnight
 * shift's tail reaches) uses its own count; restDaysRequired resolves it per week.
 */
const weeklyRestDays = (pack: RulePack): WeeklyRestDays | undefined => {
  const rule = pack.weeklyRestDays;
  if (!rule) return undefined;
  return typeof rule.days === 'number' ? rule.days : rule.days.map((step) => ({ from: step.from, value: step.value }));
};

/** A days-off rule's value on one day (a dated list holds its first value before its first date). */
const valueOn = (rule: WeeklyRestDays, day: DateKey): number => (typeof rule === 'number' ? rule : resolveDated([...rule], day));

/** The stricter of two days-off rules, day by day: a business floor raises every dated value. */
const stricterRestDays = (a: WeeklyRestDays | undefined, b: WeeklyRestDays | undefined): WeeklyRestDays | undefined => {
  if (a === undefined || b === undefined) return a ?? b;
  if (typeof a === 'number' && typeof b === 'number') return Math.max(a, b);
  const changes = [a, b].flatMap((rule) => (typeof rule === 'number' ? [] : rule.map((step) => step.from)));
  return [...new Set(changes)].sort().map((from) => ({ from, value: Math.max(valueOn(a, from), valueOn(b, from)) }));
};

/** Dated values as plain `{ from, value }` steps, or a number. */
const datedSteps = (value: number | { from: DateKey; value: number }[]): number | { from: DateKey; value: number }[] =>
  typeof value === 'number' ? value : value.map((step) => ({ from: step.from, value: step.value }));

/**
 * The daily ordinary limit for the overtime check: numeric dated values travel as steps, so each
 * working day resolves its own (Brazil 8.4 h from 2026-12-16); per-kind limits (Mexico) are not
 * dated and resolve on the run's date (a test fails if a pack dates them).
 */
const dailyOrdinarySteps = (
  hours: DailyOrdinaryRule['hours'], date: DateKey,
): number | { from: DateKey; value: number }[] | ShiftKindLimits => {
  if (typeof hours === 'number' || !Array.isArray(hours)) return hours;
  if (hours.every((step) => typeof step.value === 'number')) {
    return hours.map((step) => ({ from: step.from, value: step.value as number }));
  }
  return resolveDated(hours, date);
};

/**
 * Overtime caps, where scheduled hours can turn into overtime (the daily limit's excess is
 * overtime) and some cap on that overtime is a violation: Mexico (LFT 66) and Brazil (CLT 59).
 * The weekly cap stops at LFT 66's value. LFT 68 allows up to 4 more hours a week at 3×, but
 * the worker is not obliged to work them, so auto-assign never plans them.
 * The numeric daily limit travels dated and is resolved per working day; per-kind limits, the
 * night window and rest are resolved on the run's date, and a test fails when a pack dates them,
 * so that this resolves them per day first.
 */
const overtimeLimits = (pack: RulePack, date: DateKey): OvertimeLimits | undefined => {
  const ordinary = pack.dailyOrdinaryMax;
  if (!ordinary || ordinary.excess !== 'overtime') return undefined;
  const caps = {
    dailyMax: pack.dailyOvertimeMax?.hours,
    daysPerWeekMax: pack.overtimeDaysPerWeekMax?.days,
    weeklyMax: pack.weeklyOvertimeMax ? datedSteps(pack.weeklyOvertimeMax.hours) : undefined,
  };
  if (caps.dailyMax === undefined && caps.daysPerWeekMax === undefined && caps.weeklyMax === undefined) return undefined;
  const night = pack.night;
  const rest = pack.restBetweenShifts ? resolveDated(pack.restBetweenShifts.minHours, date) : DAILY_REST_CAP_HOURS;
  return {
    dailyOrdinary: dailyOrdinarySteps(ordinary.hours, date),
    classification: pack.shiftClassification,
    nightHour: night?.hourMinutes ? { window: resolveDated(night.window, date), minutes: night.hourMinutes } : undefined,
    ...caps,
    weeklyOrdinary: pack.weeklyOrdinaryMax ? datedSteps(pack.weeklyOrdinaryMax.hours) : undefined,
    mergeGapHours: pack.dutyMergeGapHours ?? DEFAULT_SPLIT_SHIFT_GAP_HOURS,
    // Plain data for the worker: no cap is left out, not Infinity.
    maxDutySpanHours: pack.dutyMergeGapHours !== undefined ? undefined : 24 - Math.min(DAILY_REST_CAP_HOURS, rest),
  };
};

/**
 * The daily hours after which the law counts overtime it allows (excess 'overtime'), on
 * `date`. Per-kind limits (Mexico's day / night / mixed shifts) are left to `overtime`.
 */
const ordinaryDailyHours = (pack: RulePack, date: DateKey): number | undefined => {
  const ordinary = pack.dailyOrdinaryMax;
  if (!ordinary || ordinary.excess !== 'overtime') return undefined;
  const hours = typeof ordinary.hours === 'number' || !Array.isArray(ordinary.hours) ? ordinary.hours : resolveDated(ordinary.hours, date);
  return typeof hours === 'number' ? hours : undefined;
};

/**
 * `overrides` are the location's own stricter limits (services/labor/overrides.ts);
 * applied ones are hard limits, so rest, daily and weekly overrides become constraints.
 */
export const legalConstraintsFor = (
  jurisdiction: string,
  date: DateKey,
  overrides?: readonly LocationOverride[],
): LaborConstraints => {
  const pack = applyOverrides(resolvePack(jurisdiction), overrides);
  return {
    minRestHoursBetweenShifts: restBetweenShiftsHours(pack, date),
    maxDailyHours: dailyHours(pack, date),
    maxWeeklyHours: isViolation(pack.weeklyMax) ? pack.weeklyMax.hours : undefined,
    weeklyRestHours: isViolation(pack.weeklyRest) ? pack.weeklyRest.minHours : undefined,
    weeklyRestDays: weeklyRestDays(pack),
    overtime: overtimeLimits(pack, date),
    ordinaryDailyHours: ordinaryDailyHours(pack, date),
  };
};

/** The stricter of the business's own settings and the law, per field. */
export const mergeConstraints = (business: LaborConstraints | undefined, legal: LaborConstraints): LaborConstraints => ({
  maxDailyHours: minDefined(business?.maxDailyHours, legal.maxDailyHours),
  maxWeeklyHours: minDefined(business?.maxWeeklyHours, legal.maxWeeklyHours),
  minRestHoursBetweenShifts: maxDefined(business?.minRestHoursBetweenShifts, legal.minRestHoursBetweenShifts),
  weeklyRestHours: maxDefined(business?.weeklyRestHours, legal.weeklyRestHours),
  weeklyRestDays: stricterRestDays(business?.weeklyRestDays, legal.weeklyRestDays),
  // The business has no overtime settings of its own; a location override tightens the pack.
  overtime: legal.overtime,
  ordinaryDailyHours: legal.ordinaryDailyHours,
});
