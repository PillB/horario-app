/**
 * @jest-environment node
 *
 * One six-hourly QA round of the forecaster and the auto-assign solver (CHG-153).
 *
 *   QA_LEDGER=/mnt/project-files/qa/rounds/ledger.jsonl npm run qa:ml-round
 *
 * Takes the next unused seed block from the ledger, scores every simulated business
 * (services/forecasting/testUtils/dgp.ts) on QA_SEEDS fresh series and the solver on fresh
 * instances, appends one record, rewrites the report (ledger.md, ledger.html next to the
 * ledger) and fails with one sentence per problem when a solver property breaks or the
 * pooled data contradict a claim. Gates of the other checks of the round (tsc, jest, the
 * browser explorer) come in QA_CHECKS as JSON, {"jest": true, ...}, so their pass / fail
 * forecasts are scored in the same ledger.
 */
import { expect, test } from '@jest/globals';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { calibrationReport, holdoutRun, DEFAULT_HOLDOUT, DEFAULT_EVAL_OPTIONS } from '@/services/forecasting/evaluation';
import { DGPS, generate } from '@/services/forecasting/testUtils/dgp';
import { buildAssignmentModel, scoreSchedule } from '@/services/optimizer/assignmentModel';
import { optimizeAssignments } from '@/services/optimizer/shiftOptimizer';

import { greedyWeek, makeCase, solver } from '../benchmark/cases';
import { readIfPresent } from './files';
import { checkClaims, nextRound, parseOuterChecks, parseLedger, passChance, solverFailures, type ForecastRow, type RoundRecord, type SolverCase } from './ledger';
import { renderHtml, renderMarkdown } from './report';

const LEDGER = process.env.QA_LEDGER ?? path.join('test-results', 'qa', 'ledger.jsonl');
const SEEDS = Number(process.env.QA_SEEDS ?? 24);
const LENGTHS = [120, 365];
const SOLVER_SIZES = [10, 50];
const SOLVER_BUDGET_MS = 10_000;

const sha = () => {
  try {
    return execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
};

test('six-hourly QA round: forecaster and solver on fresh seeds', async () => {
  const records = parseLedger(readIfPresent(LEDGER) ?? '');
  const { round, seedOffset } = nextRound(records);
  // Read before the work: a malformed QA_CHECKS should fail in a second, not after the run.
  const outer = parseOuterChecks(process.env.QA_CHECKS);

  const forecast: ForecastRow[] = [];
  for (const dgp of DGPS) {
    for (const n of LENGTHS) {
      const series = Array.from({ length: SEEDS }, (_, s) => {
        const seed = seedOffset + s;
        const report = calibrationReport([holdoutRun(generate(dgp, n, 1000 * seed + n), DEFAULT_HOLDOUT, DEFAULT_EVAL_OPTIONS)]);
        return { seed, coverage: report.coverage.rate, plannedHit: report.plannedHit.rate, mase: report.mase, naiveMase: report.naiveMase };
      });
      forecast.push({ dgp: dgp.name, history: n, series });
    }
  }

  const solverCases: SolverCase[] = [];
  for (const workers of SOLVER_SIZES) {
    for (let i = 0; i < 2; i += 1) {
      const seed = seedOffset + 500 + i;
      const input = makeCase(workers, seed);
      const model = buildAssignmentModel(input);
      const greedy = scoreSchedule(model, greedyWeek(input));
      const t0 = performance.now();
      const week = await optimizeAssignments(input, { solver, timeLimitMs: SOLVER_BUDGET_MS });
      const ms = performance.now() - t0;
      solverCases.push({
        workers,
        seed,
        positions: model.slots.reduce((s, slot) => s + slot.required, 0),
        greedyFilled: greedy.filled,
        ilpFilled: scoreSchedule(model, week.assignments).filled,
        bound: week.solver.coverageBound ?? null,
        dropped: week.solver.dropped,
        ms,
        status: week.solver.engine === 'ilp' ? (week.solver.optimal ? 'optimal' : 'feasible') : `greedy:${week.solver.fallbackReason}`,
      });
    }
  }

  // Forecasts of each check come from the history only (records before this round), so
  // computing them here is the same as writing them down before the checks ran.
  const solverProblems = solverFailures(solverCases, SOLVER_BUDGET_MS + 5_000);
  const draft: RoundRecord = { round, at: new Date().toISOString(), sha: sha(), seedOffset, forecast, solver: solverCases, checks: [] };
  const claimAlarms = checkClaims([...records, draft]).filter((c) => c.verdict === 'below' || c.verdict === 'above');
  const outcomes: Record<string, boolean> = { ...outer, solver: solverProblems.length === 0, claims: claimAlarms.length === 0 };
  draft.checks = Object.entries(outcomes).map(([check, passed]) => ({ check, p: passChance(records, check), passed }));

  const all = [...records, draft];
  fs.mkdirSync(path.dirname(LEDGER), { recursive: true });
  fs.appendFileSync(LEDGER, `${JSON.stringify(draft)}\n`);
  const base = LEDGER.replace(/\.jsonl$/, '');
  fs.writeFileSync(`${base}.md`, renderMarkdown(all));
  fs.writeFileSync(`${base}.html`, renderHtml(all));
  console.log(`${renderMarkdown(all)}\nSolver: ${solverCases.map((c) => `${c.workers}w ${c.ilpFilled}/${c.positions} (greedy ${c.greedyFilled}, bound ${c.bound}) ${Math.round(c.ms)} ms ${c.status}`).join('; ')}\nLedger: ${LEDGER}`);

  expect(solverProblems).toEqual([]);
  expect(claimAlarms.map((a) => `${a.claim} on ${a.row}: pooled ${(100 * a.pooled.mean).toFixed(1)} % [${(100 * a.pooled.low).toFixed(1)}, ${(100 * a.pooled.high).toFixed(1)}] over ${a.pooled.n} series is ${a.verdict} the claim`)).toEqual([]);
}, 1_200_000);
