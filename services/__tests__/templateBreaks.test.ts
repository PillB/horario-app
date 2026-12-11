/**
 * CHG-128: a shift template can plan one break, paid or unpaid.
 *
 * Before, a template had no break, so the compliance panel flagged a missing break on
 * every long shift (Peru: 45 min of refrigerio after 6 h, D.S. 007-2002-TR art. 7) and
 * counted the whole span as work, so a 08:00–17:00 shift with its lunch read as 9 h and
 * one hour of overtime. The oracle is the labor engine (evaluateCompliance, weekLaborCost,
 * evaluateShifts); auto-assign must count hours the way the engine does.
 */
import {
  buildCheckContext,
  checkEligibility,
  shiftInterval,
  timelineFor,
  type LaborConstraints,
} from '../shiftAssigner';
import { createHighsSolver, type HighsModule } from '../optimizer/highsSolver';
import { greedyAssign, optimizeAssignments } from '../optimizer/shiftOptimizer';
import { evaluateCompliance, type ComplianceShift } from '@/hooks/useCompliance';
import { shiftHours } from '@/hooks/useAnalytics';
import { computeBurnoutRisks } from '@/hooks/useCapacityForecast';
import { readTemplateForm } from '@/hooks/useSchedulerHandlers';
import { evaluateShifts } from '@/services/labor/engine';
import { weekLaborCost } from '@/services/labor/laborCost';
import type { DbRosterShift, DbShiftTemplate, DbWorker } from '@/services/rosterService';
import type { Worker } from '@/types/scheduler';
import { autoAssignSettings } from '@/utils/autoAssignSettings';
import { addDaysToKey, isoWeekDates, todayKey } from '@/utils/dateKeys';
import type { BusinessLocation } from '@/utils/locationValidation';
import type { ShiftTemplate } from '@/utils/schedulerMetrics';
import { validateShiftTemplateInput } from '@/utils/schedulingValidation';
import {
  breakOffset,
  plannedBreak,
  readBreakForm,
  spanWorked,
  subtractBreaks,
  suggestBreakStart,
  templateLaborShift,
  workedWallMinutes,
} from '@/utils/shiftBreak';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const highs = createHighsSolver(require('highs') as () => Promise<HighsModule>);

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const worker = (id: string): Worker => ({
  id, displayId: id, name: id, role: 'Cook', skills: [], availability: DAYS.map((day) => ({ day, from: '00:00', to: '23:59' })),
});
const tpl = (id: string, start: string, end: string, extra: Partial<ShiftTemplate> = {}): ShiftTemplate => ({
  id, name: id, role: 'Cook', start, end, coverage: 1, ...extra,
});
const location = (jurisdictionCode: string, timeZone: string): BusinessLocation => ({
  id: '00000000-0000-0000-0000-0000000000f1', name: 'Shop', countryCode: jurisdictionCode.slice(0, 2), regionCode: null, cityCode: null,
  jurisdictionCode, timeZone, industry: 'full_service_restaurant', employerHeadcount: null, locationsCount: null, detectedHint: null,
  overrides: [], confirmedBy: 'user_a', confirmedAt: '2026-10-20T00:00:00Z',
});
const LIMA = location('PE', 'America/Lima');
const MEXICO = location('MX', 'America/Mexico_City');

const shiftOn = (date: string, template: ShiftTemplate, id = `s-${date}`): ComplianceShift => ({
  id, date, workerId: 'ana', templateId: template.id, location: '', status: 'Draft', template, worker: worker('ana'),
});
const rules = (shifts: ComplianceShift[], loc: BusinessLocation, weekStart: string): string[] => {
  const r = evaluateCompliance({ shifts, locations: [loc], locationsLoaded: true, weekStart });
  return r.findings.map((f) => f.rule);
};

describe('where a break fits', () => {
  it.each([
    ['09:00', '17:00', '13:00', 30, 240],
    ['22:00', '06:00', '02:00', 45, 240], // after midnight in a night shift
    ['22:00', '06:00', '23:00', 60, 60],
    ['18:00', '00:00', '23:00', 59, 300],
  ])('%s–%s with %s for %i min starts %i min in', (start, end, at, minutes, offset) => {
    expect(breakOffset(start, end, at, minutes)).toBe(offset);
  });

  it.each([
    ['09:00', '17:00', '09:00', 30], // starts with the shift
    ['09:00', '17:00', '16:30', 30], // ends with the shift
    ['09:00', '17:00', '08:00', 30], // before the start reads as the next day
    ['22:00', '06:00', '05:45', 30], // runs past the end
  ])('%s–%s refuses %s for %i min', (start, end, at, minutes) => {
    expect(breakOffset(start, end, at, minutes)).toBe('outside');
  });

  it('suggests the middle of the shift on a quarter hour, and every suggestion fits', () => {
    expect(suggestBreakStart('09:00', '17:00', 30)).toBe('12:45');
    expect(suggestBreakStart('22:00', '06:00', 45)).toBe('01:30');
    expect(suggestBreakStart('00:00', '00:30', 29)).toBeNull();
    for (let s = 0; s < 1440; s += 35) {
      for (const length of [31, 90, 240, 600, 1439]) {
        for (const minutes of [5, 15, 30, 45, 60, 240]) {
          const start = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
          const e = (s + length) % 1440;
          const end = `${String(Math.floor(e / 60)).padStart(2, '0')}:${String(e % 60).padStart(2, '0')}`;
          const at = suggestBreakStart(start, end, minutes);
          if (minutes + 2 > length) expect(at).toBeNull();
          else expect(breakOffset(start, end, at as string, minutes)).not.toBe('outside');
        }
      }
    }
  });

  it('subtracts breaks from a span, clipping what lies outside it', () => {
    expect(subtractBreaks({ start: 0, end: 100 }, [{ start: 40, end: 60 }])).toEqual([{ start: 0, end: 40 }, { start: 60, end: 100 }]);
    expect(subtractBreaks({ start: 0, end: 100 }, [{ start: 90, end: 130 }, { start: -10, end: 5 }])).toEqual([{ start: 5, end: 90 }]);
    expect(spanWorked({ start: 0, end: 100, breaks: [{ start: 40, end: 60 }, { start: 50, end: 70 }] })).toBe(70);
  });

  it('counts an unpaid break out of the clock hours and a paid one in', () => {
    expect(workedWallMinutes(tpl('a', '08:00', '17:00', { breakMinutes: 60, breakStart: '13:00' }))).toBe(480);
    expect(workedWallMinutes(tpl('a', '08:00', '17:00', { breakMinutes: 60, breakStart: '13:00', breakPaid: true }))).toBe(540);
    expect(workedWallMinutes(tpl('a', '08:00', '17:00', { breakMinutes: 60, breakStart: '07:00' }))).toBe(540); // unreadable: ignored
    expect(plannedBreak(tpl('a', '08:00', '17:00', { breakMinutes: 0, breakStart: '13:00' }))).toBeNull();
  });
});

describe('the template validator (forms and proxy)', () => {
  const base = { name: 'Lunch', role: 'Cook', startTime: '08:00', endTime: '17:00', coverage: 1 };

  it('sends no break when no break field is given, so an edit keeps the stored one', () => {
    const r = validateShiftTemplateInput(base);
    expect(r.ok && 'break' in r.value).toBe(false);
  });

  it('reads 0 minutes as no break and a valid break as itself', () => {
    const none = validateShiftTemplateInput({ ...base, breakMinutes: 0, breakStart: null });
    expect(none.ok && none.value.break).toBeNull();
    const lunch = validateShiftTemplateInput({ ...base, breakMinutes: 45, breakStart: '13:00', breakPaid: true });
    expect(lunch.ok && lunch.value.break).toEqual({ minutes: 45, start: '13:00', paid: true });
  });

  it.each([
    [{ breakMinutes: 241, breakStart: '10:00' }, /0 to 240/],
    [{ breakMinutes: 30.5, breakStart: '10:00' }, /whole number/],
    [{ breakMinutes: 30 }, /breakStart must be HH:MM/],
    [{ breakMinutes: 0, breakStart: '13:00' }, /must be empty/],
    [{ breakMinutes: 30, breakStart: '16:45' }, /must start after 08:00 and end before 17:00/],
    [{ breakMinutes: 30, breakStart: '12:00', breakPaid: 'yes' }, /true or false/],
  ])('refuses %j', (fields, message) => {
    const r = validateShiftTemplateInput({ ...base, ...fields });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(message);
  });
});

describe('the template form', () => {
  const t = (key: string, params?: Record<string, string>) => `${key}${params ? JSON.stringify(params) : ''}`;
  const form = { name: 'Lunch', role: 'Cook', start: '08:00', end: '17:00', coverage: '1', breakMinutes: '0', breakStart: '', breakPaid: 'false' };

  it('fills an empty break start with the suggested time, which then shows in the list', () => {
    expect(readBreakForm({ ...form, breakMinutes: '60' }, '08:00', '17:00')).toEqual({ ok: true, value: { breakMinutes: 60, breakStart: '12:00', breakPaid: false } });
  });

  it('reads an empty minutes field as no break', () => {
    expect(readBreakForm({ ...form, breakMinutes: ' ', breakStart: '13:00' }, '08:00', '17:00')).toEqual({ ok: true, value: { breakMinutes: 0, breakStart: null, breakPaid: false } });
  });

  it.each([
    [{ breakMinutes: 'abc' }, 'scheduler.msg.breakMinutesFormat'],
    [{ breakMinutes: '-5' }, 'scheduler.msg.breakMinutesFormat'],
    [{ breakMinutes: '30', breakStart: '1:00' }, 'scheduler.msg.breakStartFormat'],
    [{ breakMinutes: '30', breakStart: '16:45' }, 'scheduler.msg.breakOutside'],
    [{ breakMinutes: '240', start: '08:00', end: '11:00' }, 'scheduler.msg.breakNoRoom'],
  ])('reports %j in the user language', (fields, key) => {
    const r = readTemplateForm({ ...form, ...fields }, t);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.startsWith(key)).toBe(true);
  });
});

describe('the compliance panel and labor cost read the break', () => {
  const lunch = tpl('lunch', '08:00', '17:00', { breakMinutes: 60, breakStart: '13:00' });
  const noBreak = tpl('nobreak', '08:00', '17:00');
  const monday = '2026-12-07';

  it('Peru: a 9 h shift without a break is flagged; with its lunch it is neither short of break nor overtime', () => {
    const without = rules([shiftOn(monday, noBreak)], LIMA, monday);
    expect(without).toEqual(expect.arrayContaining(['breaks.minimum', 'daily.overtime']));
    const withLunch = rules([shiftOn(monday, lunch)], LIMA, monday);
    expect(withLunch).not.toContain('breaks.minimum');
    expect(withLunch).not.toContain('daily.overtime');
  });

  it('a paid break counts as a break and as time worked', () => {
    const paid = rules([shiftOn(monday, { ...lunch, breakPaid: true })], LIMA, monday);
    expect(paid).not.toContain('breaks.minimum');
    expect(paid).toContain('daily.overtime');
  });

  it('labor cost pays the hours worked: 8 h with an unpaid lunch, 9 h with a paid one', () => {
    const cost = (template: ShiftTemplate) => weekLaborCost({
      shifts: [{ ...shiftOn(monday, template), worker: { ...worker('ana'), hourlyRate: 10 } as Worker }],
      locations: [LIMA], locationsLoaded: true, weekStart: monday,
    }).totals[0];
    expect(cost(lunch).hours).toBe(8);
    expect(cost(lunch).base).toBe(80);
    expect(cost({ ...lunch, breakPaid: true }).hours).toBe(9);
  });

  it('a DST night: auto-assign and the engine count the same hours worked', () => {
    // New York falls back at 02:00 on 2026-11-01: 22:00–06:00 lasts 9 h; the break at 02:00 is the first one.
    const night = tpl('night', '22:00', '06:00', { breakMinutes: 30, breakStart: '02:00' });
    const at = timelineFor({ date: '2026-10-31', templates: [night], workers: [], existingRoster: [], timeZone: 'America/New_York' });
    const assignerMinutes = spanWorked(shiftInterval(night, '2026-10-31', at));
    const engine = evaluateShifts(
      { jurisdiction: 'US-CA', timeZone: 'America/New_York' },
      { id: 'ana' },
      [templateLaborShift('s1', '2026-10-31', night, 'America/New_York')],
    );
    const engineMinutes = (engine.pay.regularHours + engine.pay.overtime.reduce((n, b) => n + b.hours, 0)) * 60;
    expect(assignerMinutes).toBe(510);
    expect(engineMinutes).toBeCloseTo(510, 6);
  });
});

describe('auto-assign counts the hours worked', () => {
  const lunch = tpl('lunch', '08:00', '17:00', { breakMinutes: 60, breakStart: '13:00' });
  const date = '2026-12-07';
  const constraints: LaborConstraints = { maxDailyHours: 8 };
  const eligible = (template: ShiftTemplate) => {
    const at = timelineFor({ date, templates: [template], workers: [], existingRoster: [], timeZone: 'America/Lima' });
    return checkEligibility(worker('ana'), template, [], buildCheckContext(date, constraints, at));
  };

  it('an 8 h day limit takes a 9 h shift with an unpaid hour of lunch, and refuses it without one or with a paid one', () => {
    expect(eligible(lunch)).toBeNull();
    expect(eligible(tpl('nobreak', '08:00', '17:00'))).toBe('max_hours');
    expect(eligible({ ...lunch, breakPaid: true })).toBe('max_hours');
  });

  it.each(['greedy', 'ilp'] as const)('%s: the solver and its final check agree on the break', async (engine) => {
    const input = { date, dates: [date], templates: [lunch], workers: [worker('ana')], existingRoster: [], constraints, timeZone: 'America/Lima' };
    const result = engine === 'ilp' ? await optimizeAssignments(input, { solver: highs, timeLimitMs: 4000 }) : greedyAssign(input);
    expect(result.assignments).toHaveLength(1);
    if (engine === 'ilp') expect(result.solver?.dropped ?? 0).toBe(0);
  });

  it.each(['greedy', 'ilp'] as const)('%s, Mexico: a 13 h shift with a 1 h unpaid break is 4 h of overtime, within the caps the panel checks', async (engine) => {
    const long = tpl('long', '07:00', '20:00', { breakMinutes: 60, breakStart: '13:00' });
    const dates = isoWeekDates('2026-12-07');
    const settings = autoAssignSettings(dates[0], MEXICO);
    const run = async (template: ShiftTemplate) => {
      const input = { date: dates[0], dates, templates: [template], workers: [worker('ana')], existingRoster: [], constraints: settings.constraints, timeZone: settings.timeZone };
      return engine === 'ilp' ? optimizeAssignments(input, { solver: highs, timeLimitMs: 4000 }) : greedyAssign(input);
    };
    const withBreak = await run(long);
    // 4 h of overtime a day and 9 h a week: two such days fit, a third would be 12 h.
    expect(withBreak.assignments).toHaveLength(2);
    const shifts = withBreak.assignments.map((a, i) => ({ ...shiftOn(a.date, long, `m${i}`) }));
    const panel = evaluateCompliance({ shifts, locations: [MEXICO], locationsLoaded: true, weekStart: dates[0] });
    expect(panel.byVerdict.violation.map((f) => f.rule)).toEqual([]);
    // Without the break the shift is 13 h worked, over the 12 h a day the law allows.
    expect((await run(tpl('long', '07:00', '20:00'))).assignments).toHaveLength(0);
  });
});

describe('hours charts', () => {
  it('the analytics chart counts an unpaid break out and a paid one in', () => {
    const t = { id: 't', accountId: 'a', name: 'N', role: 'R', startTime: '22:00', endTime: '06:00', coverage: 1 } as DbShiftTemplate;
    expect(shiftHours(t)).toBe(8);
    expect(shiftHours({ ...t, breakMinutes: 30, breakStart: '02:00' })).toBe(7.5);
    expect(shiftHours({ ...t, breakMinutes: 30, breakStart: '02:00', breakPaid: true })).toBe(8);
  });

  it('burnout risk counts overnight shifts and overnight availability (both read 0 h before)', () => {
    const yesterday = addDaysToKey(todayKey(), -1);
    const night = { id: 't', accountId: 'a', name: 'N', role: 'R', startTime: '22:00', endTime: '06:00', coverage: 1, breakMinutes: 30, breakStart: '02:00' } as DbShiftTemplate;
    const roster = [{ id: 'r', accountId: 'a', date: yesterday, workerId: 'w', templateId: 't', status: 'Published' }] as DbRosterShift[];
    const availability = [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ workerId: 'w', dayOfWeek, startTime: '21:00', endTime: '07:00' }));
    const [risk] = computeBurnoutRisks([{ id: 'w', name: 'Ana' } as DbWorker], roster, [night], availability, 6);
    expect(risk.assignedHours).toBe(7.5);
    expect(risk.availableHours).toBe(70);
  });
});
