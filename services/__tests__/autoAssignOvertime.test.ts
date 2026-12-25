/**
 * Soft overtime in the exact engine (CHG-154). On the 2026-12-25 walkthrough a café in
 * Lima with two baristas, a 07:00–14:00 and a 14:00–21:00 shift and three days got a plan
 * where each barista worked both shifts on one day (14 h, 6 h of overtime, 0 h rest),
 * although one shift a day each is just as even. Peru: 8 h a day is the ordinary limit and
 * the excess is paid overtime (Constitución art. 25; D.S. 007-2002-TR), so it is a soft cost.
 */
import { legalConstraintsFor } from '../labor/assignerConstraints';
import { buildAssignmentModel, scoreSchedule } from '../optimizer/assignmentModel';
import { createHighsSolver, type HighsModule } from '../optimizer/highsSolver';
import { optimizeAssignments, type OptimizeInput } from '../optimizer/shiftOptimizer';
import type { ShiftTemplate } from '@/utils/schedulerMetrics';
import type { Worker } from '@/types/scheduler';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const loadHighs = require('highs') as () => Promise<HighsModule>;
const highs = createHighsSolver(loadHighs);

const DAYS = ['2026-12-25', '2026-12-26', '2026-12-27'];
const tpl = (id: string, start: string, end: string): ShiftTemplate => ({ id, name: id, role: 'Barista', start, end, coverage: 1 });
const allDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => ({ day, from: '06:00', to: '22:00' }));
const person = (id: string): Worker => ({ id, displayId: id, name: id, role: 'Barista', skills: [], availability: allDays });

const cafe = (workers: Worker[]): OptimizeInput => ({
  date: DAYS[0],
  dates: DAYS,
  timeZone: 'America/Lima',
  templates: [tpl('am', '07:00', '14:00'), tpl('pm', '14:00', '21:00')],
  workers,
  existingRoster: [],
  constraints: legalConstraintsFor('PE', DAYS[0]),
});

const shiftsPerDay = (assignments: { workerId: string; date: string }[]) => {
  const count = new Map<string, number>();
  for (const a of assignments) count.set(`${a.workerId} ${a.date}`, (count.get(`${a.workerId} ${a.date}`) ?? 0) + 1);
  return [...count.entries()].filter(([, n]) => n > 1).map(([key]) => key);
};

describe('soft overtime (Peru 8 h a day)', () => {
  it('the Peru pack gives the ordinary daily hours to the assigner', () => {
    expect(legalConstraintsFor('PE', DAYS[0]).ordinaryDailyHours).toBe(8);
    // Spain's daily limit is a hard limit, so no soft value is added there.
    expect(legalConstraintsFor('ES', DAYS[0]).ordinaryDailyHours).toBeUndefined();
  });

  it('gives each barista one shift a day instead of 14-hour days', async () => {
    const result = await optimizeAssignments(cafe([person('lucia'), person('diego')]), { solver: highs });
    expect(result.solver.engine).toBe('ilp');
    expect(result.assignments).toHaveLength(6);
    expect(result.solver.stages.map((s) => s.kind)).toEqual(['coverage', 'fairness', 'overtime']);
    expect(shiftsPerDay(result.assignments)).toEqual([]);
    expect(result.solver.score.overtimeMinutes).toBe(0);
    expect(result.solver.score.spreadMinutes).toBe(0);
  });

  it('still fills both shifts when one person is the only barista, and counts the overtime', async () => {
    const result = await optimizeAssignments({ ...cafe([person('lucia')]), dates: [DAYS[0]] }, { solver: highs });
    expect(result.assignments).toHaveLength(2);
    // 2 × 7 h = 14 h, 6 h above 8 h.
    expect(result.solver.score.overtimeMinutes).toBe(360);
  });

  it('scores a plan by its minutes over the ordinary day, stored shifts included', () => {
    const input = { ...cafe([person('lucia'), person('diego')]), existingRoster: [
      { id: 's1', date: DAYS[0], workerId: 'lucia', templateId: 'am', location: '', status: 'Published' as const, notified: false },
    ] };
    const model = buildAssignmentModel(input);
    // Lucía stored on the morning; giving her the afternoon too makes 14 h.
    expect(scoreSchedule(model, [{ date: DAYS[0], templateId: 'pm', workerId: 'lucia' }]).overtimeMinutes).toBe(360);
    expect(scoreSchedule(model, [{ date: DAYS[0], templateId: 'pm', workerId: 'diego' }]).overtimeMinutes).toBe(0);
  });
});
