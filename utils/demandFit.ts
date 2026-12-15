/**
 * How the visible roster week fits the stored demand (CHG-142): people above
 * and below the demand per date and role, and the hours the people above it
 * are scheduled for.
 *
 * Workforce-management tools measure over- and under-staffing per interval
 * (scheduled minus required, times the interval's length). Horario's demand
 * is one headcount per date and role, so the interval here is the day:
 *   above(date, role) = max(0, people on the roster − required)
 *   below(date, role) = max(0, required − people on the roster)
 * Hours above demand are the hours of the shortest `above` shifts of that date
 * and role, so the figure is the least the week could save by removing the
 * extra people; it never claims a saving that depends on which person goes.
 *
 * Counted like the labor cost beside it: every roster row of the week, draft
 * or published (the gaps rule on Home counts published rows only, because a
 * draft has not been told to anyone; this line is for planning the week).
 * Only stored demand overrides count, as everywhere else. Rows on a date and
 * role with no stored demand are counted apart (`withoutDemand`), never as
 * extra people.
 */
import { addDaysToKey } from '@/utils/dateKeys';
import type { ShiftTemplate } from '@/utils/schedulerMetrics';
import { workedWallMinutes } from '@/utils/shiftBreak';

export type FitTarget = { date: string; role: string; required: number; source?: string };
export type FitShift = { date: string; templateId: string };

export type DemandFit = {
  /** Date and role pairs of the week with stored demand. */
  slots: number;
  /** People above demand, summed over the week's slots. */
  peopleAbove: number;
  /** Worked hours of those people (the shortest shifts of each slot). */
  hoursAbove: number;
  /** Positions of the stored demand nobody fills. */
  peopleBelow: number;
  /** Roster rows of the week on a date and role without stored demand. */
  withoutDemand: number;
};

const key = (date: string, role: string) => `${date}::${role}`;

export function weekDemandFit(
  targets: readonly FitTarget[],
  shifts: readonly FitShift[],
  templates: readonly ShiftTemplate[],
  weekStart: string,
): DemandFit {
  const weekEnd = addDaysToKey(weekStart, 6);
  const inWeek = (date: string) => date >= weekStart && date <= weekEnd;
  const required = new Map<string, number>();
  for (const target of targets) {
    if (target.source !== undefined && target.source !== 'override') continue;
    if (!inWeek(target.date)) continue;
    const k = key(target.date, target.role);
    // One stored override per date and role; if two arrive, the larger demand counts.
    required.set(k, Math.max(required.get(k) ?? 0, target.required));
  }

  const templateById = new Map(templates.map((t) => [t.id, t]));
  const minutesBySlot = new Map<string, number[]>();
  let withoutDemand = 0;
  for (const shift of shifts) {
    if (!inWeek(shift.date)) continue;
    const template = templateById.get(shift.templateId);
    if (!template) continue;
    const k = key(shift.date, template.role);
    if (!required.has(k)) {
      withoutDemand += 1;
      continue;
    }
    const list = minutesBySlot.get(k) ?? [];
    list.push(workedWallMinutes(template));
    minutesBySlot.set(k, list);
  }

  let peopleAbove = 0;
  let minutesAbove = 0;
  let peopleBelow = 0;
  for (const [k, need] of required) {
    const minutes = (minutesBySlot.get(k) ?? []).sort((a, b) => a - b);
    const extra = Math.max(0, minutes.length - need);
    peopleAbove += extra;
    peopleBelow += Math.max(0, need - minutes.length);
    minutesAbove += minutes.slice(0, extra).reduce((sum, m) => sum + m, 0);
  }

  return { slots: required.size, peopleAbove, hoursAbove: minutesAbove / 60, peopleBelow, withoutDemand };
}
