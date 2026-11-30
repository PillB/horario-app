/**
 * What to tell the manager before a publish (CHG-110). The landing page says
 * every shift is checked against the labor rules before it is published; this
 * is that check for the Publish week button and for a single shift's Publish.
 *
 * It warns and asks, it does not block: a finding can be a premium the business
 * accepts, a consent on file the app does not know about, or a rule the manager
 * reads differently. The manager decides with the count in front of them.
 * Shifts that could not be checked (no stored location for them) are counted
 * too, so "no violations" never stands for "not checked".
 */
import { evaluateCompliance, type ComplianceResult, type ComplianceShift } from '@/hooks/useCompliance';
import { addDaysToKey, weekdayOfKey } from '@/utils/dateKeys';
import type { BusinessLocation } from '@/utils/locationValidation';

export type PublishCheck = {
  /** Labor-rule violations among the findings considered. */
  violations: number;
  /** Shifts about to be published that the rules could not be checked for. */
  unchecked: number;
};

/** The shifts dated in the week that starts on `weekStart`. */
export const shiftsInWeek = <T extends { date: string }>(shifts: readonly T[], weekStart: string, days = 7): T[] => {
  const last = addDaysToKey(weekStart, days - 1);
  return shifts.filter((s) => s.date >= weekStart && s.date <= last);
};

/**
 * The check for publishing `ids` of the week `compliance` was computed for:
 * every violation of that week counts (publishing the drafts makes the whole
 * week the one staff work), and every shift in `ids` that was not checked.
 */
export const weekPublishCheck = (compliance: ComplianceResult, ids: readonly string[]): PublishCheck => {
  if (compliance.status !== 'ready') return { violations: 0, unchecked: ids.length };
  const unlinked = new Set(compliance.unlinkedShiftIds);
  return {
    violations: compliance.byVerdict.violation.length,
    unchecked: ids.filter((id) => unlinked.has(id)).length,
  };
};

/** Sunday of the week `key` falls in (the roster calendar's weeks run Sunday to Saturday). */
export const calendarWeekStart = (key: string): string => addDaysToKey(key, -weekdayOfKey(key));

/** The check for publishing one shift: the violations that involve it, in its calendar week. */
export const shiftPublishCheck = (
  shift: ComplianceShift,
  allShifts: readonly ComplianceShift[],
  locations: readonly BusinessLocation[],
  locationsLoaded: boolean,
): PublishCheck => {
  const result = evaluateCompliance({ shifts: allShifts, locations, locationsLoaded, weekStart: calendarWeekStart(shift.date) });
  if (result.status !== 'ready' || result.unlinkedShiftIds.includes(shift.id)) return { violations: 0, unchecked: 1 };
  return { violations: result.byVerdict.violation.filter((f) => f.shiftIds.includes(shift.id)).length, unchecked: 0 };
};

export const needsConfirm = (check: PublishCheck): boolean => check.violations > 0 || check.unchecked > 0;

/** The question shown before publishing anyway, in the user's language. */
export const publishCheckMessage = (check: PublishCheck, t: (key: string, params?: Record<string, string>) => string): string =>
  [
    check.violations > 0 ? t('weekActions.confirm.violations', { n: String(check.violations) }) : '',
    check.unchecked > 0 ? t('weekActions.confirm.unchecked', { n: String(check.unchecked) }) : '',
    t('weekActions.confirm.question'),
  ]
    .filter(Boolean)
    .join(' ');
