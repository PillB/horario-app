/**
 * CHG-127: auto-assign keeps Mexico's and Brazil's overtime caps.
 *
 * Mexico (LFT 66 as reformed, DOF 2026-05-01): overtime of at most 4 h a day, on at most
 * 4 days a week, and at most 9 h a week in 2026-2027 (10 h in 2028, 11 h in 2029, 12 h from
 * 2030). Brazil (CLT 59): at most 2 h a day, a night hour counting 52.5 minutes (CLT 73).
 * Before this change the assigner knew neither, so it filled weeks that the compliance panel
 * then marked as violations. The oracle is the panel (evaluateCompliance → labor engine).
 */
import {
  buildCheckContext,
  checkEligibility,
  resolveRoster,
  timelineFor,
  type AssignmentResult,
  type Entry,
  type LaborConstraints,
} from '../shiftAssigner';
import { breaksOvertimeCap, hoursOn, overtimeLoads, weeklyLimit, type OvertimeLimits } from '../overtimeLimits';
import { createHighsSolver, type HighsModule } from '../optimizer/highsSolver';
import { buildAssignmentModel } from '../optimizer/assignmentModel';
import { greedyAssign, optimizeAssignments, type SolverReport } from '../optimizer/shiftOptimizer';
import { evaluateCompliance, type ComplianceShift } from '@/hooks/useCompliance';
import { legalConstraintsFor } from '@/services/labor/assignerConstraints';
import { evaluateShifts, resolvePack } from '@/services/labor/engine';
import { JURISDICTIONS } from '@/services/labor/jurisdictions';
import type { Worker } from '@/types/scheduler';
import { autoAssignSettings } from '@/utils/autoAssignSettings';
import { addDaysToKey, isoWeekDates } from '@/utils/dateKeys';
import type { BusinessLocation } from '@/utils/locationValidation';
import type { Shift, ShiftTemplate } from '@/utils/schedulerMetrics';

type Run = AssignmentResult & { solver?: SolverReport };
type Engine = 'greedy' | 'ilp';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const highs = createHighsSolver(require('highs') as () => Promise<HighsModule>);

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const worker = (id: string): Worker => ({
  id, displayId: id, name: id, role: 'Cook', skills: [], availability: DAYS.map((day) => ({ day, from: '00:00', to: '23:59' })),
});
const template = (id: string, start: string, end: string, coverage = 1): ShiftTemplate => ({ id, name: id, role: 'Cook', start, end, coverage });
const location = (jurisdictionCode: string, timeZone: string): BusinessLocation => ({
  id: '00000000-0000-0000-0000-0000000000f1',
  name: 'Shop',
  countryCode: jurisdictionCode.slice(0, 2),
  regionCode: null,
  cityCode: null,
  jurisdictionCode,
  timeZone,
  industry: 'full_service_restaurant',
  employerHeadcount: null,
  locationsCount: null,
  detectedHint: null,
  overrides: [],
  confirmedBy: 'user_a',
  confirmedAt: '2026-10-20T00:00:00Z',
});

const MEXICO = location('MX', 'America/Mexico_City');
const SAO_PAULO = location('BR', 'America/Sao_Paulo');
const WEEKS = ['2026-12-07', '2026-12-14', '2026-12-21'];
const OVERTIME_RULES = ['daily.overtimeMax', 'weekly.overtimeDays', 'weekly.overtimeMax'];

const without = (constraints: LaborConstraints | undefined): LaborConstraints => ({ ...constraints, overtime: undefined });

/** Auto-assigns three ISO weeks in a row, each run seeing the weeks before it, as the scheduler does. */
const assignWeeks = async (
  loc: BusinessLocation, templates: ShiftTemplate[], workers: Worker[], engine: Engine,
  tweak: (c: LaborConstraints | undefined) => LaborConstraints | undefined = (c) => c,
): Promise<{ shifts: ComplianceShift[]; runs: Run[] }> => {
  const shifts: ComplianceShift[] = [];
  const runs: Run[] = [];
  for (const monday of WEEKS) {
    const dates = isoWeekDates(monday);
    const settings = autoAssignSettings(dates[0], loc);
    const existingRoster: Shift[] = shifts.map(({ template: _t, worker: _w, ...s }) => s);
    const input = { date: dates[0], dates, templates, workers, existingRoster, constraints: tweak(settings.constraints), timeZone: settings.timeZone };
    const result = engine === 'ilp' ? await optimizeAssignments(input, { solver: highs, timeLimitMs: 4000 }) : greedyAssign(input);
    runs.push(result);
    result.assignments.forEach((a, i) => shifts.push({
      id: `${monday}-${i}`, date: a.date, workerId: a.workerId, templateId: a.templateId, location: '', status: 'Draft',
      template: templates.find((t) => t.id === a.templateId), worker: workers.find((w) => w.id === a.workerId),
    }));
  }
  return { shifts, runs };
};

/** Every finding of the compliance panel in each of the three weeks, as `rule:verdict`. */
const findings = (loc: BusinessLocation, shifts: ComplianceShift[]): string[] =>
  WEEKS.flatMap((weekStart) => {
    const result = evaluateCompliance({ shifts, locations: [loc], locationsLoaded: true, weekStart });
    return [...result.byVerdict.violation, ...result.byVerdict.premium].map((f) => `${f.rule}:${f.verdict}`);
  });

const overtimeFindings = (loc: BusinessLocation, shifts: ComplianceShift[]): string[] =>
  findings(loc, shifts).filter((f) => OVERTIME_RULES.some((rule) => f.startsWith(`${rule}:`)));

describe('hoursOn and weeklyLimit', () => {
  const cap = [{ from: '1970-01-01', value: 9 }, { from: '2028-01-01', value: 10 }];

  it('reads dated hours like the engine (the first value holds before its date)', () => {
    expect(hoursOn(cap, '1969-12-31')).toBe(9);
    expect(hoursOn(cap, '2027-12-31')).toBe(9);
    expect(hoursOn(cap, '2028-01-01')).toBe(10);
    expect(hoursOn(12, '2028-01-01')).toBe(12);
  });

  it('a week across a change uses the stricter value', () => {
    // Monday 27 Dec 2027 to Sunday 2 Jan 2028.
    expect(weeklyLimit(cap, '2027-12-27')).toBe(9);
    expect(weeklyLimit(cap, '2028-01-03')).toBe(10);
    // Mexico's weekly ordinary limit goes from 48 h to 46 h on 1 Jan 2027: the week of 28 Dec 2026 is a 46 h week.
    const ordinary = legalConstraintsFor('MX', '2026-12-28').overtime!.weeklyOrdinary!;
    expect(weeklyLimit(ordinary, '2026-12-21')).toBe(48);
    expect(weeklyLimit(ordinary, '2026-12-28')).toBe(46);
  });
});

describe('legalConstraintsFor: overtime caps', () => {
  it('Mexico: by kind of shift, 4 h a day, 4 days and 9 h a week (dated)', () => {
    const ot = legalConstraintsFor('MX', '2026-12-07').overtime;
    expect(ot).toMatchObject({ dailyOrdinary: { day: 8, night: 7, mixed: 7.5 }, dailyMax: 4, daysPerWeekMax: 4, mergeGapHours: 6, maxDutySpanHours: 13 });
    expect(ot?.classification).toEqual({ night: ['20:00', '06:00'], mixedIfNightHoursLt: 3.5 });
    expect(hoursOn(ot!.weeklyMax!, '2026-12-07')).toBe(9);
    expect(hoursOn(ot!.weeklyMax!, '2030-01-01')).toBe(12);
    // Plain data: the limits reach the optimizer's Web Worker intact.
    expect(JSON.parse(JSON.stringify(ot))).toEqual(ot);
  });

  it('Brazil: 8 h a day, 2 h of overtime, a night hour of 52.5 minutes', () => {
    const ot = legalConstraintsFor('BR', '2026-12-07').overtime;
    expect(hoursOn(ot!.dailyOrdinary as never, '2026-12-07')).toBe(8);
    expect(ot).toMatchObject({ dailyMax: 2, nightHour: { window: ['22:00', '05:00'], minutes: 52.5 } });
    expect(ot?.daysPerWeekMax).toBeUndefined();
    expect(ot?.weeklyMax).toBeUndefined();
  });

  it('is absent where scheduled hours never turn into capped overtime', () => {
    // Spain and Chile cap ordinary time itself; Colombia's split is reviewed; Peru caps no overtime.
    for (const code of ['ES', 'CL', 'CO', 'PE', 'DE', 'US-CA']) expect([code, legalConstraintsFor(code, '2026-12-07').overtime]).toEqual([code, undefined]);
  });

  // Source drift: per-kind daily limits, the night window and rest are resolved on the run's
  // date. If a pack ever dates them, a run across the change would use the wrong value; this
  // fails first, so the code resolves them per day. Numeric daily limits travel dated (below).
  it('no pack with overtime caps dates its per-kind daily limit, night window or rest', () => {
    const dated = (v: unknown) => Array.isArray(v) && v.length > 0 && typeof v[0] === 'object' && v[0] !== null && 'from' in v[0];
    const datedKinds = (v: unknown) => dated(v) && (v as { value: unknown }[]).some((step) => typeof step.value !== 'number');
    for (const j of JURISDICTIONS) {
      if (!legalConstraintsFor(j.code, '2026-12-07').overtime) continue;
      const pack = resolvePack(j.code);
      expect([j.code, datedKinds(pack.dailyOrdinaryMax?.hours), dated(pack.night?.window), dated(pack.restBetweenShifts?.minHours)]).toEqual([j.code, false, false, false]);
    }
  });

  // Brazil, STF ADI 8041 / 8042 injunction (2026-11-12): from 2026-12-16 to 2027-12-15 the 42 h
  // may be worked as five days of up to 8 h 24 min, the 24 minutes not overtime. A run of the
  // week of Monday 2026-12-14 must use 8 h on Mon-Tue and 8.4 h from Wednesday.
  it("resolves Brazil's daily ordinary limit on each working day, across the 2026-12-16 change", () => {
    const ot = legalConstraintsFor('BR', '2026-12-14').overtime!;
    expect(['2026-12-15', '2026-12-16', '2027-12-15', '2027-12-16'].map((d) => [d, hoursOn(ot.dailyOrdinary as never, d)]))
      .toEqual([['2026-12-15', 8], ['2026-12-16', 8.4], ['2027-12-15', 8.4], ['2027-12-16', 8]]);
    // A day shift of 10 h 24 min: 2 h 24 min of overtime on Tuesday (over CLT 59's 2 h cap),
    // exactly 2 h on Wednesday (at the cap, allowed). Minutes from an arbitrary origin, no night hours.
    const at = (day: string, minutes: number) => (Date.parse(`${day}T00:00:00Z`) / 60000) + minutes;
    const shift = (date: string) => ({ date, start: at(date, 8 * 60), end: at(date, 8 * 60 + 624) });
    const day = (date: string) => overtimeLoads([shift(date)], ot, at).days.get(date)!;
    expect([day('2026-12-15').limit, Math.round(day('2026-12-15').overtime * 60)]).toEqual([8, 144]);
    expect([day('2026-12-16').limit, Math.round(day('2026-12-16').overtime * 60)]).toEqual([8.4, 120]);
    expect(breaksOvertimeCap([], shift('2026-12-15'), ot, at)).toBe(true);
    expect(breaksOvertimeCap([], shift('2026-12-16'), ot, at)).toBe(false);
  });
});

describe('overtimeLoads agrees with the labor engine (random shifts)', () => {
  let seed = 0x0127;
  const rng = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(rng() * (max - min + 1));

  const cases: [string, string][] = [['MX', 'America/Mexico_City'], ['BR', 'America/Sao_Paulo'], ['MX', 'America/Tijuana']];
  it.each(cases)('%s in %s: same days over the daily cap, same weeks over the day count and the weekly cap', (code, tz) => {
    const at = timelineFor({ timeZone: tz } as never);
    // Two weeks around a date with no change of limits (Tijuana changes its clocks on 1 Nov 2026).
    const first = code === 'MX' && tz === 'America/Tijuana' ? '2026-10-26' : '2026-12-07';
    const limits = legalConstraintsFor(code, first).overtime as OvertimeLimits;
    let flagged = 0;
    for (let round = 0; round < 60; round++) {
      const entries: (Entry & { id: string })[] = [];
      for (let i = 0; i < int(3, 16); i++) {
        const date = addDaysToKey(first, int(0, 13));
        const startMin = int(0, 47) * 30;
        const length = int(6, 28) * 30;
        const span = { start: at(date, startMin), end: at(date, startMin + length) };
        if (span.end <= span.start || entries.some((e) => e.start < span.end && span.start < e.end)) continue;
        entries.push({ id: `s${i}`, workerId: 'w', templateId: 't', date, ...span });
      }
      const loads = overtimeLoads(entries, limits, at);
      const result = evaluateShifts(
        { jurisdiction: code, timeZone: tz },
        { id: 'w' },
        entries.map((e) => ({ id: e.id, start: e.start * 60_000, end: e.end * 60_000 })),
      );
      const dateOf = new Map(entries.map((e) => [e.id, e.date]));
      const weekOf = (date: string) => isoWeekDates(date)[0];
      const engineDays = new Set(result.findings.filter((f) => f.rule === 'daily.overtimeMax').map((f) => dateOf.get(f.shiftIds[0])!));
      const engineWeeks = (rule: string) => new Set(result.findings.filter((f) => f.rule === rule).map((f) => weekOf(dateOf.get(f.shiftIds[0])!)));
      const mineDays = new Set([...loads.days].filter(([, d]) => limits.dailyMax !== undefined && d.overtime > limits.dailyMax + 1e-9).map(([date]) => date));
      const mineWeeks = (over: (key: string, w: { overtimeDays: number; overtime: number }) => boolean) => new Set([...loads.weeks].filter(([k, w]) => over(k, w)).map(([k]) => k));
      const label = { code, tz, round, shifts: entries.map((e) => `${e.date} ${e.end - e.start}m`) };
      flagged += engineDays.size + engineWeeks('weekly.overtimeDays').size + engineWeeks('weekly.overtimeMax').size;
      expect({ ...label, days: [...mineDays].sort() }).toEqual({ ...label, days: [...engineDays].sort() });
      if (limits.daysPerWeekMax !== undefined) {
        expect({ ...label, weeks: [...mineWeeks((_, w) => w.overtimeDays > limits.daysPerWeekMax!)].sort() })
          .toEqual({ ...label, weeks: [...engineWeeks('weekly.overtimeDays')].sort() });
      }
      if (limits.weeklyMax !== undefined) {
        expect({ ...label, cap: [...mineWeeks((k, w) => w.overtime > weeklyLimit(limits.weeklyMax!, k) + 1e-9)].sort() })
          .toEqual({ ...label, cap: [...engineWeeks('weekly.overtimeMax')].sort() });
      }
    }
    // The rounds must reach the caps, or they compare nothing.
    expect(flagged).toBeGreaterThan(30);
  });
});

describe('checkEligibility: overtime caps', () => {
  const tzMx = 'America/Mexico_City';
  const at = timelineFor({ timeZone: tzMx } as never);
  const long = template('long', '08:00', '20:00'); // 12 h by day: 4 h of overtime
  const night = template('night', '20:00', '08:00'); // 12 h at night: limit 7 h, so 5 h of overtime
  const eight = template('eight', '08:00', '16:00');
  const catalog = new Map([long, night, eight].map((t) => [t.id, t]));
  const cook = worker('w0');
  const roster = (items: [string, ShiftTemplate][]) => resolveRoster(items.map(([date, t], i) => ({
    id: `s${i}`, date, workerId: cook.id, templateId: t.id, location: '', status: 'Draft' as const,
  })), catalog, at);
  const constraints = legalConstraintsFor('MX', '2026-12-07');
  const check = (items: [string, ShiftTemplate][], date: string, t: ShiftTemplate) =>
    checkEligibility(cook, t, roster(items), buildCheckContext(date, constraints, at));

  it('refuses a 12 h night shift (5 h of overtime in one day) and keeps a 12 h day shift', () => {
    expect(check([], '2026-12-08', night)).toBe('overtime');
    expect(check([], '2026-12-08', long)).toBeNull();
  });

  it('refuses the third 12 h day in a week (12 h of overtime against a 9 h cap)', () => {
    expect(check([['2026-12-07', long]], '2026-12-08', long)).toBeNull();
    expect(check([['2026-12-07', long], ['2026-12-08', long]], '2026-12-09', long)).toBe('overtime');
    // The week after is a new week.
    expect(check([['2026-12-07', long], ['2026-12-08', long]], '2026-12-14', long)).toBeNull();
  });

  it('counts ordinary hours above the weekly limit as overtime', () => {
    // Six 8 h days are 48 h: at the limit, no overtime. A 12 h seventh day adds 4 h above 8 and
    // 8 ordinary hours above 48, so 12 h of overtime.
    const six = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'].map((d): [string, ShiftTemplate] => [d, eight]);
    const noRest = { ...constraints, weeklyRestHours: undefined };
    expect(checkEligibility(cook, long, roster(six), buildCheckContext('2026-12-13', noRest, at))).toBe('overtime');
  });

  it('never blocks a shift that adds no overtime to a week already over its cap', () => {
    // Four 12 h days entered by hand: 16 h of overtime, over the cap already.
    const over = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'].map((d): [string, ShiftTemplate] => [d, long]);
    expect(check(over, '2026-12-12', eight)).toBeNull();
    expect(check(over, '2026-12-12', long)).toBe('overtime');
  });

  it('merges a shift after midnight into the evening before, as the engine does', () => {
    // 19:00-23:00 Monday then 00:00-08:00 Tuesday: one working day of 12 h dated Monday, with 9 night
    // hours (a night shift, limit 7 h), so 5 h of overtime. Taken apart they would be 4 h and 8 h.
    const evening = template('evening', '19:00', '23:00');
    const early = template('early', '00:00', '08:00');
    const both = new Map([evening, early].map((t) => [t.id, t]));
    const mine = resolveRoster([{ id: 'e', date: '2026-12-07', workerId: cook.id, templateId: evening.id, location: '', status: 'Draft' }], both, at);
    expect(checkEligibility(cook, early, mine, buildCheckContext('2026-12-08', constraints, at))).toBe('overtime');
    const oracle = evaluateShifts({ jurisdiction: 'MX', timeZone: tzMx }, { id: cook.id }, [
      { id: 'e', start: at('2026-12-07', 19 * 60) * 60_000, end: at('2026-12-07', 23 * 60) * 60_000 },
      { id: 'n', start: at('2026-12-08', 0) * 60_000, end: at('2026-12-08', 8 * 60) * 60_000 },
    ]);
    expect(oracle.findings.map((f) => f.rule)).toContain('daily.overtimeMax');
  });

  it('breaksOvertimeCap is false without caps that bind', () => {
    const mine = roster([['2026-12-07', long]]);
    const span = roster([['2026-12-08', long]])[0];
    expect(breaksOvertimeCap(mine, span, { dailyOrdinary: 8, mergeGapHours: 6 }, at)).toBe(false);
  });

  it('Brazil counts a night hour as 52.5 minutes', () => {
    const atBr = timelineFor({ timeZone: 'America/Sao_Paulo' } as never);
    const br = legalConstraintsFor('BR', '2026-12-07');
    const ctx = buildCheckContext('2026-12-08', br, atBr);
    // 10 h by day: 2 h of overtime, the most allowed.
    expect(checkEligibility(cook, template('ten', '08:00', '18:00'), [], ctx)).toBeNull();
    // 20:00 to 06:00 is 10 h on the clock, but its 7 night hours count as 8, so 11 h: 3 h of overtime.
    expect(checkEligibility(cook, template('late', '20:00', '06:00'), [], ctx)).toBe('overtime');
    expect(checkEligibility(cook, template('twelve', '08:00', '20:00'), [], ctx)).toBe('overtime');
  });
});

describe('auto-assign over consecutive weeks (oracle: the compliance panel)', () => {
  jest.setTimeout(180_000);
  const LONG = template('long', '08:00', '20:00');
  const NIGHT = template('night', '20:00', '08:00');
  const team = () => [worker('a'), worker('b'), worker('c')];

  it('the reproduction: with the check off, the panel finds overtime violations', async () => {
    const { shifts } = await assignWeeks(MEXICO, [LONG, NIGHT], team(), 'greedy', without);
    const rules = overtimeFindings(MEXICO, shifts).filter((f) => f.endsWith(':violation'));
    expect(rules).toContain('daily.overtimeMax:violation');
    expect(rules).toContain('weekly.overtimeMax:violation');
  });

  it.each<Engine>(['greedy', 'ilp'])('Mexico, 12 h days and nights: no overtime finding at all (%s)', async (engine) => {
    const { shifts, runs } = await assignWeeks(MEXICO, [LONG, NIGHT], team(), engine);
    // Not even the LFT 68 hours above the weekly cap, which the worker may refuse.
    expect(overtimeFindings(MEXICO, shifts)).toEqual([]);
    for (const run of runs) {
      // A 12 h night is 5 h of overtime: no one can take it.
      expect(run.assignments.filter((a) => a.templateId === NIGHT.id)).toEqual([]);
      expect(run.unassigned.filter((u) => u.templateId === NIGHT.id).map((u) => u.reasonCode)).toEqual(Array(7).fill('overtime'));
      // Two 12 h days a week each (8 h of overtime; a third is 12 h, over 9 h), so 6 of 7.
      expect(run.assignments.filter((a) => a.templateId === LONG.id)).toHaveLength(6);
      if (engine === 'ilp') expect([run.solver?.engine, run.solver?.dropped]).toEqual(['ilp', 0]);
    }
  });

  it.each<Engine>(['greedy', 'ilp'])('São Paulo: no day over 2 h of overtime (%s)', async (engine) => {
    const ten = template('ten', '08:00', '18:00');
    const late = template('late', '20:00', '06:00');
    const { shifts, runs } = await assignWeeks(SAO_PAULO, [ten, late], team(), engine);
    expect(findings(SAO_PAULO, shifts).filter((f) => f.startsWith('daily.overtimeMax'))).toEqual([]);
    for (const run of runs) expect(run.assignments.filter((a) => a.templateId === late.id)).toEqual([]);
    expect(shifts.length).toBeGreaterThan(0);
  });

  it('the ILP keeps a week the existing roster already put over the cap solvable', async () => {
    const long = template('long', '08:00', '20:00');
    const six = template('six', '08:00', '14:00');
    const cook = worker('a');
    const existingRoster: Shift[] = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'].map((date, i) => ({
      id: `e${i}`, date, workerId: cook.id, templateId: long.id, location: '', status: 'Draft',
    }));
    const settings = autoAssignSettings('2026-12-07', MEXICO);
    const input = {
      date: '2026-12-12', dates: ['2026-12-12'], templates: [six], templateCatalog: [long, six], workers: [cook], existingRoster,
      constraints: settings.constraints, timeZone: settings.timeZone,
    };
    const model = buildAssignmentModel(input);
    expect(model.candidates).toHaveLength(1);
    const result = await optimizeAssignments(input, { solver: highs, timeLimitMs: 2000 });
    expect(result.assignments).toHaveLength(1);
    expect([result.solver?.engine, result.solver?.dropped]).toEqual(['ilp', 0]);
  });

  // Two candidates of one worker on one day, or in one week: each is legal alone, so only the
  // model's own rows can keep the pair out (otherwise the re-check drops one).
  it('the ILP holds the daily cap across two shifts of one day (Brazil)', async () => {
    // 11 h apart, so the rest between shifts allows both; together they are 12 h on the clock
    // (more counted: 00:00-05:00 is night), well over 8 h + 2 h.
    const morning = template('early', '00:00', '06:00');
    const afternoon = template('late', '17:00', '23:00');
    const settings = autoAssignSettings('2026-12-08', SAO_PAULO);
    const input = { date: '2026-12-08', dates: ['2026-12-08'], templates: [morning, afternoon], workers: [worker('a')], existingRoster: [], constraints: settings.constraints, timeZone: settings.timeZone };
    const result = await optimizeAssignments(input, { solver: highs, timeLimitMs: 2000 });
    expect(result.assignments).toHaveLength(1);
    expect([result.solver?.engine, result.solver?.dropped]).toEqual(['ilp', 0]);
  });

  it('the ILP counts ordinary hours above the weekly limit toward the cap (Mexico)', async () => {
    const nine = template('nine', '08:00', '17:00'); // 1 h of overtime a day
    const eight = template('eight', '08:00', '16:00');
    const cook = worker('a');
    // Monday to Friday, 9 h: 5 h of overtime and 40 ordinary hours. Saturday or Sunday at 8 h makes
    // 48 (no more overtime); both make 56, so 8 more hours of overtime: 13 h, over the 9 h cap.
    const existingRoster: Shift[] = isoWeekDates('2026-12-07').slice(0, 5).map((date, i) => ({
      id: `e${i}`, date, workerId: cook.id, templateId: nine.id, location: '', status: 'Draft',
    }));
    const settings = autoAssignSettings('2026-12-07', MEXICO);
    const input = {
      date: '2026-12-12', dates: ['2026-12-12', '2026-12-13'], templates: [eight], templateCatalog: [nine, eight], workers: [cook], existingRoster,
      // Without the weekly rest, which would keep one of the two days free anyway.
      constraints: { ...settings.constraints, weeklyRestHours: undefined }, timeZone: settings.timeZone,
    };
    expect(buildAssignmentModel(input).candidates).toHaveLength(2);
    const result = await optimizeAssignments(input, { solver: highs, timeLimitMs: 2000 });
    expect(result.assignments).toHaveLength(1);
    expect([result.solver?.engine, result.solver?.dropped]).toEqual(['ilp', 0]);
  });

  // Review finding on PR 75: shifts under the merge gap apart across midnight are one duty in
  // the engine, dated by the first, while the model counted each on its own date.
  it('the ILP holds the daily cap across midnight: Monday 19:00-23:00 and Tuesday 00:00-08:00 are one night duty (Mexico)', async () => {
    const evening = template('eve', '19:00', '23:00');
    const early = template('early', '00:00', '08:00');
    const cook: Worker = { ...worker('a'), availability: [{ day: 'Mon', from: '19:00', to: '23:00' }, { day: 'Tue', from: '00:00', to: '08:00' }] };
    const dates = ['2026-12-07', '2026-12-08'];
    const settings = autoAssignSettings(dates[0], MEXICO);
    const input = { date: dates[0], dates, templates: [evening, early], workers: [cook], existingRoster: [], constraints: settings.constraints, timeZone: settings.timeZone };
    // Each alone is legal; together 13 h on the clock, a night duty (7 h limit): 5 h of overtime, over 4 h.
    expect(buildAssignmentModel(input).candidates).toHaveLength(2);
    const pair: ComplianceShift[] = [['2026-12-07', evening], ['2026-12-08', early]].map(([date, t], i) => ({
      id: `p${i}`, date: date as string, workerId: cook.id, templateId: (t as ShiftTemplate).id, location: '', status: 'Draft', template: t as ShiftTemplate, worker: cook,
    }));
    expect(overtimeFindings(MEXICO, pair)).toContain('daily.overtimeMax:violation');
    const result = await optimizeAssignments(input, { solver: highs, timeLimitMs: 2000 });
    expect(result.assignments).toHaveLength(1);
    expect([result.solver?.engine, result.solver?.dropped, result.solver?.coverageBound]).toEqual(['ilp', 0, 1]);
  });

  it('a chain of three shifts across midnight is left to the re-check, and the run then says it is not proven optimal', async () => {
    // Any two of them make at most 1 h of overtime; all three are one night duty 13 h from first start
    // to last end (the most the engine merges in Mexico) with 12 h worked: 5 h over the 7 h night
    // limit, more than the 4 h cap. The model's rows see pairs only (stated in CHG-127).
    const evening = template('eve', '19:00', '23:00');
    const early = template('early', '23:30', '03:30');
    const morning = template('morning', '04:00', '08:00');
    const cook: Worker = { ...worker('a'), availability: [{ day: 'Mon', from: '19:00', to: '23:59' }, { day: 'Tue', from: '00:00', to: '08:00' }] };
    const dates = ['2026-12-07', '2026-12-08'];
    const settings = autoAssignSettings(dates[0], MEXICO);
    const input = { date: dates[0], dates, templates: [evening, early, morning], workers: [cook], existingRoster: [], constraints: settings.constraints, timeZone: settings.timeZone };
    expect(buildAssignmentModel(input).candidates).toHaveLength(3);
    const result = await optimizeAssignments(input, { solver: highs, timeLimitMs: 2000 });
    expect(result.assignments).toHaveLength(2);
    expect(result.solver?.dropped).toBeGreaterThan(0);
    expect(result.solver?.optimal).toBe(false);
    const kept: ComplianceShift[] = result.assignments.map((a, i) => ({
      id: `k${i}`, date: a.date, workerId: cook.id, templateId: a.templateId, location: '', status: 'Draft',
      template: [evening, early, morning].find((t) => t.id === a.templateId), worker: cook,
    }));
    expect(overtimeFindings(MEXICO, kept).filter((f) => f.endsWith(':violation'))).toEqual([]);
  });

  it('random Mexican and Brazilian teams: the ILP has no overtime violation, drops nothing and covers at least the greedy', async () => {
    let seed = 0x127ab;
    const rng = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (min: number, max: number) => min + Math.floor(rng() * (max - min + 1));
    const hhmm = (h: number) => `${String(Math.floor(h) % 24).padStart(2, '0')}:${h % 1 ? '30' : '00'}`;
    for (let round = 0; round < 10; round++) {
      const loc = round % 2 ? SAO_PAULO : MEXICO;
      const templates = Array.from({ length: int(1, 3) }, (_, i) => {
        const start = int(10, 45) / 2;
        return template(`t${i}`, hhmm(start), hhmm(start + int(12, 25) / 2), int(1, 2));
      });
      const people = Array.from({ length: int(2, 4) }, (_, i) => worker(`w${i}`));
      const greedy = await assignWeeks(loc, templates, people, 'greedy');
      const ilp = await assignWeeks(loc, templates, people, 'ilp');
      const label = { round, code: loc.jurisdictionCode, templates: templates.map((t) => `${t.start}-${t.end}x${t.coverage}`), team: people.length };
      expect({ ...label, rules: overtimeFindings(loc, ilp.shifts).filter((f) => f.endsWith(':violation')) }).toEqual({ ...label, rules: [] });
      expect({ ...label, rules: overtimeFindings(loc, greedy.shifts).filter((f) => f.endsWith(':violation')) }).toEqual({ ...label, rules: [] });
      expect({ ...label, dropped: ilp.runs.map((r) => r.solver?.dropped) }).toEqual({ ...label, dropped: [0, 0, 0] });
      expect(ilp.runs[0].assignments.length).toBeGreaterThanOrEqual(greedy.runs[0].assignments.length);
    }
  });
});
