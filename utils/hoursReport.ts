/**
 * Hours report (CHG-111): per person, for a period of business-local dates,
 * the hours planned on published shifts, the hours clocked, the difference and
 * the late arrivals. Pure: the hook loads, this counts.
 *
 * Definitions (stated, so the numbers can be checked by hand):
 * - Planned: every Published shift dated in the period, as elapsed time in its
 *   location's zone (zonedShiftSpan: an end at or before the start is the next
 *   day; a DST night is 7 or 9 h, not 8).
 * - Clocked: every closed entry whose clock in falls on a date of the period in
 *   its zone (the zone of the shift it was clocked against, else the account's).
 *   Elapsed time between clock in and clock out. An entry still open is not
 *   counted; it is reported as open.
 * - Late: a shift dated in the period (any status) whose first entry clocked in
 *   more than `lateGraceMinutes` after the shift's start. Entries without a
 *   shift are never late. Peru's DS 004-2006-TR (art. 3) makes the employer
 *   post any tolerance; there is no legal default, so the grace is a parameter.
 * - Difference: clocked minus planned (negative = fewer hours than planned).
 * - The plan of a shift someone clocked in against is the one stored on its
 *   first entry at the clock in (start, end, zone; 20261130000120), not the
 *   template as it is today: editing a template later must not rewrite the
 *   planned hours and late arrivals of work already done. Shifts without an
 *   entry, and entries from before that migration without a plan, use the
 *   template's current times.
 */
import { localDateTime } from '@/utils/attendanceTime';
import { isoWeekStart } from '@/utils/autoAssignSettings';
import { addDaysToKey, daysBetweenKeys, isDateKey } from '@/utils/dateKeys';
import { wallClockAt, zonedShiftSpan } from '@/utils/zonedTime';

export type HoursShift = {
  id: string;
  workerId: string;
  date: string;
  status: 'Draft' | 'Published';
  startTime: string;
  endTime: string;
  /** IANA zone of the shift's location. */
  timeZone: string;
  /** The template's name, for the entries file. */
  name?: string;
};

export type HoursEntry = {
  id: string;
  workerId: string;
  rosterId: string | null;
  clockIn: string;
  clockOut: string | null;
  /** Set when a manager corrected the times. */
  correctedAt?: string | null;
  /** The shift's plan when this entry clocked in against it; null / absent = not known. */
  planned?: { startTime: string; endTime: string; timeZone: string } | null;
};

export type HoursWorker = { id: string; name: string; former: boolean };

export type HoursReportInput = {
  from: string;
  to: string;
  /** Every shift the entries may point at (any status, any date); planned hours use the period's published ones. */
  shifts: readonly HoursShift[];
  entries: readonly HoursEntry[];
  workers: readonly HoursWorker[];
  /** Zone of an entry without a (known) shift: the account's. */
  defaultTimeZone: string;
  lateGraceMinutes: number;
};

export type HoursTotals = {
  plannedMinutes: number;
  clockedMinutes: number;
  /** clockedMinutes − plannedMinutes. */
  differenceMinutes: number;
  lateArrivals: number;
  openEntries: number;
};

export type HoursReportRow = HoursTotals & { workerId: string; name: string; former: boolean };

export type HoursReport = { rows: HoursReportRow[]; totals: HoursTotals };

const MS_PER_MINUTE = 60_000;

const emptyTotals = (): HoursTotals => ({ plannedMinutes: 0, clockedMinutes: 0, differenceMinutes: 0, lateArrivals: 0, openEntries: 0 });

const inPeriod = (date: string, from: string, to: string) => date >= from && date <= to;

/** Minutes of a shift, or null when its times cannot be read (a damaged row is left out, not counted as 0). */
const shiftSpan = (shift: HoursShift): { start: number; end: number } | null => {
  try {
    return zonedShiftSpan(shift.date, shift.startTime, shift.endTime, shift.timeZone);
  } catch {
    return null;
  }
};

/** The earliest entry of each shift that has entries. */
const firstEntryByShift = (entries: readonly HoursEntry[]): Map<string, { ms: number; entry: HoursEntry }> => {
  const first = new Map<string, { ms: number; entry: HoursEntry }>();
  for (const entry of entries) {
    if (!entry.rosterId) continue;
    const ms = Date.parse(entry.clockIn);
    const known = first.get(entry.rosterId);
    if (known === undefined || ms < known.ms) first.set(entry.rosterId, { ms, entry });
  }
  return first;
};

/** The shift as it was planned when the person clocked in against it (the template's times today otherwise). */
const asPlanned = (shift: HoursShift, first: { entry: HoursEntry } | undefined): HoursShift => {
  const plan = first?.entry.planned;
  return plan ? { ...shift, startTime: plan.startTime, endTime: plan.endTime, timeZone: plan.timeZone } : shift;
};

/** The zone an entry is read in: its shift's location, else the account's. */
const entryZone = (entry: HoursEntry, shiftById: ReadonlyMap<string, HoursShift>, defaultTimeZone: string): string =>
  (entry.rosterId ? shiftById.get(entry.rosterId)?.timeZone : undefined) ?? defaultTimeZone;

export function buildHoursReport(input: HoursReportInput): HoursReport {
  const { from, to, shifts, entries, workers, defaultTimeZone, lateGraceMinutes } = input;
  const byWorker = new Map<string, HoursTotals>();
  const totalsOf = (workerId: string) => {
    let totals = byWorker.get(workerId);
    if (!totals) byWorker.set(workerId, (totals = emptyTotals()));
    return totals;
  };
  const firstIn = firstEntryByShift(entries);
  const planned = shifts.map((s) => asPlanned(s, firstIn.get(s.id)));
  const shiftById = new Map(planned.map((s) => [s.id, s]));

  for (const shift of planned) {
    if (!inPeriod(shift.date, from, to)) continue;
    const span = shiftSpan(shift);
    if (!span) continue;
    if (shift.status === 'Published') totalsOf(shift.workerId).plannedMinutes += (span.end - span.start) / MS_PER_MINUTE;
    const arrived = firstIn.get(shift.id)?.ms;
    if (arrived !== undefined && arrived > span.start + lateGraceMinutes * MS_PER_MINUTE) totalsOf(shift.workerId).lateArrivals += 1;
  }

  for (const entry of entries) {
    const inMs = Date.parse(entry.clockIn);
    const date = wallClockAt(inMs, entryZone(entry, shiftById, defaultTimeZone)).dateKey;
    if (entry.clockOut === null) {
      // Still on the clock: news whenever it started, as long as it started by the period's end.
      if (date <= to) totalsOf(entry.workerId).openEntries += 1;
      continue;
    }
    if (!inPeriod(date, from, to)) continue;
    totalsOf(entry.workerId).clockedMinutes += (Date.parse(entry.clockOut) - inMs) / MS_PER_MINUTE;
  }

  const names = new Map(workers.map((w) => [w.id, w]));
  const rows: HoursReportRow[] = [...byWorker.entries()]
    .map(([workerId, totals]) => ({
      workerId,
      name: names.get(workerId)?.name ?? workerId,
      former: names.get(workerId)?.former ?? false,
      ...totals,
      differenceMinutes: totals.clockedMinutes - totals.plannedMinutes,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.workerId.localeCompare(b.workerId));

  const totals = rows.reduce((sum, row) => ({
    plannedMinutes: sum.plannedMinutes + row.plannedMinutes,
    clockedMinutes: sum.clockedMinutes + row.clockedMinutes,
    differenceMinutes: sum.differenceMinutes + row.differenceMinutes,
    lateArrivals: sum.lateArrivals + row.lateArrivals,
    openEntries: sum.openEntries + row.openEntries,
  }), emptyTotals());
  return { rows, totals };
}

/** Hours from minutes, rounded to 2 decimals (0.01 h = 36 s). */
export const minutesToHours = (minutes: number): number => Math.round((minutes / 60) * 100) / 100;

// ─── Tables for the CSV files ─────────────────────────────────────────────────

export type HoursTableLabels = {
  worker: string;
  planned: string;
  clocked: string;
  difference: string;
  late: string;
  open: string;
  total: string;
  /** The name of a former person, e.g. "Ana (former)". */
  formerName: (name: string) => string;
};

/** Header, one row per person, a total row; hours as numbers (2 decimals when written). */
export const hoursReportTable = (report: HoursReport, labels: HoursTableLabels): (string | number)[][] => {
  const line = (name: string, t: HoursTotals) => [
    name,
    minutesToHours(t.plannedMinutes),
    minutesToHours(t.clockedMinutes),
    minutesToHours(t.differenceMinutes),
    t.lateArrivals,
    t.openEntries,
  ];
  return [
    [labels.worker, labels.planned, labels.clocked, labels.difference, labels.late, labels.open],
    ...report.rows.map((row) => line(row.former ? labels.formerName(row.name) : row.name, row)),
    line(labels.total, report.totals),
  ];
};

export type EntriesTableLabels = {
  worker: string;
  date: string;
  clockIn: string;
  clockOut: string;
  hours: string;
  shift: string;
  corrected: string;
  zone: string;
  yes: string;
  no: string;
  unplanned: string;
};

/**
 * One row per entry clocked in on a date of the period (in its zone), oldest
 * first: the attendance record's date, entry and exit time (DS 004-2006-TR
 * art. 2), with the shift, whether a manager corrected it, and the zone.
 */
export const attendanceEntriesTable = (
  input: Pick<HoursReportInput, 'from' | 'to' | 'shifts' | 'entries' | 'workers' | 'defaultTimeZone'>,
  labels: EntriesTableLabels,
): (string | number)[][] => {
  const shiftById = new Map(input.shifts.map((s) => [s.id, s]));
  const names = new Map(input.workers.map((w) => [w.id, w.name]));
  const rows = input.entries
    .map((entry) => {
      const zone = entryZone(entry, shiftById, input.defaultTimeZone);
      const inMs = Date.parse(entry.clockIn);
      return { entry, zone, inMs, date: wallClockAt(inMs, zone).dateKey };
    })
    .filter((r) => inPeriod(r.date, input.from, input.to))
    .sort((a, b) => a.inMs - b.inMs || a.entry.id.localeCompare(b.entry.id));
  return [
    [labels.worker, labels.date, labels.clockIn, labels.clockOut, labels.hours, labels.shift, labels.corrected, labels.zone],
    ...rows.map(({ entry, zone, inMs, date }) => {
      const outMs = entry.clockOut === null ? null : Date.parse(entry.clockOut);
      const shift = entry.rosterId ? shiftById.get(entry.rosterId) : undefined;
      return [
        names.get(entry.workerId) ?? entry.workerId,
        date,
        localDateTime(inMs, zone),
        outMs === null ? '' : localDateTime(outMs, zone),
        outMs === null ? '' : minutesToHours((outMs - inMs) / MS_PER_MINUTE),
        entry.rosterId ? (shift?.name ?? entry.rosterId) : labels.unplanned,
        entry.correctedAt ? labels.yes : labels.no,
        zone,
      ];
    }),
  ];
};

// ─── Period ───────────────────────────────────────────────────────────────────

export const HOURS_PERIODS = ['week', 'last4', 'custom'] as const;
export type HoursPeriod = (typeof HOURS_PERIODS)[number];

/** Longest custom period (the proxy's limit for one attendance list). */
export const HOURS_MAX_DAYS = 400;

/**
 * This ISO week (Monday to Sunday), the 28 days up to today, or the typed
 * dates (both real, in order, at most HOURS_MAX_DAYS apart); null when the
 * typed dates are not usable.
 */
export const hoursPeriodRange = (period: HoursPeriod, today: string, custom: { from: string; to: string }): { from: string; to: string } | null => {
  if (period === 'week') {
    const monday = isoWeekStart(today);
    return { from: monday, to: addDaysToKey(monday, 6) };
  }
  if (period === 'last4') return { from: addDaysToKey(today, -27), to: today };
  const from = custom.from.trim();
  const to = custom.to.trim();
  if (!isDateKey(from) || !isDateKey(to) || to < from || daysBetweenKeys(from, to) > HOURS_MAX_DAYS) return null;
  return { from, to };
};
