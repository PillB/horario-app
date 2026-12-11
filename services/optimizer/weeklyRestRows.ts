/**
 * Weekly-rest rows of the assignment model (CHG-125), one worker at a time.
 *
 * Both rules keep what the greedy's `checkEligibility` keeps: a week that has its rest with
 * the existing roster alone must still have it with the chosen shifts; a week that already
 * lacks it is left alone.
 *
 * Weekly rest hours (`weeklyRestHours` = H, week window [a, b)):
 *   The week has its rest exactly when some window [t, t + H) with a − H < t < b holds no
 *   work (a long enough gap that overlaps the week contains such a window, and the gap that
 *   contains such a window is long enough and overlaps the week). A maximal gap starts at the
 *   end of a shift or at −∞, so it is enough to try t in
 *     T = {a − H + 1} ∪ {shift ends in (a − H + 1, b)}   (whole minutes).
 *   With r[t] ∈ {0,1} for each t whose window the existing roster leaves free:
 *     Σ_t r[t] ≥ 1,   and for each t:  Σ_{c meets [t, t+H)} x[c] + n_t · r[t] ≤ n_t,
 *   where n_t is the number of candidates that meet the window.
 *
 * Whole days off (`weeklyRestDays` = D): with z[d] ∈ {0,1} for each day of the week that no
 * existing shift touches and some candidate does,
 *     x[c] ≤ z[d] for each candidate c touching d,   Σ_d z[d] ≤ free days − D.
 *
 * Rows that can never bind are left out.
 */
import {
  datesTouched,
  getWeekBounds,
  hasRestInWindow,
  restDaysRequired,
  type Entry,
  type LaborConstraints,
  type Timeline,
  type WeeklyRestDays,
} from '@/services/shiftAssigner';
import { addDaysToKey } from '@/utils/dateKeys';

/** One candidate of the worker: its column name, slot start date and absolute span. */
/** A candidate shift: its interval and, for the overtime rows, its unpaid breaks (CHG-128). */
export type RestCandidate = { name: string; date: string; start: number; end: number; breaks?: { start: number; end: number }[] };

export type RestRows = {
  rows: { name: string; terms: [number, string][]; sense: '<=' | '>='; rhs: number }[];
  /** Binary columns these rows add. */
  binaries: string[];
};

const weekOf = (date: string): string => getWeekBounds(date).weekStart;

function restHourRows(prefix: string, cs: RestCandidate[], fixed: Entry[], need: number, at: Timeline, out: RestRows): void {
  const sortedFixed = [...fixed].sort((a, b) => a.start - b.start);
  // The candidates' own weeks, and the weeks next to them that hold existing shifts.
  const fixedWeeks = new Set(fixed.map((e) => weekOf(e.date)));
  const weeks = new Set<string>();
  for (const c of cs) {
    const own = weekOf(c.date);
    weeks.add(own);
    for (const near of [addDaysToKey(own, -7), addDaysToKey(own, 7)]) if (fixedWeeks.has(near)) weeks.add(near);
  }
  for (const key of [...weeks].sort()) {
    const a = at(key, 0);
    const b = at(addDaysToKey(key, 7), 0);
    if (!hasRestInWindow(sortedFixed, a, b, need)) continue;
    const first = a - need + 1;
    const starts = new Set([first]);
    for (const e of [...fixed, ...cs]) if (e.end > first && e.end < b) starts.add(e.end);
    const options: { t: number; meets: RestCandidate[] }[] = [];
    let alwaysFree = false;
    for (const t of [...starts].sort((x, y) => x - y)) {
      if (fixed.some((e) => e.start < t + need && e.end > t)) continue;
      const meets = cs.filter((c) => c.start < t + need && c.end > t);
      if (meets.length === 0) { alwaysFree = true; break; }
      options.push({ t, meets });
    }
    if (alwaysFree || options.length === 0) continue;
    const names = options.map((_, oi) => `${prefix}h${key.replace(/-/g, '')}_${oi}`);
    out.binaries.push(...names);
    out.rows.push({ name: `${prefix}hw${key.replace(/-/g, '')}`, terms: names.map((n) => [1, n]), sense: '>=', rhs: 1 });
    options.forEach(({ meets }, oi) => {
      out.rows.push({
        name: `${names[oi]}c`,
        terms: [...meets.map((c): [number, string] => [1, c.name]), [meets.length, names[oi]]],
        sense: '<=',
        rhs: meets.length,
      });
    });
  }
}

function restDayRows(prefix: string, cs: RestCandidate[], fixed: Entry[], rule: WeeklyRestDays, at: Timeline, out: RestRows): void {
  const worked = new Set(fixed.flatMap((e) => datesTouched(e.date, e, at)));
  const touching = new Map<string, string[]>(); // day → candidate columns that touch it
  for (const c of cs) {
    for (const day of datesTouched(c.date, c, at)) {
      if (!worked.has(day)) touching.set(day, [...(touching.get(day) ?? []), c.name]);
    }
  }
  const byWeek = new Map<string, string[]>();
  for (const day of touching.keys()) byWeek.set(weekOf(day), [...(byWeek.get(weekOf(day)) ?? []), day]);
  for (const [key, open] of [...byWeek].sort()) {
    const free = [0, 1, 2, 3, 4, 5, 6].filter((i) => !worked.has(addDaysToKey(key, i))).length;
    const room = free - restDaysRequired(rule, key);
    if (room < 0 || open.length <= room) continue;
    const zs = open.sort().map((day) => `${prefix}d${day.replace(/-/g, '')}`);
    out.binaries.push(...zs);
    open.forEach((day, i) => {
      for (const x of touching.get(day) ?? []) out.rows.push({ name: `${zs[i]}_${x}`, terms: [[1, x], [-1, zs[i]]], sense: '<=', rhs: 0 });
    });
    out.rows.push({ name: `${prefix}dw${key.replace(/-/g, '')}`, terms: zs.map((z) => [1, z]), sense: '<=', rhs: room });
  }
}

/** Weekly-rest rows for one worker; `prefix` keeps their column and row names unique. */
export function weeklyRestRows(
  prefix: string, cs: RestCandidate[], fixed: Entry[], constraints: LaborConstraints | undefined, at: Timeline,
): RestRows {
  const out: RestRows = { rows: [], binaries: [] };
  if (cs.length === 0 || !constraints) return out;
  if (constraints.weeklyRestHours !== undefined) restHourRows(prefix, cs, fixed, constraints.weeklyRestHours * 60, at, out);
  if (constraints.weeklyRestDays !== undefined) restDayRows(prefix, cs, fixed, constraints.weeklyRestDays, at, out);
  return out;
}
