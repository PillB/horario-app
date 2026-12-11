/**
 * CHG-125: auto-assign keeps each worker's weekly rest.
 *
 * Before this change the assigner knew rest between shifts and hour limits but not the
 * weekly rest (`rest.weekly`, EU 35 h, Peru/Mexico/Brazil 24 h…) or Brazil's whole days off
 * (`rest.weeklyDays`). Run week after week, it filled schedules that the scheduler's own
 * compliance panel then marked as violations. The oracle here is that panel's evaluation
 * (evaluateCompliance → labor engine), not the assigner's helpers.
 */
import {
  buildCheckContext,
  checkEligibility,
  hasRestInWindow,
  limitBroken,
  resolveRoster,
  timelineFor,
  type AssignmentResult,
  type LaborConstraints,
} from '../shiftAssigner';
import { createHighsSolver, type HighsModule } from '../optimizer/highsSolver';
import { greedyAssign, optimizeAssignments, type SolverReport } from '../optimizer/shiftOptimizer';
import { shortfallProof } from '@/utils/autoAssignProof';
import { evaluateCompliance, type ComplianceShift } from '@/hooks/useCompliance';
import { legalConstraintsFor } from '@/services/labor/assignerConstraints';
import { JURISDICTIONS } from '@/services/labor/jurisdictions';
import type { Worker } from '@/types/scheduler';
import { autoAssignSettings } from '@/utils/autoAssignSettings';
import { addDaysToKey, isoWeekDates } from '@/utils/dateKeys';
import type { BusinessLocation } from '@/utils/locationValidation';
import type { Shift, ShiftTemplate } from '@/utils/schedulerMetrics';

type Run = AssignmentResult & { solver?: SolverReport };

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

const LUNCH = template('lunch', '11:00', '17:00');
const DINNER = template('dinner', '17:00', '23:00');
const WEEKS = ['2026-12-07', '2026-12-14', '2026-12-21'];

type Engine = 'greedy' | 'ilp';

/** Auto-assigns three ISO weeks in a row, each run seeing the weeks before it, as the scheduler does. */
const assignWeeks = async (
  loc: BusinessLocation, templates: ShiftTemplate[], workers: Worker[], engine: Engine,
): Promise<{ shifts: ComplianceShift[]; runs: Run[] }> => {
  const shifts: ComplianceShift[] = [];
  const runs: Run[] = [];
  for (const monday of WEEKS) {
    const dates = isoWeekDates(monday);
    const settings = autoAssignSettings(dates[0], loc);
    const existingRoster: Shift[] = shifts.map(({ template: _t, worker: _w, ...s }) => s);
    const input = { date: dates[0], dates, templates, workers, existingRoster, constraints: settings.constraints, timeZone: settings.timeZone };
    const result = engine === 'ilp' ? await optimizeAssignments(input, { solver: highs, timeLimitMs: 2000 }) : greedyAssign(input);
    runs.push(result);
    result.assignments.forEach((a, i) => shifts.push({
      id: `${monday}-${i}`, date: a.date, workerId: a.workerId, templateId: a.templateId, location: '', status: 'Draft',
      template: templates.find((t) => t.id === a.templateId), worker: workers.find((w) => w.id === a.workerId),
    }));
  }
  return { shifts, runs };
};

/** The rules the scheduler's compliance panel marks as violations in the middle week. */
const violations = (loc: BusinessLocation, shifts: ComplianceShift[]): string[] =>
  evaluateCompliance({ shifts, locations: [loc], locationsLoaded: true, weekStart: WEEKS[1] }).byVerdict.violation.map((f) => f.rule);

const H = 60;

describe('hasRestInWindow', () => {
  const week = { start: 0, end: 7 * 24 * H };
  const need = 35 * H;
  // Work before and after the week closes both ends, so only gaps inside count.
  const closed = (gapStart: number, gapEnd: number) => [{ start: -H, end: gapStart }, { start: gapEnd, end: week.end + H }];

  it('accepts a gap of exactly the minimum and refuses one a minute shorter', () => {
    expect(hasRestInWindow(closed(600, 600 + need), week.start, week.end, need)).toBe(true);
    expect(hasRestInWindow(closed(600, 600 + need - 1), week.start, week.end, need)).toBe(false);
  });

  it('counts a gap that overlaps the week by any amount, whole, and none that only touches it', () => {
    const before = [{ start: -5000, end: -3000 }, { start: 0, end: week.end + H }];
    expect(hasRestInWindow(before, week.start, week.end, need)).toBe(false);
    const oneMinuteIn = [{ start: -5000, end: -3000 }, { start: 1, end: week.end + H }];
    expect(hasRestInWindow(oneMinuteIn, week.start, week.end, need)).toBe(true);
    const after = [{ start: -H, end: week.end }, { start: week.end + 3000, end: week.end + 4000 }];
    expect(hasRestInWindow(after, week.start, week.end, need)).toBe(false);
  });

  it('treats time before the first and after the last shift as free', () => {
    expect(hasRestInWindow([], week.start, week.end, need)).toBe(true);
    expect(hasRestInWindow([{ start: 5, end: week.end + H }], week.start, week.end, need)).toBe(true);
    expect(hasRestInWindow([{ start: 0, end: week.end - 5 }], week.start, week.end, need)).toBe(true);
    expect(hasRestInWindow([{ start: 0, end: week.end }], week.start, week.end, need)).toBe(false);
  });

  it('does not see a gap inside a longer shift that holds another', () => {
    expect(hasRestInWindow([{ start: -H, end: week.end + H }, { start: 100, end: 200 }], week.start, week.end, need)).toBe(false);
  });
});

describe('checkEligibility: weekly rest', () => {
  const tz = 'Europe/Berlin';
  const at = timelineFor({ timeZone: tz } as never);
  const full = template('full', '11:00', '23:00');
  const short = template('short', '11:00', '17:00');
  const catalog = new Map([full, short].map((t) => [t.id, t]));
  const cook = worker('w0');
  const roster = (dates: string[]) => resolveRoster(dates.map((date, i) => ({
    id: `s${i}`, date, workerId: cook.id, templateId: full.id, location: '', status: 'Draft' as const,
  })), catalog, at);
  const check = (dates: string[], date: string, constraints: LaborConstraints) =>
    checkEligibility(cook, short, roster(dates), buildCheckContext(date, constraints, at));
  // Sun 6 Dec to Mon 14 Dec, 11:00–23:00, except Wednesday 9 Dec: Tue 23:00 → Thu 11:00 is 36 h.
  const aroundFreeWednesday = ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14'];

  it('refuses a shift that takes away the only weekly rest left', () => {
    expect(check(aroundFreeWednesday, '2026-12-09', { weeklyRestHours: 35 })).toBe('weekly_rest');
    expect(check(aroundFreeWednesday, '2026-12-09', { weeklyRestHours: 36 })).toBe('weekly_rest');
  });

  it('never blocks a worker because a week already lacked its rest', () => {
    // 37 h was never there, so the Wednesday shift takes nothing away.
    expect(check(aroundFreeWednesday, '2026-12-09', { weeklyRestHours: 37 })).toBeNull();
    const everyDay = Array.from({ length: 9 }, (_, i) => addDaysToKey('2026-12-06', i));
    expect(check(everyDay, '2026-12-16', { weeklyRestHours: 35 })).toBeNull();
  });

  it('is off without the constraint', () => {
    expect(check(aroundFreeWednesday, '2026-12-09', {})).toBeNull();
  });

  it('reports the hour limit before the weekly rest when both break (limitBroken)', () => {
    const mine = roster(aroundFreeWednesday);
    const ctx = buildCheckContext('2026-12-09', undefined, at);
    const span = resolveRoster([{ id: 'n', date: '2026-12-09', workerId: cook.id, templateId: short.id, location: '', status: 'Draft' }], catalog, at)[0];
    expect(limitBroken(mine, span, { weeklyRestHours: 35, maxWeeklyHours: 40 }, ctx)).toBe('max_hours');
    expect(limitBroken(mine, span, { weeklyRestHours: 35, maxWeeklyHours: 80 }, ctx)).toBe('weekly_rest');
  });
});

describe('checkEligibility: whole days off (Brazil)', () => {
  const tz = 'America/Sao_Paulo';
  const at = timelineFor({ timeZone: tz } as never);
  const day = template('day', '08:00', '16:00');
  const night = template('night', '20:00', '08:00');
  const late = template('late', '16:00', '00:00');
  const catalog = new Map([day, night, late].map((t) => [t.id, t]));
  const cook = worker('w0');
  // Monday to Thursday of the week of 14 Dec: Friday, Saturday and Sunday are free.
  const mine = resolveRoster(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'].map((date, i) => ({
    id: `s${i}`, date, workerId: cook.id, templateId: day.id, location: '', status: 'Draft' as const,
  })), catalog, at);
  const ctx = buildCheckContext('2026-12-18', { weeklyRestDays: 2 }, at);

  it('counts the morning after an overnight shift as worked', () => {
    expect(checkEligibility(cook, night, mine, ctx)).toBe('weekly_rest');
  });

  it('keeps a shift that ends at midnight on its own day', () => {
    expect(checkEligibility(cook, late, mine, ctx)).toBeNull();
    expect(checkEligibility(cook, day, mine, ctx)).toBeNull();
  });

  it('refuses the shift that leaves one free day', () => {
    const withFriday = [...mine, ...resolveRoster([{ id: 'fri', date: '2026-12-18', workerId: cook.id, templateId: day.id, location: '', status: 'Draft' }], catalog, at)];
    expect(checkEligibility(cook, day, withFriday, buildCheckContext('2026-12-19', { weeklyRestDays: 2 }, at))).toBe('weekly_rest');
  });
});

// Codex review on PR 73: Brazil's days off go from 1 to 2 on 2026-12-16. A run for the week of
// 7 Dec resolved one number (1) and applied it to every week, so a Sunday night shift on 13 Dec,
// whose tail takes Monday 14 Dec, was allowed although that week then has 1 of its 2 days off.
describe('days off across a change of the law (Brazil, 2026-12-16)', () => {
  const loc = location('BR', 'America/Sao_Paulo');
  const sundayNight = template('night', '20:00', '04:00');
  const midday = template('mid', '10:00', '16:00');
  const cook = worker('w0');
  // 10:00 to 16:00 on Tuesday 15 to Saturday 19 Dec: Monday 14 and Sunday 20 are the two days off.
  const existingRoster: Shift[] = ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19'].map((date, i) => ({
    id: `e${i}`, date, workerId: cook.id, templateId: midday.id, location: '', status: 'Draft',
  }));
  const settings = autoAssignSettings('2026-12-07', loc);
  const input = {
    date: '2026-12-13', dates: ['2026-12-13'], templates: [sundayNight, midday], workers: [cook], existingRoster,
    constraints: settings.constraints, timeZone: settings.timeZone,
  };
  // The catalog keeps the midday template, so the existing shifts resolve (the scheduler passes every template).
  const onlyNight = { ...input, templates: [sundayNight], templateCatalog: [sundayNight, midday] };

  it('the oracle agrees the night would break the week of 14 Dec', () => {
    const night: ComplianceShift = { id: 'n', date: '2026-12-13', workerId: cook.id, templateId: sundayNight.id, location: '', status: 'Draft', template: sundayNight, worker: cook };
    const shifts: ComplianceShift[] = [...existingRoster.map((s) => ({ ...s, template: midday, worker: cook })), night];
    expect(violations(loc, shifts)).toContain('rest.weeklyDays');
  });

  it('checkEligibility refuses the Sunday night with the week of 7 Dec settings', () => {
    const at = timelineFor({ timeZone: 'America/Sao_Paulo' } as never);
    const catalog = new Map([sundayNight, midday].map((t) => [t.id, t]));
    const mine = resolveRoster(existingRoster, catalog, at);
    expect(checkEligibility(cook, sundayNight, mine, buildCheckContext('2026-12-13', settings.constraints, at))).toBe('weekly_rest');
  });

  it.each<Engine>(['greedy', 'ilp'])('auto-assign leaves the Sunday night open (%s)', async (engine) => {
    const result = engine === 'ilp' ? await optimizeAssignments(onlyNight, { solver: highs, timeLimitMs: 2000 }) : greedyAssign(onlyNight);
    expect(result.assignments).toEqual([]);
    // The model itself leaves it out; the final re-check drops nothing.
    if (engine === 'ilp') expect([result.solver?.engine, result.solver?.dropped]).toEqual(['ilp', 0]);
  });

  it('still gives the night when the week after keeps two days off', () => {
    // Without Saturday 19 Dec, the week of 14 Dec has Saturday and Sunday free after the night.
    const roomy = { ...onlyNight, existingRoster: existingRoster.slice(0, 4) };
    expect(greedyAssign(roomy).assignments).toHaveLength(1);
  });
});

describe('auto-assign over consecutive weeks (oracle: the compliance panel)', () => {
  jest.setTimeout(120_000);

  it.each<Engine>(['greedy', 'ilp'])('Berlin, two cooks, lunch and dinner: no weekly rest violation (%s)', async (engine) => {
    const loc = location('DE', 'Europe/Berlin');
    const { shifts, runs } = await assignWeeks(loc, [LUNCH, DINNER], [worker('a'), worker('b')], engine);
    expect(violations(loc, shifts)).not.toContain('rest.weekly');
    // Each cook works at most one 6 h shift a day (two would be 12 h, over the 10 h limit),
    // and a 35 h rest means a day without one, so 12 of the 14 positions is the most a week
    // allows. The third week reaches it, and the gaps say why the rest stay open.
    expect(runs[2].assignments).toHaveLength(12);
    expect(runs[2].unassigned.map((u) => u.reasonCode)).toEqual(['weekly_rest', 'weekly_rest']);
    if (engine === 'ilp') {
      // The model holds the weekly rest itself: nothing it proposes is dropped by the
      // re-check, and its bound proves the two open positions cannot be filled.
      for (const run of runs) {
        expect(run.solver?.engine).toBe('ilp');
        expect(run.solver?.dropped).toBe(0);
      }
      expect(shortfallProof(runs[2].assignments.length, runs[2].solver?.coverageBound)).toEqual({ kind: 'proven' });
    }
  });

  it('the ILP covers at least as many positions as the greedy', async () => {
    const loc = location('FR', 'Europe/Paris');
    const workers = [worker('a'), worker('b'), worker('c')];
    const greedy = await assignWeeks(loc, [LUNCH, DINNER], workers, 'greedy');
    const ilp = await assignWeeks(loc, [LUNCH, DINNER], workers, 'ilp');
    expect(ilp.shifts.length).toBeGreaterThanOrEqual(greedy.shifts.length);
    expect(violations(loc, ilp.shifts)).not.toContain('rest.weekly');
    for (const run of ilp.runs) expect(run.solver?.dropped).toBe(0);
  });

  it('random teams and templates: the ILP never breaks weekly rest, drops nothing and never covers less', async () => {
    let seed = 0x5eed125;
    const rng = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (min: number, max: number) => min + Math.floor(rng() * (max - min + 1));
    const hhmm = (h: number) => `${String(h % 24).padStart(2, '0')}:00`;
    const codes = ['DE', 'FR', 'NL', 'PE', 'BR', 'IT'];
    const zones: Record<string, string> = { DE: 'Europe/Berlin', FR: 'Europe/Paris', NL: 'Europe/Amsterdam', PE: 'America/Lima', BR: 'America/Sao_Paulo', IT: 'Europe/Rome' };
    for (let round = 0; round < 12; round++) {
      const code = codes[round % codes.length];
      const loc = location(code, zones[code]);
      const templates = Array.from({ length: int(1, 3) }, (_, i) => {
        const start = int(5, 20);
        return template(`t${i}`, hhmm(start), hhmm(start + int(4, 10)), int(1, 2));
      });
      const team = Array.from({ length: int(2, 4) }, (_, i) => worker(`w${i}`));
      const greedy = await assignWeeks(loc, templates, team, 'greedy');
      const ilp = await assignWeeks(loc, templates, team, 'ilp');
      const label = { round, code, templates: templates.map((t) => `${t.start}-${t.end}x${t.coverage}`), team: team.length };
      expect({ ...label, rules: violations(loc, ilp.shifts).filter((r) => r.startsWith('rest.weekly')) }).toEqual({ ...label, rules: [] });
      expect({ ...label, dropped: ilp.runs.map((r) => r.solver?.dropped) }).toEqual({ ...label, dropped: [0, 0, 0] });
      // Week by week each ILP run sees the same history as the greedy only in week one.
      expect(ilp.runs[0].assignments.length).toBeGreaterThanOrEqual(greedy.runs[0].assignments.length);
    }
  });

  it.each<Engine>(['greedy', 'ilp'])('São Paulo keeps two whole days off from the week of 14 Dec (%s)', async (engine) => {
    const loc = location('BR', 'America/Sao_Paulo');
    const { shifts } = await assignWeeks(loc, [LUNCH, DINNER], [worker('a'), worker('b'), worker('c')], engine);
    const rules = violations(loc, shifts);
    expect(rules).not.toContain('rest.weeklyDays');
    expect(rules).not.toContain('rest.weekly');
  });

  // Every pack where a missing weekly rest is a violation, on three team shapes.
  const SHAPES: { name: string; templates: ShiftTemplate[]; team: number }[] = [
    { name: 'split day', templates: [LUNCH, DINNER], team: 2 },
    { name: 'long day', templates: [template('open', '07:00', '15:00'), template('close', '15:00', '23:00')], team: 3 },
    { name: 'day and night', templates: [template('day', '08:00', '20:00'), template('night', '20:00', '08:00')], team: 3 },
  ];
  const packs = JURISDICTIONS.filter((j) => {
    const c = legalConstraintsFor(j.code, WEEKS[1]);
    return c.weeklyRestHours !== undefined || c.weeklyRestDays !== undefined;
  });

  it('applies to the packs it should', () => {
    const codes = packs.map((j) => j.code);
    for (const code of ['EU', 'DE', 'FR', 'IT', 'NL', 'PE', 'MX', 'BR', 'AR']) expect(codes).toContain(code);
    expect(codes).not.toContain('ES');
  });

  it.each(packs.map((j) => [j.code, j.timeZone ?? 'UTC'] as const))('%s: greedy output has no weekly rest violation', async (code, tz) => {
    const loc = location(code, tz);
    for (const shape of SHAPES) {
      const team = Array.from({ length: shape.team }, (_, i) => worker(`w${i}`));
      const { shifts } = await assignWeeks(loc, shape.templates, team, 'greedy');
      const rules = violations(loc, shifts);
      expect({ shape: shape.name, rules: rules.filter((r) => r.startsWith('rest.weekly')) }).toEqual({ shape: shape.name, rules: [] });
    }
  });
});
