/**
 * A stored shift fills its position (CHG-154). The 2026-12-25 walkthrough ran
 * "Assign the week" on a week that was already filled and published: both engines
 * suggested a second person for all 15 shifts (each needed one), and on the 20 Dec
 * walk a full week reported 35 open shifts. Expected values are worked by hand.
 */
import { assignShifts, filledBefore, type AssignmentInput } from '../shiftAssigner';
import { createHighsSolver, type HighsModule } from '../optimizer/highsSolver';
import { greedyAssign, optimizeAssignments } from '../optimizer/shiftOptimizer';
import type { Shift, ShiftTemplate } from '@/utils/schedulerMetrics';
import type { Worker } from '@/types/scheduler';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const loadHighs = require('highs') as () => Promise<HighsModule>;
const highs = createHighsSolver(loadHighs);

const MON = '2026-12-28';
const TUE = '2026-12-29';
const TZ = 'America/Lima';
const tpl = (id: string, coverage = 1): ShiftTemplate => ({ id, name: id, role: 'Barista', start: '07:00', end: '14:00', coverage });
const allDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => ({ day, from: '06:00', to: '22:00' }));
const person = (id: string): Worker => ({ id, displayId: id, name: id, role: 'Barista', skills: [], availability: allDays });
const stored = (workerId: string, date: string, templateId = 'am', location = ''): Shift => ({
  id: `s-${workerId}-${date}-${templateId}`, date, workerId, templateId, location, status: 'Published', notified: false,
});

const base = (over: Partial<AssignmentInput>): AssignmentInput => ({
  date: MON, timeZone: TZ, templates: [tpl('am')], workers: [person('lucia'), person('diego')], existingRoster: [], ...over,
});

const engines = {
  greedy: async (input: AssignmentInput & { dates?: string[] }) => greedyAssign(input),
  exact: async (input: AssignmentInput & { dates?: string[] }) => {
    const result = await optimizeAssignments(input, { solver: highs });
    expect(result.solver.fallbackReason).toBeUndefined();
    return result;
  },
};

describe.each(Object.entries(engines))('%s engine: stored shifts fill positions', (_name, run) => {
  it('suggests nobody for a slot a stored shift already fills', async () => {
    const result = await run(base({ existingRoster: [stored('lucia', MON)] }));
    expect(result.assignments).toEqual([]);
    expect(result.unassigned).toEqual([]);
  });

  it('fills only the open position of a slot that needs two', async () => {
    const result = await run(base({ templates: [tpl('am', 2)], existingRoster: [stored('lucia', MON)] }));
    expect(result.assignments).toEqual([{ date: MON, templateId: 'am', workerId: 'diego' }]);
    expect(result.unassigned).toEqual([]);
  });

  it('reports the shortfall with the stored shift counted', async () => {
    const result = await run(base({ templates: [tpl('am', 3)], existingRoster: [stored('lucia', MON)] }));
    expect(result.assignments).toEqual([{ date: MON, templateId: 'am', workerId: 'diego' }]);
    expect(result.unassigned.map(({ required, assigned, missing }) => ({ required, assigned, missing }))).toEqual([
      { required: 3, assigned: 2, missing: 1 },
    ]);
  });

  it('over a week, fills the day without a stored shift and leaves the stored day alone', async () => {
    const result = await run({ ...base({ existingRoster: [stored('lucia', TUE)] }), dates: [MON, TUE] });
    expect(result.assignments.map((a) => a.date)).toEqual([MON]);
    expect(result.unassigned).toEqual([]);
  });

  it('a shift at another location does not fill this location’s position', async () => {
    const result = await run(base({ existingRoster: [stored('lucia', MON, 'am', 'loc-a')], coverageLocation: 'loc-b' }));
    expect(result.assignments).toEqual([{ date: MON, templateId: 'am', workerId: 'diego' }]);
  });
});

describe('filledBefore', () => {
  const roster = [stored('a', MON, 'am', 'loc-a'), stored('b', MON, 'am', ''), stored('c', TUE, 'am', 'loc-a'), stored('d', MON, 'pm', 'loc-a')];
  it('counts the slot’s shifts at the location or without one', () => {
    expect(filledBefore(roster, MON, 'am', 'loc-a')).toBe(2);
    expect(filledBefore(roster, MON, 'am', 'loc-b')).toBe(1);
    expect(filledBefore(roster, MON, 'am', '')).toBe(2);
    expect(filledBefore(roster, MON, 'am')).toBe(2);
    expect(filledBefore(roster, MON, 'pm', 'loc-a')).toBe(1);
    expect(filledBefore([], MON, 'am')).toBe(0);
  });
  it('the single-date greedy agrees', () => {
    expect(assignShifts(base({ existingRoster: [stored('lucia', MON)] })).assignments).toEqual([]);
  });
});
