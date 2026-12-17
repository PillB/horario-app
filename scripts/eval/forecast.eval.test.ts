/**
 * Forecast evaluation report (CHG-113): out-of-sample accuracy and calibration of the
 * whole pipeline (services/forecasting/evaluation.ts) on
 *   1. simulated businesses with a known truth (scripts/eval/dgp.ts), against the oracle
 *      that knows the true distribution, and
 *   2. a public real daily-demand series (UCI Bike Sharing, CC BY 4.0), turned into staff
 *      counts at one person per 150 rentals.
 *
 *   npm run eval:forecast          prints the tables, writes scripts/eval/results/forecast.json
 *
 * Each series is also forecast by strong comparison models (testUtils/baselines.ts: Theta,
 * the M4 "Comb" benchmark, an equal-weight combination of the app's models), CHG-117.
 *
 * The gates at the end fail the run when the pipeline loses to seasonal naive, or falls more
 * than 10 % behind the best comparison model.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  bootstrapMean,
  calibrationReport,
  holdoutRun,
  pinballLoss,
  DEFAULT_HOLDOUT,
  DEFAULT_EVAL_OPTIONS,
  type CalibrationReport,
  type HoldoutRun,
  type MeanInterval,
} from '@/services/forecasting/evaluation';
import { DGPS, generate, trueQuantile, type Dgp } from '@/services/forecasting/testUtils/dgp';
import { BASELINES } from '@/services/forecasting/testUtils/baselines';
import { seasonalNaiveScale } from '@/services/forecasting/selection';
import bike from './data/bikeSharingDaily.json';

const SEEDS = Number(process.env.EVAL_SEEDS ?? 12);
/**
 * First seed of the simulated rows (CHG-136). A change chosen by looking at seeds 0..11 is
 * confirmed on seeds it was not chosen on: `EVAL_SEED_OFFSET=100 EVAL_SEEDS=24`. Such a run
 * writes its report to the system's temp folder, not to results/forecast.json.
 */
const SEED_OFFSET = Number(process.env.EVAL_SEED_OFFSET ?? 0);
const LENGTHS = [120, 365];
const LEVEL = DEFAULT_EVAL_OPTIONS.serviceLevel;

type Row = {
  name: string;
  description: string;
  history: number | string;
  report: CalibrationReport;
  oracle?: { plannedHit: number; pinball: number; meanOverstaff: number };
  /** Out-of-sample MASE of each comparison forecaster on the same origins (CHG-117). */
  baselines: Record<string, number>;
  /**
   * Pipeline MASE minus the best comparison model's, with a 95 % bootstrap interval
   * (CHG-142): over seeds (independent series) for simulated rows, over origins for a
   * real series (overlapping, so that interval is too narrow). Below 0: the pipeline is better.
   */
  vsBest: { baseline: string; delta: MeanInterval };
};

const avg = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / values.length;

/** MASE of a comparison forecaster at each of the run's origins. */
function baselinePerOrigin(forecaster: (typeof BASELINES)[string], run: HoldoutRun, y: number[], horizon: number): number[] {
  return run.origins.map(({ origin }) => {
    const train = y.slice(0, origin);
    const f = forecaster(train, horizon).map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
    let abs = 0;
    for (let h = 0; h < horizon; h += 1) abs += Math.abs(y[origin + h] - f[h]);
    return abs / horizon / seasonalNaiveScale(train);
  });
}

/** The pipeline's MASE at each of the run's origins. */
const pipelinePerOrigin = (run: HoldoutRun): number[] =>
  run.origins.map(({ origin }) => calibrationReport([{ points: run.points.filter((p) => p.origin === origin), origins: [] }]).mase);

/**
 * MASE of each comparison forecaster (mean over origins, then over runs), and the pipeline
 * against the best of them with a bootstrap interval: units are runs, or origins for one run.
 */
function compareWithBaselines(runs: { run: HoldoutRun; y: number[] }[], horizon: number) {
  const perUnit: Record<string, number[]> = {};
  const means: Record<string, number> = {};
  for (const [name, forecaster] of Object.entries(BASELINES)) {
    const perRun = runs.map(({ run, y }) => baselinePerOrigin(forecaster, run, y, horizon));
    means[name] = avg(perRun.map(avg));
    perUnit[name] = runs.length > 1 ? perRun.map(avg) : perRun[0];
  }
  const pipeline = runs.length > 1 ? runs.map(({ run }) => avg(pipelinePerOrigin(run))) : pipelinePerOrigin(runs[0].run);
  const best = Object.keys(means).reduce((a, b) => (means[b] < means[a] ? b : a));
  const delta = bootstrapMean(pipeline.map((m, i) => m - perUnit[best][i]));
  return { baselines: means, vsBest: { baseline: best, delta } };
}

/** What a forecaster that knew the true distribution would have planned on the same days. */
function oracleScores(dgp: Dgp, n: number, runs: { run: HoldoutRun; y: number[] }[]) {
  let hits = 0;
  let loss = 0;
  let over = 0;
  let count = 0;
  for (const { run, y } of runs) {
    for (const p of run.points) {
      const t = p.origin + p.h - 1;
      const q = trueQuantile(dgp, t, n, LEVEL);
      hits += y[t] <= q ? 1 : 0;
      loss += pinballLoss(y[t], q, LEVEL);
      over += q - y[t];
      count += 1;
    }
  }
  return { plannedHit: hits / count, pinball: loss / count, meanOverstaff: over / count };
}

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
const signed = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(3)}`;
const f2 = (x: number | null) => (x === null || Number.isNaN(x) ? '—' : x.toFixed(2));

function format(rows: Row[]): string {
  const head = ['series', 'days', 'MASE', 'naive', ...Object.keys(BASELINES), 'vs best [95% CI]', 'skill', 'reported', 'cov80 [95% CI]', 'width', 'P80 hit [95% CI]', 'oracle hit', 'pinball', 'oracle', 'overstaff', 'oracle'];
  const lines = rows.map((r) => {
    const x = r.report;
    return [
      r.name,
      String(r.history),
      f2(x.mase),
      f2(x.naiveMase),
      ...Object.keys(BASELINES).map((b) => f2(r.baselines[b])),
      `${signed(r.vsBest.delta.mean)} [${signed(r.vsBest.delta.ci95[0])}, ${signed(r.vsBest.delta.ci95[1])}] ${r.vsBest.baseline}`,
      pct(x.skill),
      f2(x.reportedMase),
      `${pct(x.coverage.rate)} [${pct(x.coverage.ci95[0])}–${pct(x.coverage.ci95[1])}]`,
      f2(x.meanWidth),
      `${pct(x.plannedHit.rate)} [${pct(x.plannedHit.ci95[0])}–${pct(x.plannedHit.ci95[1])}]`,
      r.oracle ? pct(r.oracle.plannedHit) : '—',
      f2(x.pinball),
      r.oracle ? f2(r.oracle.pinball) : '—',
      f2(x.meanOverstaff),
      r.oracle ? f2(r.oracle.meanOverstaff) : '—',
    ].join(' | ');
  });
  return [head.join(' | '), ...lines].join('\n');
}

test('forecast evaluation', () => {
  const rows: Row[] = [];
  for (const dgp of DGPS) {
    for (const n of LENGTHS) {
      const runs = Array.from({ length: SEEDS }, (_, s) => {
        const y = generate(dgp, n, 1000 * (SEED_OFFSET + s) + n);
        return { y, run: holdoutRun(y, DEFAULT_HOLDOUT, DEFAULT_EVAL_OPTIONS) };
      });
      rows.push({
        name: dgp.name,
        description: dgp.description,
        history: n,
        report: calibrationReport(runs.map((r) => r.run)),
        oracle: oracleScores(dgp, n, runs),
        ...compareWithBaselines(runs, DEFAULT_HOLDOUT.horizon),
      });
    }
  }
  for (const column of ['casual', 'cnt'] as const) {
    const y = (bike[column] as number[]).map((v) => Math.ceil(v / 150));
    const run = holdoutRun(y, { origins: 52, step: 7, horizon: 14 }, DEFAULT_EVAL_OPTIONS);
    rows.push({
      name: `bike-${column}`,
      description: `UCI Bike Sharing ${column === 'casual' ? 'casual riders (weekend peak)' : 'all rentals'}, staff = ceil(rentals / 150), 52 weekly origins over 2012`,
      history: '2 years',
      report: calibrationReport([run]),
      ...compareWithBaselines([{ run, y }], 14),
    });
  }
  console.log(`Forecast evaluation, ${SEEDS} seeds per simulated row from seed ${SEED_OFFSET}, holdout ${JSON.stringify(DEFAULT_HOLDOUT)}\n${format(rows)}`);
  // A confirmation run writes into a fresh private folder (mkdtemp, mode 0700), never a fixed
  // name in the shared temp folder, where another user could plant a link (CodeQL, PR 85).
  const out = SEED_OFFSET === 0
    ? path.join(__dirname, 'results', 'forecast.json')
    : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'horario-forecast-eval-')), `forecast-seed${SEED_OFFSET}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (SEED_OFFSET !== 0) console.log(`Confirmation report: ${out}`);
  fs.writeFileSync(out, `${JSON.stringify({ seeds: SEEDS, ...(SEED_OFFSET ? { seedOffset: SEED_OFFSET } : {}), holdout: DEFAULT_HOLDOUT, options: { intervalLevel: DEFAULT_EVAL_OPTIONS.intervalLevel, serviceLevel: LEVEL }, rows }, null, 1)}\n`);
  // Gate: every series is forecast better than repeating last week, out of sample. The
  // calibration band itself is gated in services/forecasting/__tests__/evaluation.test.ts.
  expect(rows.filter((r) => !(r.report.skill > 0)).map((r) => `${r.name} ${r.history}: skill ${(100 * r.report.skill).toFixed(1)}%`)).toEqual([]);
  // Gate (CHG-117): the pipeline stays within 10 % of the best strong comparison model
  // (Theta, M4 Comb, equal-weight combination) on every series. Measured worst: 4.3 % behind
  // the combination on real bike demand before CHG-136; since then 3.7 % behind Theta on the
  // 365-day level shift (bike-casual is now ahead of all three).
  const behind = rows
    .map((r) => ({ r, best: Math.min(...Object.values(r.baselines)) }))
    .filter(({ r, best }) => r.report.mase > 1.1 * best)
    .map(({ r, best }) => `${r.name} ${r.history}: MASE ${r.report.mase.toFixed(3)} vs best baseline ${best.toFixed(3)}`);
  expect(behind).toEqual([]);
}, 1_200_000);
