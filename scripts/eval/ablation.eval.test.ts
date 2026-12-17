/**
 * Ablation study of the forecasting pipeline (CHG-142): each component removed in turn,
 * scored out of sample on the same series and origins as `forecast.eval.test.ts`, against
 * the full pipeline. Differences are paired (same series, same seed) with a stratified
 * 95 % bootstrap interval over the simulated series (12 seeds × 12 rows, independent
 * series); the two real bike series are reported apart, without an interval, because one
 * series gives correlated origins.
 *
 *   npm run eval:forecast     also writes scripts/eval/results/ablation.json
 *
 * Gate: every component must earn its place. A component is dead weight, and fails the
 * run, when removing it lowers both pinball loss and over-staffing over the simulated
 * series (whole 95 % interval below zero) and raises pinball loss on no simulated row and
 * on neither real series: the pipeline would be better without it everywhere it was
 * measured. A component that helps on some rows and costs on others (insurance, such as
 * recency weights against a jump in demand) is a trade-off, reported, not failed.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  bootstrapMean,
  calibrationReport,
  holdoutRun,
  DEFAULT_HOLDOUT,
  DEFAULT_EVAL_OPTIONS,
  type CalibrationReport,
  type MeanInterval,
} from '@/services/forecasting/evaluation';
import type { SeriesForecastOptions } from '@/services/forecasting/selection';
import { DGPS, generate } from '@/services/forecasting/testUtils/dgp';
import bike from './data/bikeSharingDaily.json';

const SEEDS = Number(process.env.EVAL_SEEDS ?? 12);
const LENGTHS = [120, 365];

/** What each variant removes from the full pipeline. */
const VARIANTS: { name: string; removes: string; options: Partial<SeriesForecastOptions> }[] = [
  { name: 'full', removes: 'nothing', options: {} },
  { name: 'no-change-point', removes: 'the level-shift check (CHG-116)', options: { changePoint: false } },
  { name: 'no-recency-weights', removes: 'newer backtest errors weighing more (CHG-114)', options: { errorHalfLife: Infinity } },
  { name: 'no-weekday-intervals', removes: 'weekday-aware interval quantiles (CHG-087)', options: { weekdayIntervals: false } },
  { name: 'no-combination', removes: 'the weekday profile / Theta / Holt-Winters combination as a candidate (CHG-136)', options: { models: ['seasonalNaive', 'dowProfile', 'holtWinters'] } },
  { name: 'weekday-profile-only', removes: 'model selection: weekday profile always', options: { models: ['dowProfile'] } },
  { name: 'holt-winters-only', removes: 'model selection: Holt-Winters always', options: { models: ['holtWinters'] } },
  { name: 'seasonal-naive-only', removes: 'every model but repeating last week', options: { models: ['seasonalNaive'] } },
];

const METRICS = ['mase', 'pinball', 'overstaff', 'planHit', 'coverage'] as const;
type Metric = (typeof METRICS)[number];
const metricsOf = (r: CalibrationReport): Record<Metric, number> => ({
  mase: r.mase,
  pinball: r.pinball,
  overstaff: r.meanOverstaff,
  planHit: r.plannedHit.rate,
  coverage: r.coverage.rate,
});

type Unit = { stratum: string; metrics: Record<string, Record<Metric, number>> };

const signed = (x: number, digits = 3) => `${x >= 0 ? '+' : ''}${x.toFixed(digits)}`;
const interval = (d: MeanInterval) => `${signed(d.mean)} [${signed(d.ci95[0])}, ${signed(d.ci95[1])}]`;

test('forecast ablation', () => {
  const simulated: Unit[] = [];
  for (const dgp of DGPS) {
    for (const n of LENGTHS) {
      for (let s = 0; s < SEEDS; s += 1) {
        const y = generate(dgp, n, 1000 * s + n);
        const metrics: Unit['metrics'] = {};
        for (const v of VARIANTS) {
          metrics[v.name] = metricsOf(calibrationReport([holdoutRun(y, DEFAULT_HOLDOUT, { ...DEFAULT_EVAL_OPTIONS, ...v.options })]));
        }
        simulated.push({ stratum: `${dgp.name}-${n}`, metrics });
      }
    }
  }
  const real: Record<string, Unit['metrics']> = {};
  for (const column of ['casual', 'cnt'] as const) {
    const y = (bike[column] as number[]).map((v) => Math.ceil(v / 150));
    real[`bike-${column}`] = Object.fromEntries(
      VARIANTS.map((v) => [v.name, metricsOf(calibrationReport([holdoutRun(y, { origins: 52, step: 7, horizon: 14 }, { ...DEFAULT_EVAL_OPTIONS, ...v.options })]))]),
    );
  }

  const strata = simulated.map((u) => u.stratum);
  const results = VARIANTS.map((v) => {
    const full = simulated.map((u) => u.metrics.full);
    const mine = simulated.map((u) => u.metrics[v.name]);
    const simulatedMean = Object.fromEntries(METRICS.map((m) => [m, mine.reduce((a, x) => a + x[m], 0) / mine.length])) as Record<Metric, number>;
    const delta = Object.fromEntries(
      METRICS.map((m) => [m, bootstrapMean(mine.map((x, i) => x[m] - full[i][m]), { strata, seed: 42 })]),
    ) as Record<Metric, MeanInterval>;
    const bikeDelta = Object.fromEntries(
      Object.entries(real).map(([series, byVariant]) => [
        series,
        Object.fromEntries(METRICS.map((m) => [m, byVariant[v.name][m] - byVariant.full[m]])),
      ]),
    );
    const pinballWorseOn = [
      ...[...new Set(strata)].filter((stratum) => {
        const idx = strata.flatMap((x, i) => (x === stratum ? [i] : []));
        return idx.reduce((sum, i) => sum + mine[i].pinball - full[i].pinball, 0) > 0;
      }),
      ...Object.entries(bikeDelta).filter(([, d]) => d.pinball > 0).map(([series]) => series),
    ];
    return { variant: v.name, removes: v.removes, simulatedMean, delta, bikeDelta, pinballWorseOn };
  });

  const lines = results.map((r) =>
    [
      r.variant.padEnd(22),
      `MASE ${r.simulatedMean.mase.toFixed(3)} Δ ${interval(r.delta.mase)}`,
      `pinball Δ ${interval(r.delta.pinball)}`,
      `over Δ ${interval(r.delta.overstaff)}`,
      `hit Δ ${signed(100 * r.delta.planHit.mean, 1)} pt`,
      `cov Δ ${signed(100 * r.delta.coverage.mean, 1)} pt`,
      `bike MASE Δ ${Object.entries(r.bikeDelta).map(([k, d]) => `${k.slice(5)} ${signed(d.mase)}`).join(' ')}`,
      `pinball worse on ${r.pinballWorseOn.length ? r.pinballWorseOn.join(', ') : 'none'}`,
    ].join(' | '),
  );
  console.log(`Forecast ablation, ${SEEDS} seeds × ${DGPS.length * LENGTHS.length} simulated rows (Δ = variant − full, 95 % stratified bootstrap)\n${lines.join('\n')}`);
  const out = path.join(__dirname, 'results', 'ablation.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify({ seeds: SEEDS, holdout: DEFAULT_HOLDOUT, variants: results }, null, 1)}\n`);

  // Gate: no component is dead weight on the planning numbers.
  const deadWeight = results
    .filter((r) => r.variant !== 'full' && r.delta.pinball.ci95[1] < 0 && r.delta.overstaff.ci95[1] < 0 && r.pinballWorseOn.length === 0)
    .map((r) => `${r.variant} (removes ${r.removes}): pinball ${interval(r.delta.pinball)}, over-staffing ${interval(r.delta.overstaff)}`);
  expect(deadWeight).toEqual([]);
}, 3_600_000);
