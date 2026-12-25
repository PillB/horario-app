/**
 * Auto-assign benchmark (CHG-085): greedy + 2-opt vs the HiGHS ILP, one week of shifts
 * for 10, 50 and 150 workers. Not part of `npm test` (ignored in the Jest config).
 *
 *   npm run bench:assign          (BENCH_DEBUG=1 also prints each day's solver stages)
 *
 * Runs in Node with the same HiGHS WebAssembly the browser worker loads (Node is
 * usually somewhat faster than a browser worker; treat browser times as unmeasured).
 * Modes:
 *   greedy      assignShifts day by day, each day seeing the earlier ones
 *   ilp/day     optimizeAssignments day by day (what the app does: one date per run)
 *   ilp/week    one model for all 7 days
 */
import { buildAssignmentModel, scoreSchedule, type OptimizeInput } from '@/services/optimizer/assignmentModel';
import { optimizeAssignments } from '@/services/optimizer/shiftOptimizer';
import fs from 'node:fs';
import path from 'node:path';
import type { Shift } from '@/utils/schedulerMetrics';
import { DATES, greedyWeek, makeCase, solver, toShifts } from './cases';

const ilpByDay = async (input: OptimizeInput, timeLimitMs: number) => {
  let roster: Shift[] = [];
  const all: { date: string; templateId: string; workerId: string }[] = [];
  const statuses = new Set<string>();
  let worst = 0;
  for (const date of DATES) {
    const t0 = performance.now();
    const result = await optimizeAssignments(
      { ...input, dates: undefined, date, existingRoster: roster, templateCatalog: input.templates },
      { solver, timeLimitMs },
    );
    worst = Math.max(worst, performance.now() - t0);
    if (process.env.BENCH_DEBUG) console.log(date, input.workers.length, JSON.stringify(result.solver.stages), result.solver.variables, result.solver.solveMs);
    statuses.add(result.solver.engine === 'ilp' ? (result.solver.optimal ? 'optimal' : 'feasible') : `greedy:${result.solver.fallbackReason}`);
    all.push(...result.assignments);
    roster = roster.concat(toShifts(result.assignments, date));
  }
  return { all, statuses: [...statuses].join('/'), worst };
};

const SIZES = (process.env.BENCH_SIZES ?? '10,50,150').split(',').map(Number);
const SEEDS = [1, 2];

type BenchRow = {
  workers: number;
  seed: number;
  positions: number;
  greedy: { filled: number; spreadHours: number; ms: number };
  ilpDay: { filled: number; spreadHours: number; ms: number; statuses: string };
  ilpWeek: { filled: number; spreadHours: number; ms: number; status: string; variables: number; constraints: number; coverageBound: number | null; dropped: number };
};

test('benchmark', async () => {
  await solver('Maximize\n obj: x\nSubject To\n c: x <= 1\nBinary\n x\nEnd', { timeLimitSeconds: 1 }); // warm up the WASM
  const rows: string[] = [];
  const results: BenchRow[] = [];
  const failures: string[] = [];
  for (const n of SIZES) {
    for (const seed of SEEDS) {
      const input = makeCase(n, seed * 1000 + n);
      const model = buildAssignmentModel(input);
      const positions = model.slots.reduce((sum, s) => sum + s.required, 0);

      let t0 = performance.now();
      const greedy = greedyWeek(input);
      const greedyMs = performance.now() - t0;
      const g = scoreSchedule(model, greedy);

      t0 = performance.now();
      const byDay = await ilpByDay(input, 2000);
      const dayMs = performance.now() - t0;
      const d = scoreSchedule(model, byDay.all);

      t0 = performance.now();
      const week = await optimizeAssignments(input, { solver, timeLimitMs: 10_000 });
      const weekMs = performance.now() - t0;
      const w = scoreSchedule(model, week.assignments);
      const weekStatus = week.solver.engine === 'ilp' ? (week.solver.optimal ? 'optimal' : 'feasible') : `greedy:${week.solver.fallbackReason}`;

      const h = (m: number) => (m / 60).toFixed(1);
      const bound = week.solver.coverageBound ?? null;
      results.push({
        workers: n,
        seed,
        positions,
        greedy: { filled: g.filled, spreadHours: g.spreadMinutes / 60, ms: greedyMs },
        ilpDay: { filled: d.filled, spreadHours: d.spreadMinutes / 60, ms: dayMs, statuses: byDay.statuses },
        ilpWeek: { filled: w.filled, spreadHours: w.spreadMinutes / 60, ms: weekMs, status: weekStatus, variables: week.solver.variables, constraints: week.solver.constraints, coverageBound: bound, dropped: week.solver.dropped },
      });
      // Gates (CHG-113): the week model is never worse than the greedy, never fills more than its
      // proven bound, the hard-constraint re-check drops nothing, and it answers within its budget.
      const tag = `${n} workers seed ${seed}`;
      if (w.filled < g.filled) failures.push(`${tag}: ilp/week filled ${w.filled} < greedy ${g.filled}`);
      if (bound !== null && w.filled > bound) failures.push(`${tag}: filled ${w.filled} above the proven bound ${bound}`);
      if (week.solver.dropped > 0) failures.push(`${tag}: re-check dropped ${week.solver.dropped} solver assignments`);
      if (weekMs > 10_000 + 5_000) failures.push(`${tag}: week run took ${weekMs.toFixed(0)} ms (budget 10 s + 5 s grace)`);
      rows.push(
        [
          `${n} workers seed ${seed}`.padEnd(20),
          `${positions} pos`.padEnd(8),
          `greedy ${g.filled} filled, spread ${h(g.spreadMinutes)} h, ${greedyMs.toFixed(0)} ms`.padEnd(44),
          `ilp/day ${d.filled}, ${h(d.spreadMinutes)} h, ${dayMs.toFixed(0)} ms (max day ${byDay.worst.toFixed(0)} ms, ${byDay.statuses})`.padEnd(70),
          `ilp/week ${w.filled}${bound !== null ? ` of at most ${bound}` : ''}, ${h(w.spreadMinutes)} h, ${weekMs.toFixed(0)} ms (${weekStatus}, ${week.solver.variables} vars, ${week.solver.constraints} rows)`,
        ].join(' | '),
      );
    }
  }
  console.log(['Auto-assign benchmark (Node, HiGHS WASM single-threaded)', ...rows].join('\n'));
  const out = path.join(__dirname, 'results', 'autoAssign.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify({ node: process.version, sizes: SIZES, seeds: SEEDS, results }, null, 1)}\n`);
  expect(failures).toEqual([]);
}, 600_000);
