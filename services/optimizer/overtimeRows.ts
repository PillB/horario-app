/**
 * Overtime rows of the assignment model (CHG-127), one worker at a time. They keep what the
 * greedy's `checkEligibility` keeps (services/overtimeLimits.ts): a day or week may not go
 * over a cap, or further over a cap the existing roster already broke.
 *
 * Units are minutes. For a candidate c starting on day d: m[c] is its counted minutes (Brazil
 * counts night hours as 52.5 minutes) and r[c] how far its kind lowers the day's ordinary limit
 * (Mexico: a night shift's limit is 7 h, not 8 h). With E[d] the existing roster's counted
 * minutes on d and L[d] its limit (8 h when it has none that day), the day's overtime is
 *   OT[d] = max(0, E[d] + Σ m[c]·x[c] − (L[d] − Σ r[c]·x[c])).
 * Taking Σ r[c]·x[c] for the strictest kind is exact with one shift a day and stricter with two
 * shifts of different kinds; the greedy re-check then keeps what is legal (stated in CHG-127).
 *
 * Daily cap D:          Σ (m + r)·x ≤ L[d] + D − E[d]
 * Days with overtime N: y[d] ∈ {0,1} for each day the existing roster leaves without overtime:
 *                       Σ (m + r)·x − M[d]·y[d] ≤ L[d] − E[d],   Σ_d y[d] ≤ max(N − F, 0),
 *                       F being the week's days the existing roster already puts in overtime.
 * Weekly cap C:         o[d] ≥ 0 and e ≥ 0 continuous, with
 *                       o[d] − Σ (m + r)·x ≥ E[d] − L[d]
 *                       e + Σ_d o[d] − Σ m·x ≥ Σ_d E[d] + (ordinary minutes of the other days) − W
 *                       Σ_d o[d] + e ≤ max(C, existing week overtime) − (overtime of the other days),
 *                       W being the weekly ordinary limit. The least Σ o + e that these rows allow
 *                       is max(Σ OT[d], total − W), the engine's week overtime, so the cap is exact.
 * Across midnight:      the engine merges shifts less than the merge gap apart into one duty dated by
 *                       the first, which the rows above (one date each) do not see. For each such pair
 *                       a, b on different dates, x[a] + x[b] ≤ 1 when taking both breaks a cap that
 *                       neither breaks alone (checked by the greedy's own breaksOvertimeCap). Pairs only:
 *                       three or more merged candidates, and a merged pair that stays under the daily cap
 *                       but adds to the week, are left to the re-check, which then marks the run as not
 *                       optimal (CHG-127 review).
 */
import type { Entry, LaborConstraints, Timeline } from '@/services/shiftAssigner';
import {
  breaksOvertimeCap,
  countedMinutes,
  dutyKind,
  ordinaryFor,
  overtimeLoads,
  weeklyLimit,
  type OvertimeLimits,
} from '@/services/overtimeLimits';
import { addDaysToKey, weekdayOfKey } from '@/utils/dateKeys';
import type { RestCandidate, RestRows } from './weeklyRestRows';
import { subtractBreaks } from '@/utils/shiftBreak';

const H = 60;
const EPS = 1e-9;

const weekOf = (date: string): string => addDaysToKey(date, -((weekdayOfKey(date) + 6) % 7));
const tag = (date: string): string => date.replace(/-/g, '');

type Priced = RestCandidate & { minutes: number; lowers: number };

/** The most lenient ordinary limit, in hours: a day with no existing shift starts from it. */
const loosest = (limits: OvertimeLimits): number =>
  typeof limits.dailyOrdinary === 'number' ? limits.dailyOrdinary : Math.max(...Object.values(limits.dailyOrdinary));

type Day = { date: string; cs: Priced[]; existing: number; limit: number; fixedOvertime: number };

function days(cs: RestCandidate[], fixed: Entry[], limits: OvertimeLimits, at: Timeline): { byWeek: Map<string, Day[]>; loads: ReturnType<typeof overtimeLoads> } {
  const loads = overtimeLoads(fixed, limits, at);
  const byDate = new Map<string, Day>();
  for (const c of cs) {
    const fixedDay = loads.days.get(c.date);
    const limit = (fixedDay?.limit ?? loosest(limits)) * H;
    const duty = { date: c.date, start: c.start, end: c.end, work: subtractBreaks(c, c.breaks) };
    const lowers = Math.max(0, limit - ordinaryFor(limits, dutyKind(duty, limits, at)) * H);
    const day = byDate.get(c.date) ?? { date: c.date, cs: [], existing: (fixedDay?.hours ?? 0) * H, limit, fixedOvertime: (fixedDay?.overtime ?? 0) * H };
    day.cs.push({ ...c, minutes: countedMinutes(duty, limits, at), lowers });
    byDate.set(c.date, day);
  }
  const byWeek = new Map<string, Day[]>();
  for (const day of [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))) {
    byWeek.set(weekOf(day.date), [...(byWeek.get(weekOf(day.date)) ?? []), day]);
  }
  return { byWeek, loads };
}

const load = (c: Priced): [number, string] => [c.minutes + c.lowers, c.name];

function dailyCapRows(prefix: string, ds: Day[], cap: number, out: RestRows): void {
  for (const d of ds) {
    const rhs = Math.max(0, d.limit + cap * H - d.existing);
    if (d.cs.reduce((n, c) => n + c.minutes + c.lowers, 0) <= rhs + EPS) continue;
    out.rows.push({ name: `${prefix}od${tag(d.date)}`, terms: d.cs.map(load), sense: '<=', rhs });
  }
}

function overtimeDayRows(prefix: string, week: string, ds: Day[], fixedDays: number, cap: number, out: RestRows): void {
  const ys: string[] = [];
  const rows: RestRows['rows'] = [];
  for (const d of ds) {
    if (d.fixedOvertime > EPS) continue;
    const most = d.cs.reduce((n, c) => n + c.minutes + c.lowers, 0) + d.existing - d.limit;
    if (most <= EPS) continue;
    const y = `${prefix}oy${tag(d.date)}`;
    ys.push(y);
    rows.push({ name: `${y}c`, terms: [...d.cs.map(load), [-most, y]], sense: '<=', rhs: d.limit - d.existing });
  }
  const room = Math.max(cap - fixedDays, 0);
  if (ys.length <= room) return;
  out.binaries.push(...ys);
  out.rows.push(...rows, { name: `${prefix}ow${tag(week)}`, terms: ys.map((y) => [1, y]), sense: '<=', rhs: room });
}

function weeklyCapRows(prefix: string, week: string, ds: Day[], loads: ReturnType<typeof overtimeLoads>, limits: OvertimeLimits, out: RestRows): void {
  const own = new Set(ds.map((d) => d.date));
  let otherOvertime = 0;
  let otherOrdinary = 0;
  for (const [date, day] of loads.days) {
    if (weekOf(date) !== week || own.has(date)) continue;
    otherOvertime += day.overtime * H;
    otherOrdinary += (day.hours - day.overtime) * H;
  }
  const cap = Math.max(weeklyLimit(limits.weeklyMax!, week) * H, (loads.weeks.get(week)?.overtime ?? 0) * H);
  const os = ds.map((d) => `${prefix}oo${tag(d.date)}`);
  ds.forEach((d, i) => {
    out.rows.push({ name: `${os[i]}c`, terms: [[1, os[i]], ...d.cs.map((c): [number, string] => [-(c.minutes + c.lowers), c.name])], sense: '>=', rhs: d.existing - d.limit });
  });
  const total: [number, string][] = os.map((o) => [1, o]);
  if (limits.weeklyOrdinary !== undefined) {
    const e = `${prefix}oe${tag(week)}`;
    const existing = ds.reduce((n, d) => n + d.existing, 0);
    out.rows.push({
      name: `${e}c`,
      terms: [[1, e], ...os.map((o): [number, string] => [1, o]), ...ds.flatMap((d) => d.cs.map((c): [number, string] => [-c.minutes, c.name]))],
      sense: '>=',
      rhs: existing + otherOrdinary - weeklyLimit(limits.weeklyOrdinary, week) * H,
    });
    total.push([1, e]);
  }
  out.rows.push({ name: `${prefix}oc${tag(week)}`, terms: total, sense: '<=', rhs: cap - otherOvertime });
}

/** Pairs of candidates on different dates that the engine would merge and that break a cap together. */
function mergedPairRows(prefix: string, cs: RestCandidate[], fixed: Entry[], limits: OvertimeLimits, at: Timeline, out: RestRows): void {
  const gap = limits.mergeGapHours * H;
  const sorted = [...cs].sort((a, b) => a.start - b.start);
  sorted.forEach((a, i) => {
    for (const b of sorted.slice(i + 1)) {
      if (b.start >= a.end + gap) break;
      if (b.date === a.date || b.start < a.end) continue;
      if (!breaksOvertimeCap([...fixed, a], b, limits, at)) continue;
      out.rows.push({ name: `${prefix}om${out.rows.length}`, terms: [[1, a.name], [1, b.name]], sense: '<=', rhs: 1 });
    }
  });
}

/** Overtime rows for one worker; `prefix` keeps their column and row names unique. */
export function overtimeRows(prefix: string, cs: RestCandidate[], fixed: Entry[], constraints: LaborConstraints | undefined, at: Timeline): RestRows {
  const out: RestRows = { rows: [], binaries: [] };
  const limits = constraints?.overtime;
  if (cs.length === 0 || !limits) return out;
  const { byWeek, loads } = days(cs, fixed, limits, at);
  for (const [week, ds] of byWeek) {
    if (limits.dailyMax !== undefined) dailyCapRows(prefix, ds, limits.dailyMax, out);
    if (limits.daysPerWeekMax !== undefined) {
      overtimeDayRows(prefix, week, ds, loads.weeks.get(week)?.overtimeDays ?? 0, limits.daysPerWeekMax, out);
    }
    if (limits.weeklyMax !== undefined) weeklyCapRows(prefix, week, ds, loads, limits, out);
  }
  mergedPairRows(prefix, cs, fixed, limits, at, out);
  return out;
}
