/**
 * Out-of-sample evaluation of the whole forecasting pipeline (CHG-113). Pure functions.
 *
 * `forecastSeries` already backtests to *choose* a model, and the MASE it reports is the
 * winner's score on the same origins it was chosen on. That number is optimistic
 * (selection bias), and the backtest says nothing about whether the 80 % intervals hold
 * 80 % of the outcomes or the planned headcount covers demand on 80 % of the days.
 *
 * This file answers those questions the way a forecasting statistician would: a nested
 * (two-level) rolling-origin evaluation. For each held-out origin o (newest first, `step`
 * days apart), the full pipeline (backtest, selection, error model, intervals) is run on
 * y[0, o) only, and its forecasts for y[o, o + horizon) are scored against what happened.
 * Nothing after o is ever seen, so the scores are honest out-of-sample estimates.
 *
 * Metrics:
 *  - MASE of the pipeline and of seasonal naive alone on the same origins, and the skill
 *    1 − MASE ÷ naive MASE (Hyndman & Koehler 2006).
 *  - Interval coverage of [lower, upper] against the nominal level, with a Wilson score
 *    interval; mean width; Winkler (interval) score (Gneiting & Raftery 2007).
 *  - The planned headcount (the service-level quantile to the nearest person, as the app plans it):
 *    the share of days on which demand did not exceed it (target: the service level), and
 *    the pinball (quantile) loss of the unrounded quantile.
 *  - The same coverage and hit rate per horizon band (days 1–7, 8–14).
 *
 * Caveat, stated: points from one series overlap in time (origins a week apart, a 14-day
 * horizon) so they are correlated, and the Wilson interval, which assumes independent
 * points, is too narrow for one series. Pool many independent series before reading it
 * as a test.
 */
import { fitSeasonalNaive, type ForecastModelName } from './models';
import { DEFAULT_BACKTEST, forecastSeries, plannedHeadcount, seasonalNaiveScale, type SeriesForecastOptions } from './selection';

export type HoldoutConfig = {
  /** Held-out origins, newest first. */
  origins: number;
  /** Days between held-out origins. */
  step: number;
  /** Days forecast from each origin. */
  horizon: number;
};

export const DEFAULT_HOLDOUT: HoldoutConfig = { origins: 8, step: 7, horizon: 14 };

export const DEFAULT_EVAL_OPTIONS: SeriesForecastOptions = {
  intervalLevel: 0.8,
  serviceLevel: 0.8,
  backtest: DEFAULT_BACKTEST,
};

/** One forecast scored against its outcome. */
export type HoldoutPoint = {
  /** Training length (the series index of the first forecast day). */
  origin: number;
  h: number;
  actual: number;
  expected: number;
  naive: number;
  lower: number | null;
  upper: number | null;
  /** Unrounded service-level quantile. */
  atServiceLevel: number;
  /** Planned headcount: `plannedHeadcount(atServiceLevel)`, as `statisticalForecast` plans it. */
  planned: number;
  /** MASE scale of the training data at this origin. */
  scale: number;
};

export type HoldoutOrigin = {
  origin: number;
  model: ForecastModelName;
  /** MASE the pipeline reported for its chosen model (in-selection, optimistic); null when too short. */
  reportedMase: number | null;
};

export type HoldoutRun = { points: HoldoutPoint[]; origins: HoldoutOrigin[] };

/** The planned headcount, shared with `statisticalForecast` so the two cannot drift. */
export { plannedHeadcount };

/** Runs the pipeline at each held-out origin on the history before it, and keeps every forecast with its outcome. */
export function holdoutRun(
  y: readonly number[],
  cfg: HoldoutConfig = DEFAULT_HOLDOUT,
  options: SeriesForecastOptions = DEFAULT_EVAL_OPTIONS,
): HoldoutRun {
  const points: HoldoutPoint[] = [];
  const origins: HoldoutOrigin[] = [];
  const horizons = Array.from({ length: cfg.horizon }, (_, i) => i + 1);
  for (let k = cfg.origins - 1; k >= 0; k -= 1) {
    const origin = y.length - cfg.horizon - k * cfg.step;
    if (origin < 14) continue;
    const train = y.slice(0, origin);
    const fc = forecastSeries(train, horizons, options);
    const naivePath = fitSeasonalNaive(train).forecast(cfg.horizon);
    const scale = seasonalNaiveScale(train);
    origins.push({ origin, model: fc.model, reportedMase: fc.mase });
    for (const p of fc.points) {
      points.push({
        origin,
        h: p.h,
        actual: y[origin + p.h - 1],
        expected: p.expected,
        naive: Math.max(0, naivePath[p.h - 1]),
        lower: p.lower,
        upper: p.upper,
        atServiceLevel: p.atServiceLevel,
        planned: plannedHeadcount(p.atServiceLevel),
        scale,
      });
    }
  }
  return { points, origins };
}

// ─── Scores ───────────────────────────────────────────────────────────────────

/** Wilson score interval for a proportion (z = 1.96 for 95 %). [0, 1] when n = 0. */
export function wilsonInterval(successes: number, n: number, z = 1.96): [number, number] {
  if (n <= 0) return [0, 1];
  const p = successes / n;
  const z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** Pinball (quantile) loss of quantile forecast q at level tau for outcome y. */
export const pinballLoss = (y: number, q: number, tau: number): number =>
  y >= q ? tau * (y - q) : (1 - tau) * (q - y);

/** Winkler score of a central (1 − alpha) interval: its width plus 2/alpha times the miss. */
export function winklerScore(y: number, lower: number, upper: number, alpha: number): number {
  const width = upper - lower;
  if (y < lower) return width + (2 / alpha) * (lower - y);
  if (y > upper) return width + (2 / alpha) * (y - upper);
  return width;
}

export type Proportion = { rate: number; ci95: [number, number]; n: number };

const proportion = (hits: number, n: number): Proportion => ({
  rate: n ? hits / n : NaN,
  ci95: wilsonInterval(hits, n),
  n,
});

const mean = (values: readonly number[]): number =>
  values.length ? values.reduce((s, v) => s + v, 0) / values.length : NaN;

export type HorizonBand = { from: number; to: number; coverage: Proportion; plannedHit: Proportion };

export type CalibrationReport = {
  points: number;
  origins: number;
  intervalLevel: number;
  serviceLevel: number;
  /** Out-of-sample MASE of the pipeline (selection included): mean over origins. */
  mase: number;
  /** Out-of-sample MASE of seasonal naive on the same origins. */
  naiveMase: number;
  /** 1 − mase ÷ naiveMase: above 0 beats repeating last week. */
  skill: number;
  /** Mean MASE the pipeline reported at those origins (in-selection). Above `mase` would mean it under-states its error. */
  reportedMase: number | null;
  coverage: Proportion;
  meanWidth: number;
  winkler: number;
  plannedHit: Proportion;
  pinball: number;
  /** Mean planned headcount minus mean demand: the price of the service level in staff per day. */
  meanOverstaff: number;
  byHorizon: HorizonBand[];
  modelsChosen: Partial<Record<ForecastModelName, number>>;
};

const covered = (p: HoldoutPoint) => p.lower !== null && p.upper !== null && p.actual >= p.lower - 1e-9 && p.actual <= p.upper + 1e-9;
const withInterval = (points: readonly HoldoutPoint[]) => points.filter((p) => p.lower !== null && p.upper !== null);
const hit = (p: HoldoutPoint) => p.actual <= p.planned + 1e-9;

function band(points: readonly HoldoutPoint[], from: number, to: number): HorizonBand {
  const inBand = points.filter((p) => p.h >= from && p.h <= to);
  const iv = withInterval(inBand);
  return {
    from,
    to,
    coverage: proportion(iv.filter(covered).length, iv.length),
    plannedHit: proportion(inBand.filter(hit).length, inBand.length),
  };
}

/** Mean over origins of (mean absolute error ÷ scale), for a forecast picked by `pick`. */
function maseByOrigin(points: readonly HoldoutPoint[], pick: (p: HoldoutPoint) => number): number {
  const byOrigin = new Map<number, HoldoutPoint[]>();
  for (const p of points) byOrigin.set(p.origin, [...(byOrigin.get(p.origin) ?? []), p]);
  return mean([...byOrigin.values()].map((list) => mean(list.map((p) => Math.abs(p.actual - pick(p)))) / list[0].scale));
}

/** Scores one or more holdout runs together (pool independent series for a sharper test). */
export function calibrationReport(
  runs: readonly HoldoutRun[],
  options: Pick<SeriesForecastOptions, 'intervalLevel' | 'serviceLevel'> = DEFAULT_EVAL_OPTIONS,
): CalibrationReport {
  const points = runs.flatMap((r) => r.points);
  const origins = runs.flatMap((r) => r.origins);
  const iv = withInterval(points);
  const alpha = 1 - options.intervalLevel;
  const mase = mean(runs.map((r) => maseByOrigin(r.points, (p) => p.expected)));
  const naiveMase = mean(runs.map((r) => maseByOrigin(r.points, (p) => p.naive)));
  const reported = origins.map((o) => o.reportedMase).filter((m): m is number => m !== null);
  const modelsChosen: Partial<Record<ForecastModelName, number>> = {};
  for (const o of origins) modelsChosen[o.model] = (modelsChosen[o.model] ?? 0) + 1;
  const maxH = Math.max(0, ...points.map((p) => p.h));
  return {
    points: points.length,
    origins: origins.length,
    intervalLevel: options.intervalLevel,
    serviceLevel: options.serviceLevel,
    mase,
    naiveMase,
    skill: 1 - mase / naiveMase,
    reportedMase: reported.length ? mean(reported) : null,
    coverage: proportion(iv.filter(covered).length, iv.length),
    meanWidth: mean(iv.map((p) => p.upper! - p.lower!)),
    winkler: mean(iv.map((p) => winklerScore(p.actual, p.lower!, p.upper!, alpha))),
    plannedHit: proportion(points.filter(hit).length, points.length),
    pinball: mean(points.map((p) => pinballLoss(p.actual, p.atServiceLevel, options.serviceLevel))),
    meanOverstaff: mean(points.map((p) => p.planned - p.actual)),
    byHorizon: maxH > 7 ? [band(points, 1, 7), band(points, 8, maxH)] : [band(points, 1, maxH)],
    modelsChosen,
  };
}

// ─── Uncertainty of a comparison (CHG-142) ───────────────────────────────────

/** Small deterministic generator (mulberry32), so a report is the same on every run. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type MeanInterval = { mean: number; ci95: [number, number]; n: number };

/**
 * Percentile bootstrap 95 % interval of a mean (Efron & Tibshirani 1993). With `strata`
 * (one label per value), each resample draws within each stratum as many values as it has,
 * so every series keeps its weight in the pooled mean. Pass paired differences (variant
 * minus reference on the same series) to get the interval of a difference.
 *
 * The values must be independent units: separate simulated series are; the origins of
 * one real series overlap in time, and an interval over them is too narrow.
 */
export function bootstrapMean(
  values: readonly number[],
  options: { strata?: readonly string[]; resamples?: number; seed?: number } = {},
): MeanInterval {
  const n = values.length;
  if (!n) return { mean: NaN, ci95: [NaN, NaN], n: 0 };
  const groups = new Map<string, number[]>();
  values.forEach((v, i) => {
    const key = options.strata?.[i] ?? '';
    groups.set(key, [...(groups.get(key) ?? []), v]);
  });
  const random = seededRandom(options.seed ?? 1);
  const resamples = options.resamples ?? 2000;
  const means: number[] = [];
  for (let b = 0; b < resamples; b += 1) {
    let sum = 0;
    for (const list of groups.values()) {
      for (let i = 0; i < list.length; i += 1) sum += list[Math.floor(random() * list.length)];
    }
    means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  const at = (q: number) => means[Math.min(resamples - 1, Math.max(0, Math.floor(q * resamples)))];
  return { mean: mean([...values]), ci95: [at(0.025), at(0.975)], n };
}
