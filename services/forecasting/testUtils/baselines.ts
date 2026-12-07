/**
 * Strong comparison forecasters for the evaluation harness only (CHG-117). Not used by the app.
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
import { fitModel, MIN_HISTORY, MODEL_ORDER, SEASON } from '../models';

export type Forecaster = (y: readonly number[], h: number) => number[];

const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / v.length;

/** Autocorrelation at lag k. */
function acf(y: readonly number[], k: number): number {
  const m = mean(y);
  let num = 0;
  let den = 0;
  for (let t = 0; t < y.length; t += 1) {
    den += (y[t] - m) ** 2;
    if (t >= k) num += (y[t] - m) * (y[t - k] - m);
  }
  return den > 0 ? num / den : 0;
}

/** The M4 benchmarks' seasonality test: |r_7| above 1.645 × its Bartlett standard error. */
export function isSeasonal(y: readonly number[]): boolean {
  if (y.length < 3 * SEASON) return false;
  let sum = 0;
  for (let k = 1; k < SEASON; k += 1) sum += acf(y, k) ** 2;
  return Math.abs(acf(y, SEASON)) > 1.645 * Math.sqrt((1 + 2 * sum) / y.length);
}

/** Additive seasonal indices (centred 7-day moving average), one per phase t mod 7, summing to 0. */
export function seasonalIndices(y: readonly number[]): number[] {
  const sums = new Array<number>(SEASON).fill(0);
  const counts = new Array<number>(SEASON).fill(0);
  for (let t = 3; t < y.length - 3; t += 1) {
    let ma = 0;
    for (let i = t - 3; i <= t + 3; i += 1) ma += y[i];
    sums[t % SEASON] += y[t] - ma / SEASON;
    counts[t % SEASON] += 1;
  }
  const raw = sums.map((s, c) => (counts[c] ? s / counts[c] : 0));
  const m = mean(raw);
  return raw.map((v) => v - m);
}

/** Runs a forecaster on deseasonalized data when the series is seasonal, then adds the season back. */
const withSeason = (inner: Forecaster): Forecaster => (y, h) => {
  if (!isSeasonal(y)) return inner(y, h);
  const s = seasonalIndices(y);
  const adjusted = y.map((v, t) => v - s[t % SEASON]);
  return inner(adjusted, h).map((v, k) => v + s[(y.length + k) % SEASON]);
};

/** Damped-trend exponential smoothing; β = 0 is SES, φ = 1 is Holt. Returns the SSE of one-step errors and the h-step path. */
function holt(y: readonly number[], alpha: number, beta: number, phi: number, h: number): { sse: number; path: number[] } {
  let level = y[0];
  let trend = y.length > 1 ? y[1] - y[0] : 0;
  if (beta === 0) trend = 0;
  let sse = 0;
  for (let t = 1; t < y.length; t += 1) {
    const f = level + phi * trend;
    sse += (y[t] - f) ** 2;
    const next = alpha * y[t] + (1 - alpha) * f;
    trend = beta * (next - level) + (1 - beta) * phi * trend;
    level = next;
  }
  const path: number[] = [];
  let damp = 0;
  for (let k = 1; k <= h; k += 1) {
    damp += phi ** k;
    path.push(level + damp * trend);
  }
  return { sse, path };
}

const ALPHAS = [0.05, 0.1, 0.2, 0.3, 0.5, 0.7, 0.9];
const BETAS = [0.01, 0.05, 0.1, 0.2];

/** Grid-searched smoothing (least one-step SSE). */
function bestHolt(y: readonly number[], h: number, betas: number[], phis: number[]): number[] {
  let best = { sse: Infinity, path: [] as number[] };
  for (const a of ALPHAS) for (const b of betas) for (const p of phis) {
    const run = holt(y, a, b, p, h);
    if (run.sse < best.sse) best = run;
  }
  return best.path;
}

export const ses: Forecaster = (y, h) => bestHolt(y, h, [0], [1]);
const holtLinear: Forecaster = (y, h) => bestHolt(y, h, BETAS, [1]);
const damped: Forecaster = (y, h) => bestHolt(y, h, BETAS, [0.8, 0.9, 0.98]);

/** Theta(2): SES plus half the least-squares slope, as SES with drift (Hyndman & Billah 2003). */
export const thetaCore: Forecaster = (y, h) => {
  const n = y.length;
  const tMean = (n - 1) / 2;
  const yMean = mean(y);
  let num = 0;
  let den = 0;
  for (let t = 0; t < n; t += 1) {
    num += (t - tMean) * (y[t] - yMean);
    den += (t - tMean) ** 2;
  }
  const slope = den > 0 ? num / den : 0;
  let best = { sse: Infinity, path: [] as number[], alpha: 0.5 };
  for (const a of ALPHAS) {
    const run = holt(y, a, 0, 1, h);
    if (run.sse < best.sse) best = { ...run, alpha: a };
  }
  const a = best.alpha;
  return best.path.map((v, k) => v + 0.5 * slope * (k + 1 / a - ((1 - a) ** n) / a));
};

export const theta: Forecaster = withSeason(thetaCore);

/** M4 "Comb": mean of SES, Holt and damped smoothing on the seasonally adjusted series. */
export const comb: Forecaster = withSeason((y, h) => {
  const a = ses(y, h);
  const b = holtLinear(y, h);
  const c = damped(y, h);
  return a.map((v, k) => (v + b[k] + c[k]) / 3);
});

/** Equal-weight combination of the app's three candidate models. */
export const ensemble: Forecaster = (y, h) => {
  const paths = MODEL_ORDER.filter((m) => y.length >= MIN_HISTORY[m]).map((m) => fitModel(m, y).forecast(h));
  return paths[0].map((_, k) => mean(paths.map((p) => p[k])));
};

export const BASELINES: Record<string, Forecaster> = { theta, comb, ensemble };
