/**
 * Overtime caps for auto-assign (CHG-127): Mexico (LFT 66: at most 4 h a day, on at most
 * 4 days a week, and a weekly cap of 9 h in 2026-2027 rising to 12 h in 2030) and Brazil
 * (CLT 59: at most 2 h a day).
 *
 * The arithmetic follows the labor engine (services/labor/engine.ts), which the compliance
 * panel runs, so that auto-assign and the panel agree:
 * - shifts closer than the merge gap form one working day (a duty), dated by its first shift;
 * - a day's hours are the counted hours of its duties (Brazil counts a night hour as 52.5
 *   minutes), and the part above the day's ordinary limit is overtime. Mexico's limit depends
 *   on the kind of shift (day 8 h, night 7 h, mixed 7.5 h); with several duties on one day,
 *   the strictest applies;
 * - a week's overtime is the days' overtime plus the ordinary hours above the weekly limit,
 *   and a week across a change of a limit uses the stricter value.
 *
 * Pure and serializable: the limits travel to the optimizer's Web Worker as plain data.
 * Only types are imported from the assigner, so there is no import cycle at run time.
 */
import type { Interval, Timeline } from '@/services/shiftAssigner';
import { addDaysToKey, weekdayOfKey } from '@/utils/dateKeys';
import { subtractBreaks } from '@/utils/shiftBreak';

export type ShiftKind = 'day' | 'night' | 'mixed';

/** A number, or dated values `{ from, value }` oldest first (the first holds before its date). */
export type DatedHours = number | readonly { from: string; value: number }[];

export type OvertimeLimits = {
  /**
   * Ordinary hours in one day; the rest is overtime. Mexico's depend on the kind of shift.
   * Dated hours are resolved on each working day's own date (Brazil: 8.4 h from 2026-12-16,
   * so a run across the change uses each day's value).
   */
  dailyOrdinary: DatedHours | Readonly<Record<ShiftKind, number>>;
  /** How a shift's kind is found (Mexico, LFT 60): its hours inside the night window. */
  classification?: { night: readonly [string, string]; mixedIfNightHoursLt: number };
  /** Brazil (CLT 73 §1): an hour inside this window counts as `minutes` minutes. */
  nightHour?: { window: readonly [string, string]; minutes: number };
  /** Overtime hours allowed in one day. */
  dailyMax?: number;
  /** Days with overtime allowed in one week. */
  daysPerWeekMax?: number;
  /** Ordinary hours in one week; hours above it are overtime too. */
  weeklyOrdinary?: DatedHours;
  /** Overtime hours allowed in one week. */
  weeklyMax?: DatedHours;
  /** Shifts with a shorter gap are one working day (the engine's split-shift gap). */
  mergeGapHours: number;
  /** A merged working day spans at most this many hours (the engine's cap on merging); none when absent. */
  maxDutySpanHours?: number;
};

/** The engine compares hours with this tolerance. */
const EPS = 1e-9;
const H = 60;

/** The value of dated hours on one day. */
export const hoursOn = (rule: DatedHours, day: string): number =>
  typeof rule === 'number' ? rule : rule.reduce((value, step) => (step.from <= day ? step.value : value), rule[0]?.value ?? 0);

/** A weekly limit for the ISO week starting `weekStart`: the stricter of its first and last day. */
export const weeklyLimit = (rule: DatedHours, weekStart: string): number =>
  Math.min(hoursOn(rule, weekStart), hoursOn(rule, addDaysToKey(weekStart, 6)));

const isoWeekStart = (date: string): string => addDaysToKey(date, -((weekdayOfKey(date) + 6) % 7));

const clock = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * H + m;
};

/** Minutes of `work` inside the local daily window, on each local day the work can touch. */
export const minutesInWindow = (work: Interval, window: readonly [string, string], date: string, at: Timeline): number => {
  const from = clock(window[0]);
  let to = clock(window[1]);
  if (to <= from) to += 24 * H;
  let total = 0;
  for (let i = -1; i <= 2; i++) {
    const day = addDaysToKey(date, i);
    total += Math.max(0, Math.min(work.end, at(day, to)) - Math.max(work.start, at(day, from)));
  }
  return total;
};

/** One working day: shifts merged as the engine merges them. */
export type Duty = { date: string; start: number; end: number; work: Interval[] };

/** A shift as the overtime check reads it: its interval, start date and unpaid breaks. */
export type DutyShift = Interval & { date: string; breaks?: readonly Interval[] };

/**
 * Groups a worker's shifts into duties, as the engine's buildDuties does: merging looks
 * at the gaps between shifts, and the work of each shift is its span minus its unpaid
 * breaks (CHG-128).
 */
export const buildDuties = (entries: readonly DutyShift[], limits: OvertimeLimits): Duty[] => {
  const sorted = [...entries].sort((a, b) => a.start - b.start);
  const duties: Duty[] = [];
  for (const e of sorted) {
    const last = duties[duties.length - 1];
    const work = subtractBreaks(e, e.breaks);
    if (last && e.start - last.end < limits.mergeGapHours * H && Math.max(last.end, e.end) - last.start <= (limits.maxDutySpanHours ?? Infinity) * H) {
      last.end = Math.max(last.end, e.end);
      last.work.push(...work);
      continue;
    }
    duties.push({ date: e.date, start: e.start, end: e.end, work });
  }
  return duties;
};

const workedMinutes = (d: Duty): number => d.work.reduce((n, w) => n + w.end - w.start, 0);

/** Minutes that count toward the limits (Brazil's night hour is shorter). */
export const countedMinutes = (d: Duty, limits: OvertimeLimits, at: Timeline): number => {
  const worked = workedMinutes(d);
  const n = limits.nightHour;
  if (!n) return worked;
  const night = d.work.reduce((sum, w) => sum + minutesInWindow(w, n.window, d.date, at), 0);
  return worked - night + (night * H) / n.minutes;
};

/** The engine's classifyShift. */
export const dutyKind = (d: Duty, limits: OvertimeLimits, at: Timeline): ShiftKind => {
  const c = limits.classification;
  if (!c) return 'day';
  const night = d.work.reduce((sum, w) => sum + minutesInWindow(w, c.night, d.date, at), 0) / H;
  if (night <= EPS) return 'day';
  if (night >= workedMinutes(d) / H - EPS) return 'night';
  return night < c.mixedIfNightHoursLt ? 'mixed' : 'night';
};

const isKindLimits = (v: OvertimeLimits['dailyOrdinary']): v is Readonly<Record<ShiftKind, number>> =>
  typeof v === 'object' && !Array.isArray(v);

/** The ordinary limit, in hours, for a shift of this kind on the working day `date`. */
export const ordinaryFor = (limits: OvertimeLimits, kind: ShiftKind, date: string): number =>
  isKindLimits(limits.dailyOrdinary) ? limits.dailyOrdinary[kind] : hoursOn(limits.dailyOrdinary as DatedHours, date);

/** The most lenient ordinary limit on `date`, in hours: a day with no shift of a stricter kind. */
export const loosestOrdinary = (limits: OvertimeLimits, date: string): number =>
  isKindLimits(limits.dailyOrdinary) ? Math.max(...Object.values(limits.dailyOrdinary)) : hoursOn(limits.dailyOrdinary as DatedHours, date);

export type DayLoad = { hours: number; limit: number; overtime: number };
export type WeekLoad = { overtimeDays: number; overtime: number };
export type OvertimeLoads = { days: Map<string, DayLoad>; weeks: Map<string, WeekLoad> };

/** Hours, ordinary limit and overtime of each day, and overtime of each week. */
export const overtimeLoads = (entries: readonly DutyShift[], limits: OvertimeLimits, at: Timeline): OvertimeLoads => {
  const days = new Map<string, DayLoad>();
  for (const d of buildDuties(entries, limits)) {
    const prev = days.get(d.date);
    const hours = (prev?.hours ?? 0) + countedMinutes(d, limits, at) / H;
    const limit = Math.min(prev?.limit ?? Infinity, ordinaryFor(limits, dutyKind(d, limits, at), d.date));
    days.set(d.date, { hours, limit, overtime: 0 });
  }
  const weeks = new Map<string, WeekLoad & { ordinary: number }>();
  for (const [date, day] of days) {
    day.overtime = day.hours - day.limit > EPS ? day.hours - day.limit : 0;
    const key = isoWeekStart(date);
    const w = weeks.get(key) ?? { overtimeDays: 0, overtime: 0, ordinary: 0 };
    w.ordinary += day.hours - day.overtime;
    w.overtime += day.overtime;
    if (day.overtime > EPS) w.overtimeDays += 1;
    weeks.set(key, w);
  }
  for (const [key, w] of weeks) {
    if (limits.weeklyOrdinary === undefined) continue;
    const excess = w.ordinary - weeklyLimit(limits.weeklyOrdinary, key);
    if (excess > EPS) w.overtime += excess;
  }
  return { days, weeks };
};

/** A measure that goes over its limit, or further over a limit it was already over. */
const worse = (after: number, before: number, limit: number): boolean => after > limit + EPS && after > before + EPS;

/**
 * True when adding `added` to the worker's shifts `mine` breaks an overtime cap: it takes a
 * day or week over a cap, or further over a cap the existing roster already broke (a week
 * that was already over never blocks shifts that add no overtime to it).
 */
export const breaksOvertimeCap = (mine: readonly DutyShift[], added: DutyShift, limits: OvertimeLimits, at: Timeline): boolean => {
  const before = overtimeLoads(mine, limits, at);
  const after = overtimeLoads([...mine, added], limits, at);
  for (const [date, day] of after.days) {
    if (limits.dailyMax !== undefined && worse(day.overtime, before.days.get(date)?.overtime ?? 0, limits.dailyMax)) return true;
  }
  for (const [key, week] of after.weeks) {
    const was = before.weeks.get(key);
    if (limits.daysPerWeekMax !== undefined && worse(week.overtimeDays, was?.overtimeDays ?? 0, limits.daysPerWeekMax)) return true;
    if (limits.weeklyMax !== undefined && worse(week.overtime, was?.overtime ?? 0, weeklyLimit(limits.weeklyMax, key))) return true;
  }
  return false;
};
