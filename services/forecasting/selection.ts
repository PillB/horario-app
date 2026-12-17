/**
 * Model selection by rolling-origin backtesting, and prediction intervals
 * from the backtest errors. Pure functions.
 *
 * Backtest: for origins o = n − H, n − H − 7, … (newest first, up to
 * `maxOrigins`), fit each candidate on y[0, o) and forecast y[o, o + H).
 * Each origin is scored with MASE: the forecast MAE divided by the in-sample
 * MAE of the weekly seasonal naive on the same training data, so 1.0 means
 * "as good as repeating last week" and below 1.0 is better. A model's score
 * is the mean MASE over the origins. All candidates use the same origins.
 * Candidates (models.ts MODEL_ORDER): seasonal naive, weekday profile, Holt-Winters and the
 * equal-weight combination of weekday profile, Theta and Holt-Winters (CHG-136).
 */
import { adjustForShift, detectLevelShift, type LevelShift } from './changePoint';
import {
  MIN_HISTORY,
  MODEL_ORDER,
  SEASON,
  fitModel,
  type FittedModel,
  type ForecastModelName,
} from './models';

export type BacktestConfig = {
  /** Days forecast from each origin. */
  horizon: number;
  /** Most origins used (newest first). */
  maxOrigins: number;
  /** Days between origins. */
  step: number;
  /** A model is only a candidate when it can be scored on this many origins. */
  minOrigins: number;
  /** A simpler model wins when its MASE is within this fraction of the best. */
  tieTolerance: number;
};

export const DEFAULT_BACKTEST: BacktestConfig = {
  horizon: 14,
  maxOrigins: 10,
  step: 7,
  minOrigins: 3,
  tieTolerance: 0.02,
};

/**
 * Days of history a model needs to take part in selection: its fitting
 * minimum plus a full horizon for each of `minOrigins` origins. With the
 * defaults: seasonal naive 35 days, weekday profile 42, Holt-Winters and the combination 56.
 * Below 35 days nothing can be compared and seasonal naive is used.
 */
export const minSelectionHistory = (model: ForecastModelName, cfg: BacktestConfig = DEFAULT_BACKTEST): number =>
  MIN_HISTORY[model] + cfg.horizon + (cfg.minOrigins - 1) * cfg.step;

export type ModelScore = { model: ForecastModelName; mase: number };

export type BacktestResult = {
  scores: ModelScore[];
  /** Training lengths used as origins, oldest first. */
  origins: number[];
  /** errors[model][h − 1] = actual − forecast at horizon h, one per origin. */
  errors: Partial<Record<ForecastModelName, number[][]>>;
  /** Each model as fitted at the newest origin (a warm start for the final fit). */
  lastFits: Partial<Record<ForecastModelName, FittedModel>>;
};

/** In-sample MAE of y_t − y_{t−7}. A flat series (0) scores errors in raw units instead. */
export function seasonalNaiveScale(y: ArrayLike<number>, to = y.length): number {
  let sum = 0;
  let count = 0;
  for (let t = SEASON; t < to; t += 1) {
    sum += Math.abs(y[t] - y[t - SEASON]);
    count += 1;
  }
  const scale = count ? sum / count : 0;
  return scale > 1e-9 ? scale : 1;
}

/** The series scaled to its new level after a detected recent shift, else itself (CHG-116). */
function shiftAdjusted(y: Float64Array): Float64Array {
  const shift = detectLevelShift(y);
  return shift ? Float64Array.from(adjustForShift(y, shift)) : y;
}

const clampForecast = (values: number[]) => values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));

export function backtest(
  y: ArrayLike<number>,
  models: readonly ForecastModelName[] = MODEL_ORDER,
  cfg: BacktestConfig = DEFAULT_BACKTEST,
  changePoint = false,
): BacktestResult | null {
  const series = Float64Array.from(y as ArrayLike<number>);
  const n = series.length;
  const candidates = models.filter((m) => n >= minSelectionHistory(m, cfg));
  if (!candidates.length) return null;
  const minTrain = Math.max(...candidates.map((m) => MIN_HISTORY[m]));

  const origins: number[] = [];
  for (let k = 0; k < cfg.maxOrigins; k += 1) {
    const o = n - cfg.horizon - k * cfg.step;
    if (o < minTrain) break;
    origins.unshift(o);
  }

  const errors: Partial<Record<ForecastModelName, number[][]>> = {};
  const scaledSum: Partial<Record<ForecastModelName, number>> = {};
  for (const m of candidates) {
    errors[m] = Array.from({ length: cfg.horizon }, () => [] as number[]);
    scaledSum[m] = 0;
  }
  const last: Partial<Record<ForecastModelName, FittedModel>> = {};
  for (const o of origins) {
    // The level-shift check sees only the training data of each origin, as the final fit does.
    const train = changePoint ? shiftAdjusted(series.subarray(0, o)) : series.subarray(0, o);
    const scale = seasonalNaiveScale(train);
    const atOrigin: Partial<Record<ForecastModelName, FittedModel>> = {};
    for (const m of candidates) {
      // Origins run oldest first, so each fit can warm-start from the previous one. The
      // combination (last in MODEL_ORDER) reuses the members already fitted at this origin.
      const fitted = fitModel(m, train, last[m], atOrigin);
      atOrigin[m] = fitted;
      last[m] = fitted;
      const f = clampForecast(fitted.forecast(cfg.horizon));
      let abs = 0;
      for (let h = 0; h < cfg.horizon; h += 1) {
        const e = series[o + h] - f[h];
        errors[m]![h].push(e);
        abs += Math.abs(e);
      }
      scaledSum[m]! += abs / cfg.horizon / scale;
    }
  }
  return {
    scores: candidates.map((m) => ({ model: m, mase: scaledSum[m]! / origins.length })),
    origins,
    errors,
    lastFits: last,
  };
}

/** The lowest MASE, except that a simpler model within `tieTolerance` of it wins. */
export function chooseModel(scores: readonly ModelScore[], tieTolerance = DEFAULT_BACKTEST.tieTolerance): ModelScore {
  const best = Math.min(...scores.map((s) => s.mase));
  const ordered = [...scores].sort((a, b) => MODEL_ORDER.indexOf(a.model) - MODEL_ORDER.indexOf(b.model));
  return ordered.find((s) => s.mase <= best * (1 + tieTolerance) + 1e-12) ?? ordered[0];
}

// ─── Empirical quantiles ─────────────────────────────────────────────────────

/** Quantile p of an ascending array, linear interpolation (Hyndman & Fan type 7). */
export function quantileSorted(sorted: readonly number[], p: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * Math.min(1, Math.max(0, p));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * Conformal quantile: the order statistic split conformal prediction uses
 * (Vovk et al. 2005; Lei et al. 2018). For an upper level p it is the ⌈(n + 1)p⌉-th
 * smallest value, for a lower level the ⌊(n + 1)p⌋-th, clamped to the sample. Unlike the
 * interpolated quantile it does not pull the tails in on a small sample, so an interval
 * built from it covers at least its level when errors are exchangeable (CHG-113).
 */
export function conformalQuantileSorted(sorted: readonly number[], p: number): number {
  const n = sorted.length;
  if (!n) return NaN;
  const rank = p >= 0.5 ? Math.ceil((n + 1) * p) : Math.floor((n + 1) * p);
  return sorted[Math.min(n, Math.max(1, rank)) - 1];
}

export type IntervalSource = 'backtest' | 'in-sample' | 'none';

/** Fewest errors an interval is computed from. */
export const MIN_INTERVAL_ERRORS = 6;
/** Errors from horizons within ±3 days are pooled when there are at least this many. */
const MIN_WINDOW_ERRORS = 20;
const HORIZON_WINDOW = 3;
/**
 * A target's own weekday's backtest errors (all horizons) are blended into its
 * quantiles when there are at least this many: 6 origins × 2 days of that weekday in a
 * 14-day horizon (CHG-087).
 */
export const MIN_WEEKDAY_ERRORS = 12;
/**
 * A weekday that was 0 in each of its last CLOSED_WEEKDAY_WEEKS occurrences in the
 * history is forecast 0 (expected, interval and planned headcount): the business is
 * closed that day (CHG-087).
 */
export const CLOSED_WEEKDAY_WEEKS = 4;
/** Pseudo-errors the weekday quantile is shrunk toward the pooled one with (20: half weight at 10 origins). */
export const WEEKDAY_SHRINKAGE = 20;

export type QuantileMethod = 'interpolated' | 'conformal';

/**
 * Half-life, in backtest origins (a week apart), of the weight of a backtest error
 * (CHG-114). Measured with `npm run eval:forecast`: see Claude_changes.md CHG-114.
 */
export const ERROR_HALF_LIFE_ORIGINS = 4;

export type WeightedError = { e: number; w: number };

const sortWeighted = (list: WeightedError[]): WeightedError[] => [...list].sort((a, b) => a.e - b.e);

/**
 * Quantile p of weighted errors. 'conformal': the weighted conformal quantile
 * (Barber et al. 2023): the smallest error whose cumulative weight reaches p × (total + the
 * test point's weight 1) for an upper level, mirrored for a lower one; beyond the sample it
 * is the extreme error. Otherwise, with equal weights, the type-7 quantile, and with unequal
 * weights the weighted inverse CDF.
 */
export function weightedQuantile(sorted: readonly WeightedError[], p: number, method?: QuantileMethod): number {
  if (!sorted.length) return NaN;
  const equal = sorted.every((x) => x.w === sorted[0].w);
  if (equal) return quantileBy(method)(sorted.map((x) => x.e), p);
  if (method === 'conformal' && p < 0.5) {
    const mirrored = sorted.map((x) => ({ e: -x.e, w: x.w })).reverse();
    return -weightedQuantile(mirrored, 1 - p, method);
  }
  const total = sorted.reduce((sum, x) => sum + x.w, 0);
  const target = method === 'conformal' ? p * (total + 1) : p * total;
  let cumulative = 0;
  for (const x of sorted) {
    cumulative += x.w;
    if (cumulative >= target - 1e-12) return x.e;
  }
  return sorted[sorted.length - 1].e;
}

const quantileBy = (method: QuantileMethod | undefined) =>
  method === 'conformal' ? conformalQuantileSorted : quantileSorted;

export type ErrorModel = {
  source: IntervalSource;
  /**
   * Quantile p of (actual − forecast) at horizon h ≥ 1; 0 when source is 'none'.
   * `method` 'conformal' uses the conformal order statistic (interval bounds),
   * 'interpolated' (default) the type-7 quantile.
   */
  quantile: (h: number, p: number, method?: QuantileMethod) => number;
};

/**
 * Error quantiles from the chosen model's backtest errors.
 *
 * For horizon h the errors at horizons h−3 … h+3 are pooled (errors grow with the
 * horizon); when that window has fewer than 20 errors, all horizons are pooled.
 * Horizons past the backtest horizon use the last window.
 *
 * Weekday-aware (CHG-087) when `weekdays` gives the backtest origins and the series
 * length: when the target's weekday has at least MIN_WEEKDAY_ERRORS errors (all
 * horizons), the quantile is a blend of that weekday's own quantile and the pooled
 * one, weighted n ÷ (n + WEEKDAY_SHRINKAGE) for the weekday. A quiet or closed weekday
 * then gets a narrow interval instead of the busy days' spread. The weekday quantile is
 * shrunk because 10 origins give only 20 errors per weekday, two per origin and
 * correlated: on their own their 10th/90th percentiles cover well under 80 %.
 * Quantiles (not mean and spread) are blended so one outlier day cannot widen the
 * interval. Fewer errors: the pooled quantile.
 */
export function errorModelFromBacktest(
  errorsByH: number[][],
  weekdays?: { origins: readonly number[]; length: number },
  halfLifeOrigins: number = ERROR_HALF_LIFE_ORIGINS,
): ErrorModel {
  const H = errorsByH.length;
  const origins = Math.max(0, ...errorsByH.map((list) => list.length));
  // Newer origins weigh more (nonexchangeable conformal, Barber et al. 2023): after a jump in
  // demand the newest errors show it, and the quantiles follow within a couple of weeks.
  const weightOf = (k: number) => Math.pow(0.5, (origins - 1 - k) / halfLifeOrigins);
  const tagged = errorsByH.map((list) => list.map((e, k): WeightedError => ({ e, w: weightOf(k) })));
  const all = sortWeighted(tagged.flat());
  if (all.length < MIN_INTERVAL_ERRORS) return NO_ERRORS;
  const windows: WeightedError[][] = [];
  for (let h = 1; h <= H; h += 1) {
    const pooled: WeightedError[] = [];
    for (let k = Math.max(1, h - HORIZON_WINDOW); k <= Math.min(H, h + HORIZON_WINDOW); k += 1) pooled.push(...tagged[k - 1]);
    windows.push(pooled.length >= MIN_WINDOW_ERRORS ? sortWeighted(pooled) : all);
  }
  const byPhase = weekdays ? errorsByPhase(tagged, weekdays.origins) : [];
  return {
    source: 'backtest',
    quantile: (h, p, method) => {
      const step = Math.max(1, Math.round(h));
      const pooled = weightedQuantile(windows[Math.min(H, step) - 1], p, method);
      const own = weekdays ? byPhase[(weekdays.length - 1 + step) % SEASON] : [];
      if (own.length < MIN_WEEKDAY_ERRORS) return pooled;
      const w = own.length / (own.length + WEEKDAY_SHRINKAGE);
      return w * weightedQuantile(own, p, method) + (1 - w) * pooled;
    },
  };
}

/** Errors by weekday phase (series index mod 7): tagged[h − 1][k] is for index origins[k] + h − 1. */
function errorsByPhase(tagged: WeightedError[][], origins: readonly number[]): WeightedError[][] {
  const byPhase: WeightedError[][] = Array.from({ length: SEASON }, () => []);
  tagged.forEach((errors, hi) =>
    errors.forEach((x, k) => {
      const o = origins[k];
      if (o !== undefined) byPhase[(o + hi) % SEASON].push(x);
    }),
  );
  return byPhase.map(sortWeighted);
}

/**
 * True when the weekday of series index `index` (≥ y.length, a future day) was 0 in each
 * of its last CLOSED_WEEKDAY_WEEKS occurrences in `y`. False with fewer occurrences.
 */
export function isClosedWeekday(y: ArrayLike<number>, index: number, weeks = CLOSED_WEEKDAY_WEEKS): boolean {
  const lastIndex = y.length - 1;
  const phase = ((index % SEASON) + SEASON) % SEASON;
  const last = lastIndex - ((((lastIndex - phase) % SEASON) + SEASON) % SEASON);
  if (last - (weeks - 1) * SEASON < 0) return false;
  for (let k = 0; k < weeks; k += 1) if (Math.abs(y[last - k * SEASON]) > 1e-9) return false;
  return true;
}

/**
 * For history too short to backtest: quantiles of the in-sample seasonal
 * naive errors y_t − y_{t−7}, the same at every horizon.
 */
export function errorModelInSample(y: ArrayLike<number>): ErrorModel {
  const diffs: number[] = [];
  for (let t = SEASON; t < y.length; t += 1) diffs.push(y[t] - y[t - SEASON]);
  if (diffs.length < MIN_INTERVAL_ERRORS) return NO_ERRORS;
  diffs.sort((a, b) => a - b);
  return { source: 'in-sample', quantile: (_h, p, method) => quantileBy(method)(diffs, p) };
}

const NO_ERRORS: ErrorModel = { source: 'none', quantile: () => 0 };

/**
 * Planned headcount from the service-level quantile of demand (CHG-114). Demand is a whole
 * number of people, so the plan is the service-level quantile of the pseudo-outcomes
 * (forecast + each backtest error) rounded to the nearest person: the smallest whole number
 * that covers the service level of them. Rounding up instead (before CHG-114) planned about
 * half a person a day more than needed: on a team of two or three it covered 94 % of days
 * at an 80 % service level (`npm run eval:forecast`). Float noise is removed first.
 */
export const plannedHeadcount = (q: number): number => Math.max(0, Math.round(Math.round(q * 1e6) / 1e6));

// ─── One series end to end ───────────────────────────────────────────────────

export type SeriesForecastOptions = {
  /** Central coverage of [lower, upper], e.g. 0.8 for the 10th–90th percentile. */
  intervalLevel: number;
  /** Quantile the planned headcount is taken at, e.g. 0.8. */
  serviceLevel: number;
  backtest: BacktestConfig;
  /** Check for a recent level shift and forecast from the new level (default on, CHG-116). */
  changePoint?: boolean;
  /**
   * The options below exist for the ablation study (CHG-142, scripts/eval): the app
   * leaves them unset. Candidate models (default MODEL_ORDER).
   */
  models?: readonly ForecastModelName[];
  /** Half-life of backtest error weights in origins (default ERROR_HALF_LIFE_ORIGINS; Infinity = equal weights). */
  errorHalfLife?: number;
  /** Weekday-aware interval quantiles (default on, CHG-087). */
  weekdayIntervals?: boolean;
};

export type SeriesPoint = {
  /** Days after the end of the series, ≥ 1. */
  h: number;
  /** Point forecast (mean), ≥ 0. */
  expected: number;
  lower: number | null;
  upper: number | null;
  /**
   * Forecast plus the service-level quantile of the errors, ≥ 0, not rounded.
   * It can sit below `expected` when the backtest shows the model forecasts high.
   */
  atServiceLevel: number;
  /** True when the weekday was 0 in each of its last CLOSED_WEEKDAY_WEEKS weeks; every value is then 0. */
  closedWeekday: boolean;
};

export type SeriesForecast = {
  model: ForecastModelName;
  params: Record<string, number>;
  /** MASE of the chosen model, null when there was too little history to backtest. */
  mase: number | null;
  scores: ModelScore[];
  backtestOrigins: number;
  intervalSource: IntervalSource;
  /** The level shift the forecast was adjusted for, null when none was found. */
  levelShift: LevelShift | null;
  points: SeriesPoint[];
};

/** The chosen model's error model, with the ablation options applied (CHG-142). */
function backtestErrorModel(
  errorsByH: number[][],
  origins: readonly number[],
  length: number,
  options: Pick<SeriesForecastOptions, 'weekdayIntervals' | 'errorHalfLife'>,
): ErrorModel {
  const weekdays = options.weekdayIntervals === false ? undefined : { origins, length };
  return errorModelFromBacktest(errorsByH, weekdays, options.errorHalfLife ?? ERROR_HALF_LIFE_ORIGINS);
}

export function forecastSeries(
  raw: ArrayLike<number>,
  horizons: readonly number[],
  options: SeriesForecastOptions,
): SeriesForecast {
  // A recent lasting jump in demand: forecast from the new level (CHG-116, changePoint.ts).
  const shift = options.changePoint === false ? null : detectLevelShift(raw);
  const y = shift ? adjustForShift(raw, shift) : raw;
  const result = backtest(raw, options.models ?? MODEL_ORDER, options.backtest, options.changePoint !== false);
  let chosen: ModelScore | null = null;
  let errorModel: ErrorModel;
  if (result) {
    chosen = chooseModel(result.scores, options.backtest.tieTolerance);
    errorModel = backtestErrorModel(result.errors[chosen.model] ?? [], result.origins, y.length, options);
  } else {
    errorModel = errorModelInSample(y);
  }
  const name = chosen?.model ?? 'seasonalNaive';
  const fitted: FittedModel = fitModel(name, y, result?.lastFits[name]);
  const maxH = Math.max(0, ...horizons);
  const path = clampForecast(fitted.forecast(maxH));
  const lowP = (1 - options.intervalLevel) / 2;
  const highP = 1 - lowP;
  const points = horizons.map((h): SeriesPoint => {
    if (isClosedWeekday(y, y.length - 1 + h)) {
      const bound = errorModel.source !== 'none' ? 0 : null;
      return { h, expected: 0, lower: bound, upper: bound, atServiceLevel: 0, closedWeekday: true };
    }
    const expected = path[h - 1] ?? 0;
    const withError = (p: number, method?: QuantileMethod) => Math.max(0, expected + errorModel.quantile(h, p, method));
    const hasInterval = errorModel.source !== 'none';
    return {
      h,
      expected,
      lower: hasInterval ? withError(lowP, 'conformal') : null,
      upper: hasInterval ? withError(highP, 'conformal') : null,
      atServiceLevel: hasInterval ? withError(options.serviceLevel) : expected,
      closedWeekday: false,
    };
  });
  return {
    model: fitted.name,
    params: fitted.params,
    mase: chosen ? chosen.mase : null,
    scores: result?.scores ?? [],
    backtestOrigins: result?.origins.length ?? 0,
    intervalSource: errorModel.source,
    levelShift: shift,
    points,
  };
}
