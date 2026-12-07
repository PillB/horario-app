/**
 * The last auto-assign run kept for browser tests and diagnostics, never in production (CHG-119),
 * and reported as a `solver_run` event everywhere, production included (CHG-123).
 */
import { trackEvent } from '../analytics';
import { recordSolverRun } from '../optimizer/autoAssignClient';

jest.mock('../analytics', () => ({ trackEvent: jest.fn().mockResolvedValue(undefined) }));
import type { OptimizedAssignmentResult } from '../optimizer/shiftOptimizer';

const result = {
  assignments: [{}, {}, {}],
  unassigned: [],
  solver: { engine: 'ilp', optimal: true, solveMs: 412.6, coverageBound: 3, stages: [], variables: 1, constraints: 1, dropped: 0 },
} as unknown as OptimizedAssignmentResult;

const g = globalThis as { __horarioLastSolve?: unknown };
const env = process.env.EXPO_PUBLIC_APP_ENV;
afterEach(() => {
  (trackEvent as jest.Mock).mockClear();
  process.env.EXPO_PUBLIC_APP_ENV = env;
  delete g.__horarioLastSolve;
});

it('keeps engine, times and bound outside production', () => {
  process.env.EXPO_PUBLIC_APP_ENV = 'development';
  expect(recordSolverRun(result, 1234.4)).toEqual({
    engine: 'ilp', fallbackReason: undefined, optimal: true, solveMs: 413, wallMs: 1234, positions: 3, coverageBound: 3,
  });
  expect(g.__horarioLastSolve).toMatchObject({ engine: 'ilp', wallMs: 1234 });
});

it('keeps nothing in a production build', () => {
  process.env.EXPO_PUBLIC_APP_ENV = 'production';
  expect(recordSolverRun(result, 10)).toBeNull();
  expect(g.__horarioLastSolve).toBeUndefined();
});

it('reports every run as a solver_run event, in production too, with numbers and codes only', () => {
  process.env.EXPO_PUBLIC_APP_ENV = 'production';
  recordSolverRun({ ...result, solver: { ...result.solver, engine: 'greedy', fallbackReason: 'timeout', optimal: false, coverageBound: undefined } } as never, 2500.2);
  expect(trackEvent).toHaveBeenCalledTimes(1);
  expect(trackEvent).toHaveBeenCalledWith('solver_run', {
    engine: 'greedy', fallback_reason: 'timeout', optimal: false, solve_ms: 413, wall_ms: 2500, positions: 3, coverage_bound: -1,
  });
});
