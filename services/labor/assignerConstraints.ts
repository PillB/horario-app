/**
 * Turns a jurisdiction's hard limits into the auto-assigner's constraints, so
 * auto-assign never proposes a schedule the law forbids. Only rules whose
 * verdict is a violation become constraints; warnings and premiums are shown
 * by the engine but don't block.
 */
import type { LaborConstraints } from '@/services/shiftAssigner';
import { addDaysToKey } from '@/utils/dateKeys';
import { resolveDated, resolvePack } from './engine';
import { applyOverrides } from './overrides';
import type { DateKey, LocationOverride, RulePack } from './types';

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

/** A week across a change uses the stricter (later) count, as the engine does. */
const weeklyRestDays = (pack: RulePack, date: DateKey): number | undefined => {
  const rule = pack.weeklyRestDays;
  return rule ? Math.max(resolveDated(rule.days, date), resolveDated(rule.days, addDaysToKey(date, 6))) : undefined;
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
    weeklyRestDays: weeklyRestDays(pack, date),
  };
};

/** The stricter of the business's own settings and the law, per field. */
export const mergeConstraints = (business: LaborConstraints | undefined, legal: LaborConstraints): LaborConstraints => ({
  maxDailyHours: minDefined(business?.maxDailyHours, legal.maxDailyHours),
  maxWeeklyHours: minDefined(business?.maxWeeklyHours, legal.maxWeeklyHours),
  minRestHoursBetweenShifts: maxDefined(business?.minRestHoursBetweenShifts, legal.minRestHoursBetweenShifts),
  weeklyRestHours: maxDefined(business?.weeklyRestHours, legal.weeklyRestHours),
  weeklyRestDays: maxDefined(business?.weeklyRestDays, legal.weeklyRestDays),
});
