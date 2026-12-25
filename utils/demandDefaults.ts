/**
 * What the Demand step's forms start with (CHG-161, UX walkthrough 2026-12-20:
 * a café in Lima opened on role "Support", notes "Baseline targets without
 * history" and a Saturday). Every default comes from what the manager stored;
 * with nothing stored the field is empty and its placeholder shows an example.
 */
import type { DemandForecast } from '@/services/demandForecast';
import { defaultPlanningWeek, formDateForWeek } from '@/utils/planningWeek';

type Role = { role: string };

/** Same role whatever the case or outer spaces, as the stored demand is matched. */
const sameRole = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The first shift template's role (what the week needs), else the first person's, else none. */
export const defaultDemandRole = (templates: readonly Role[], workers: readonly Role[]): string =>
  templates[0]?.role ?? workers[0]?.role ?? '';

/**
 * People a day the shift templates already plan for a role: the sum of their
 * coverage, '' when no template has the role. It is the number auto-assign
 * fills, so demand and templates start out agreeing.
 */
export const peoplePerDay = (role: string, templates: readonly (Role & { coverage: number })[]): string => {
  const total = templates.filter((tpl) => sameRole(tpl.role, role)).reduce((sum, tpl) => sum + tpl.coverage, 0);
  return total > 0 ? String(total) : '';
};

/** First day of the week the roster step opens on (its Monday, or today once it has started). */
export const demandStartDate = (today: string, roster: readonly { date: string; status: string }[]): string =>
  formDateForWeek(defaultPlanningWeek(today, roster), today);

/** The stored or forecast demand for this date and role, if any. */
export const targetFor = (
  targets: readonly DemandForecast[],
  date: string,
  role: string,
): DemandForecast | undefined =>
  date.trim() && role.trim()
    ? targets.find((target) => target.date === date.trim() && sameRole(target.role, role))
    : undefined;
