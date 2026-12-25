/**
 * Who can take a stored shift instead of its person (CHG-158). Oracles are worked out
 * by hand from the shifts below (Lima, no DST): Monday 2027-01-04.
 */
import { replacementOptions, type ReplacementInput } from '@/services/replacements';
import type { Worker } from '@/types/scheduler';
import type { Shift, ShiftTemplate } from '@/utils/schedulerMetrics';

const MON = '2027-01-04';
const TUE = '2027-01-05';
const allWeek = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => ({ day, from: '06:00', to: '23:59' }));
const person = (id: string, role = 'Barista', availability = allWeek): Worker => ({ id, displayId: id, name: id, role, skills: [], availability });
const am: ShiftTemplate = { id: 'am', name: 'AM', role: 'Barista', start: '07:00', end: '15:00', coverage: 2 };
const pm: ShiftTemplate = { id: 'pm', name: 'PM', role: 'Barista', start: '15:00', end: '23:00', coverage: 1 };
const shift = (id: string, workerId: string, templateId: string, date = MON): Shift => ({ id, date, workerId, templateId, location: '', status: 'Published' });

const sick = shift('s-ana', 'ana', 'am');
const base = (over: Partial<ReplacementInput> = {}): ReplacementInput => ({
  workers: [person('ana'), person('ben'), person('cruz'), person('dora'), person('eli', 'Cook')],
  existingRoster: [sick],
  templateCatalog: [am, pm],
  timeZone: 'America/Lima',
  ...over,
});
const view = (input: ReplacementInput) => replacementOptions(sick, input).map((o) => [o.worker.id, o.reason]);

describe('replacementOptions', () => {
  it('lists everyone else with the role, free people first, fewest hours first', () => {
    // ben already has the Tuesday PM (8 h), cruz and dora have nothing.
    const input = base({ existingRoster: [sick, shift('s-ben', 'ben', 'pm', TUE)] });
    expect(view(input)).toEqual([['cruz', null], ['dora', null], ['ben', null]]);
    expect(replacementOptions(sick, input).map((o) => o.weekHours)).toEqual([0, 0, 8]);
  });

  it('gives the rule each person would break, and puts them after the free ones', () => {
    const input = base({
      existingRoster: [sick, shift('s-ben', 'ben', 'am')], // ben is already on the same slot
      daysOff: [{ workerId: 'cruz', date: MON }],
      workers: [person('ana'), person('ben'), person('cruz'), person('dora', 'Barista', [{ day: 'Mon', from: '09:00', to: '17:00' }]), person('fito')],
    });
    expect(view(input)).toEqual([['fito', null], ['ben', 'overlap'], ['cruz', 'no_availability'], ['dora', 'no_availability']]);
  });

  it('holds the weekly hour cap, counting what the person already has that week', () => {
    // A 40 h weekly cap: dora has 4 other 8 h shifts (32 h); 32 + 8 = 40 fits, a fifth does not.
    const others = ['2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08'].map((d, i) => shift(`d${i}`, 'dora', 'am', d));
    const input = base({ existingRoster: [sick, ...others], constraints: { maxWeeklyHours: 40 } });
    expect(replacementOptions(sick, input).find((o) => o.worker.id === 'dora')).toMatchObject({ reason: null, weekHours: 32 });
    const full = base({ existingRoster: [sick, ...others, shift('d9', 'dora', 'am', '2027-01-09')], constraints: { maxWeeklyHours: 40 } });
    expect(replacementOptions(sick, full).find((o) => o.worker.id === 'dora')?.reason).toBe('max_hours');
  });

  it('holds the minimum rest between shifts', () => {
    // dora closed Sunday until 23:00; the Monday AM starts 07:00: 8 h of rest, the rule asks 12.
    const input = base({ existingRoster: [sick, shift('s-dora', 'dora', 'pm', '2027-01-03')], constraints: { minRestHoursBetweenShifts: 12 } });
    expect(replacementOptions(sick, input).find((o) => o.worker.id === 'dora')?.reason).toBe('min_rest');
  });

  it('returns nothing for a shift whose template is gone', () => {
    expect(replacementOptions(shift('x', 'ana', 'gone'), base())).toEqual([]);
  });
});
