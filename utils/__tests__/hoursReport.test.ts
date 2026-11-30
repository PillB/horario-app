/**
 * Hours report (CHG-111). Every expected number is worked out by hand in the
 * comment next to it (Lima is UTC-5 all year; New York springs forward on
 * 2026-03-08 at 02:00; Tokyo is UTC+9), not recomputed with the code's own
 * formulas.
 */
import {
  attendanceEntriesTable,
  buildHoursReport,
  hoursPeriodRange,
  hoursReportTable,
  minutesToHours,
  type HoursEntry,
  type HoursShift,
} from '@/utils/hoursReport';

const LIMA = 'America/Lima';

const shift = (id: string, workerId: string, date: string, status: 'Draft' | 'Published', start: string, end: string, timeZone = LIMA): HoursShift =>
  ({ id, workerId, date, status, startTime: start, endTime: end, timeZone, name: `T-${id}` });
const entry = (id: string, workerId: string, rosterId: string | null, clockIn: string, clockOut: string | null, correctedAt: string | null = null): HoursEntry =>
  ({ id, workerId, rosterId, clockIn, clockOut, correctedAt });

const shifts = [
  shift('s1', 'ana', '2026-11-02', 'Published', '08:00', '16:00'), // 8 h
  shift('s2', 'ana', '2026-11-03', 'Published', '22:00', '06:00'), // overnight, 8 h
  shift('s3', 'ben', '2026-11-04', 'Draft', '08:00', '12:00'), // a draft: not planned
  shift('s4', 'ben', '2026-11-05', 'Published', '08:00', '12:00'), // 4 h, nobody came
  shift('s6', 'ben', '2026-11-06', 'Published', '08:00', '12:00'), // 4 h
  shift('s5', 'ana', '2026-11-09', 'Published', '08:00', '16:00'), // after the period
];
const entries = [
  entry('e1', 'ana', 's1', '2026-11-02T13:04:00Z', '2026-11-02T21:00:00Z'), // 08:04–16:00 Lima: 476 min, 4 min after start
  entry('e2', 'ana', 's2', '2026-11-04T03:06:00Z', '2026-11-04T11:00:00Z'), // 22:06–06:00: 474 min, 6 min late
  entry('e3', 'ben', 's3', '2026-11-04T13:05:00Z', '2026-11-04T17:00:00Z'), // exactly 5 min after 08:00: not late; 235 min
  entry('e7', 'ben', 's6', '2026-11-06T13:05:01Z', '2026-11-06T17:00:00Z'), // 5 min 1 s: late; 234 min 59 s
  entry('e4', 'ben', null, '2026-11-02T04:30:00Z', '2026-11-02T06:30:00Z'), // 23:30 on 1 Nov in Lima: outside
  entry('e5', 'cora', null, '2026-11-06T14:00:00Z', '2026-11-06T18:30:00Z', '2026-11-07T10:00:00Z'), // 270 min, corrected
  entry('e6', 'ana', null, '2026-11-07T13:00:00Z', null), // still on the clock
];
const workers = [
  { id: 'ana', name: 'Ana', former: false },
  { id: 'ben', name: 'Ben', former: false },
  { id: 'cora', name: 'Cora', former: true },
];
const input = { from: '2026-11-02', to: '2026-11-08', shifts, entries, workers, defaultTimeZone: LIMA, lateGraceMinutes: 5 };

describe('buildHoursReport', () => {
  // CHG-111 red-team fix: the AM template moved from 08:00–16:00 to 10:00–18:00 after Ana worked s1.
  it('counts an attended shift by the plan kept at the clock in, not by the template as edited later', () => {
    const edited = shifts.map((s) => (s.id === 's1' ? { ...s, startTime: '10:00', endTime: '18:00' } : s));
    const withPlan = entries.map((e) => (e.id === 'e1' ? { ...e, planned: { startTime: '08:00', endTime: '16:00', timeZone: LIMA } } : e));
    const ana = (list: typeof entries) => buildHoursReport({ ...input, shifts: edited, entries: list }).rows.find((r) => r.workerId === 'ana');
    // With the plan: as worked on the day. s1 8 h + s2 8 h planned; e1 at 08:04 is within the 5-minute grace; e2 is late.
    expect(ana(withPlan)).toMatchObject({ plannedMinutes: 960, lateArrivals: 1 });
    // Without it (an entry from before the plan was kept): the edited template makes e1 early, not late; still 960 planned
    // here because the edit keeps 8 h. The point is that s1's start moved: e1 at 08:04 vs 10:00 is not late either way,
    // so check the start the report used through a late clock-in instead.
    const lateIn = withPlan.map((e) => (e.id === 'e1' ? { ...e, clockIn: '2026-11-02T14:30:00Z' } : e)); // 09:30 Lima
    // 09:30 is 90 min after the planned 08:00: late. Against the edited 10:00 it would be early.
    expect(ana(lateIn)).toMatchObject({ lateArrivals: 2 });
    const lateInNoPlan = lateIn.map((e) => (e.id === 'e1' ? { ...e, planned: null } : e));
    expect(ana(lateInNoPlan)).toMatchObject({ lateArrivals: 1 });
  });

  it('counts planned, clocked, difference, late arrivals and open entries per person (hand-worked week in Lima)', () => {
    const report = buildHoursReport(input);
    expect(report.rows.map((r) => ({ ...r, clockedMinutes: Math.round(r.clockedMinutes * 60) / 60, differenceMinutes: Math.round(r.differenceMinutes * 60) / 60 }))).toEqual([
      // 960 planned (s1 + s2); 476 + 474 = 950 clocked; e2 late; e6 open.
      { workerId: 'ana', name: 'Ana', former: false, plannedMinutes: 960, clockedMinutes: 950, differenceMinutes: -10, lateArrivals: 1, openEntries: 1 },
      // 480 planned (s4 + s6; s3 is a draft); 235 + 234 59/60 clocked; e7 late, e3 on the boundary is not.
      { workerId: 'ben', name: 'Ben', former: false, plannedMinutes: 480, clockedMinutes: 469 + 59 / 60, differenceMinutes: -(10 + 1 / 60), lateArrivals: 1, openEntries: 0 },
      { workerId: 'cora', name: 'Cora', former: true, plannedMinutes: 0, clockedMinutes: 270, differenceMinutes: 270, lateArrivals: 0, openEntries: 0 },
    ]);
    expect(report.totals.plannedMinutes).toBe(1440);
    expect(report.totals.clockedMinutes).toBeCloseTo(950 + 469 + 59 / 60 + 270, 6);
    expect(report.totals.lateArrivals).toBe(2);
    expect(report.totals.openEntries).toBe(1);
  });

  it('measures a night across the spring-forward change as elapsed time (New York, 7 h, not 8)', () => {
    const ny = shift('n1', 'ana', '2026-03-07', 'Published', '22:00', '06:00', 'America/New_York');
    const report = buildHoursReport({ ...input, from: '2026-03-07', to: '2026-03-07', shifts: [ny], entries: [] });
    expect(report.rows[0].plannedMinutes).toBe(420);
  });

  it('reads an entry on its shift\'s zone, not the account\'s', () => {
    // 2026-11-01T16:00Z is 01:00 on 2 Nov in Tokyo (in the period) and 11:00 on 1 Nov in Lima (outside).
    const tokyo = shift('k1', 'ana', '2026-11-02', 'Draft', '01:00', '05:00', 'Asia/Tokyo');
    const e = entry('k', 'ana', 'k1', '2026-11-01T16:00:00Z', '2026-11-01T18:00:00Z');
    expect(buildHoursReport({ ...input, shifts: [tokyo], entries: [e] }).rows[0].clockedMinutes).toBe(120);
    expect(buildHoursReport({ ...input, shifts: [], entries: [e] }).rows).toEqual([]);
  });

  it('is empty when nothing is planned or clocked', () => {
    expect(buildHoursReport({ ...input, shifts: [], entries: [] })).toEqual({
      rows: [],
      totals: { plannedMinutes: 0, clockedMinutes: 0, differenceMinutes: 0, lateArrivals: 0, openEntries: 0 },
    });
  });

  it('leaves out a shift whose template times cannot be read instead of counting it as 0 h', () => {
    const broken = shift('b1', 'ana', '2026-11-02', 'Published', '8am', '16:00');
    expect(buildHoursReport({ ...input, shifts: [broken], entries: [] }).rows).toEqual([]);
  });

  it('names a person it does not know by id', () => {
    const report = buildHoursReport({ ...input, workers: [] });
    expect(report.rows.map((r) => r.name)).toEqual(['ana', 'ben', 'cora']);
  });
});

describe('hours tables', () => {
  const labels = { worker: 'Person', planned: 'P', clocked: 'C', difference: 'D', late: 'L', open: 'O', total: 'Total', formerName: (n: string) => `${n} (former)` };

  it('one row per person in hours and a total row', () => {
    expect(hoursReportTable(buildHoursReport(input), labels)).toEqual([
      ['Person', 'P', 'C', 'D', 'L', 'O'],
      ['Ana', 16, 15.83, -0.17, 1, 1], // 950 min = 15.833 h; -10 min = -0.1667 h
      ['Ben', 8, 7.83, -0.17, 1, 0], // 469.98 min = 7.833 h
      ['Cora (former)', 0, 4.5, 4.5, 0, 0],
      ['Total', 24, 28.17, 4.17, 2, 1], // 1689.98 min = 28.166 h; 249.98 min = 4.166 h
    ]);
  });

  it('lists each entry of the period with local times, the shift, the correction mark and the zone', () => {
    const rows = attendanceEntriesTable(input, {
      worker: 'W', date: 'D', clockIn: 'In', clockOut: 'Out', hours: 'H', shift: 'S', corrected: 'C', zone: 'Z', yes: 'yes', no: 'no', unplanned: 'none',
    });
    expect(rows).toEqual([
      ['W', 'D', 'In', 'Out', 'H', 'S', 'C', 'Z'],
      ['Ana', '2026-11-02', '2026-11-02 08:04', '2026-11-02 16:00', 7.93, 'T-s1', 'no', LIMA],
      ['Ana', '2026-11-03', '2026-11-03 22:06', '2026-11-04 06:00', 7.9, 'T-s2', 'no', LIMA],
      ['Ben', '2026-11-04', '2026-11-04 08:05', '2026-11-04 12:00', 3.92, 'T-s3', 'no', LIMA],
      ['Ben', '2026-11-06', '2026-11-06 08:05', '2026-11-06 12:00', 3.92, 'T-s6', 'no', LIMA],
      ['Cora', '2026-11-06', '2026-11-06 09:00', '2026-11-06 13:30', 4.5, 'none', 'yes', LIMA],
      ['Ana', '2026-11-07', '2026-11-07 08:00', '', '', 'none', 'no', LIMA],
    ]);
  });
});

describe('minutesToHours', () => {
  it.each([[90, 1.5], [1, 0.02], [0.3, 0.01], [-10, -0.17], [0, 0]])('%d min = %d h', (minutes, hours) => {
    expect(minutesToHours(minutes)).toBe(hours);
  });
});

describe('hoursPeriodRange', () => {
  const none = { from: '', to: '' };
  it('this week is Monday to Sunday around today', () => {
    // 2026-11-30 is a Monday; 2026-12-06 a Sunday.
    expect(hoursPeriodRange('week', '2026-12-03', none)).toEqual({ from: '2026-11-30', to: '2026-12-06' });
    expect(hoursPeriodRange('week', '2026-12-06', none)).toEqual({ from: '2026-11-30', to: '2026-12-06' });
  });
  it('the last 4 weeks are the 28 days up to today', () => {
    expect(hoursPeriodRange('last4', '2026-03-01', none)).toEqual({ from: '2026-02-02', to: '2026-03-01' });
  });
  it.each([
    [{ from: '2026-11-01', to: '2026-11-30' }, { from: '2026-11-01', to: '2026-11-30' }],
    [{ from: ' 2026-11-01 ', to: '2026-11-01' }, { from: '2026-11-01', to: '2026-11-01' }],
    [{ from: '2025-01-01', to: '2026-02-05' }, { from: '2025-01-01', to: '2026-02-05' }], // 400 days
    [{ from: '2025-01-01', to: '2026-02-06' }, null], // 401 days
    [{ from: '2026-11-30', to: '2026-11-01' }, null],
    [{ from: '2026-02-30', to: '2026-03-01' }, null],
    [{ from: '', to: '2026-03-01' }, null],
  ])('custom %j → %j', (custom, expected) => {
    expect(hoursPeriodRange('custom', '2026-11-30', custom)).toEqual(expected);
  });
});
