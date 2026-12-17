/**
 * Strong comparison forecasters for the evaluation harness only (CHG-117). Theta is also one of
 * the app's candidates since CHG-136 (its code lives in models.ts and is reused here); Comb and
 * the combination are not used by the app.
 *
 * The M3 and M4 competitions set the benchmarks a forecasting method has to beat
 * (Makridakis, Spiliotis & Assimakopoulos 2020): the Theta method (Assimakopoulos &
 * Nikolopoulos 2000, the M3 winner, equivalent to SES with drift: Hyndman & Billah 2003),
 * and "Comb", the mean of simple, Holt and damped exponential smoothing on deseasonalized
 * data. A forecast combination of the app's own candidates is a third (Bates & Granger 1969).
 *
 * Seasonality: classical decomposition with period 7, additive rather than the M4's
 * multiplicative, because staff counts have closed days (zeros) that a multiplicative index
 * cannot divide by. Seasonal adjustment is applied only when the lag-7 autocorrelation is
 * significant at 90 % (the M4 benchmarks' test).
 */
import {
  dampedSmoothing,
  fitModel,
  fitThetaCore,
  isSeasonal,
  MIN_HISTORY,
  SEASON,
  SES_ALPHAS,
  seasonalIndices,
  thetaPath,
  type ForecastModelName,
} from '../models';

export { isSeasonal, seasonalIndices };

export type Forecaster = (y: readonly number[], h: number) => number[];

const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / v.length;

/** Runs a forecaster on deseasonalized data when the series is seasonal, then adds the season back. */
const withSeason = (inner: Forecaster): Forecaster => (y, h) => {
  if (!isSeasonal(y)) return inner(y, h);
  const s = seasonalIndices(y);
  const adjusted = y.map((v, t) => v - s[t % SEASON]);
  return inner(adjusted, h).map((v, k) => v + s[(y.length + k) % SEASON]);
};

const BETAS = [0.01, 0.05, 0.1, 0.2];

/** Grid-searched smoothing (least one-step SSE). */
function bestHolt(y: readonly number[], h: number, betas: number[], phis: number[]): number[] {
  let best = { sse: Infinity, path: [] as number[] };
  for (const a of SES_ALPHAS) for (const b of betas) for (const p of phis) {
    const run = dampedSmoothing(y, a, b, p, h);
    if (run.sse < best.sse) best = run;
  }
  return best.path;
}

export const ses: Forecaster = (y, h) => bestHolt(y, h, [0], [1]);
const holtLinear: Forecaster = (y, h) => bestHolt(y, h, BETAS, [1]);
const damped: Forecaster = (y, h) => bestHolt(y, h, BETAS, [0.8, 0.9, 0.98]);

/** Theta(2) on a non-seasonal series (the app's candidate, models.ts, CHG-136). */
export const thetaCore: Forecaster = (y, h) => thetaPath(fitThetaCore(y), h);

export const theta: Forecaster = withSeason(thetaCore);

/** M4 "Comb": mean of SES, Holt and damped smoothing on the seasonally adjusted series. */
export const comb: Forecaster = withSeason((y, h) => {
  const a = ses(y, h);
  const b = holtLinear(y, h);
  const c = damped(y, h);
  return a.map((v, k) => (v + b[k] + c[k]) / 3);
});

/**
 * The app's three candidates before CHG-136. The combination baseline keeps them, so adding a
 * candidate to the app does not move the benchmark it is compared against.
 */
export const ENSEMBLE_MODELS: readonly ForecastModelName[] = ['seasonalNaive', 'dowProfile', 'holtWinters'];

/** Equal-weight combination of ENSEMBLE_MODELS. */
export const ensemble: Forecaster = (y, h) => {
  const paths = ENSEMBLE_MODELS.filter((m) => y.length >= MIN_HISTORY[m]).map((m) => fitModel(m, y).forecast(h));
  return paths[0].map((_, k) => mean(paths.map((p) => p[k])));
};

export const BASELINES: Record<string, Forecaster> = { theta, comb, ensemble };
