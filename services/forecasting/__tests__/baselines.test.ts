/**
 * Comparison forecasters of the evaluation harness (CHG-117). Oracles: series whose right
 * forecast is known by construction (a line, a constant, a pure weekly pattern).
 */
import { MODEL_ORDER } from '../models';
import { comb, ensemble, ENSEMBLE_MODELS, isSeasonal, seasonalIndices, ses, theta, thetaCore } from '../testUtils/baselines';

const weekly = [2, 2, 3, 3, 6, 8, 1];
const pattern = (weeks: number, level = 0) => Array.from({ length: weeks * 7 }, (_, t) => level + weekly[t % 7]);

it('SES on a constant forecasts the constant', () => {
  expect(ses(new Array(30).fill(4), 5)).toEqual(new Array(5).fill(4));
});

it('Theta(2) on a straight line continues it at half the slope plus the SES catch-up', () => {
  // y = t: SES lags the line; the drift term adds b/2 per step plus the lag correction.
  const y = Array.from({ length: 60 }, (_, t) => t);
  const f = thetaCore(y, 3);
  // Theta's known property on a line: forecasts rise by about half the slope per step.
  expect(f[1] - f[0]).toBeCloseTo(0.5, 6);
  expect(f[0]).toBeGreaterThan(59 - 1);
  expect(f[0]).toBeLessThan(61);
});

it('finds a strong weekly pattern and not white noise', () => {
  expect(isSeasonal(pattern(8))).toBe(true);
  let s = 7;
  const noise = Array.from({ length: 56 }, () => ((s = (s * 48271) % 2147483647) % 1000) / 100);
  expect(isSeasonal(noise)).toBe(false);
});

it('recovers additive weekly indices that sum to zero', () => {
  const idx = seasonalIndices(pattern(8, 10));
  const m = weekly.reduce((a, b) => a + b, 0) / 7;
  idx.forEach((v, c) => expect(v).toBeCloseTo(weekly[c] - m, 10));
  expect(idx.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 10);
});

it.each([['theta', theta], ['comb', comb], ['ensemble', ensemble]] as const)('%s forecasts a pure weekly pattern exactly', (_, f) => {
  const y = pattern(8, 10);
  const out = f(y, 14);
  out.forEach((v, k) => expect(v).toBeCloseTo(y[(y.length + k) % 7], 1));
});

it('keeps the combination benchmark on the three pre-CHG-136 models, whatever the app selects from', () => {
  // The app's candidates grew in CHG-136; a benchmark that followed MODEL_ORDER would have moved
  // with them, and before/after numbers in forecast.json would no longer compare.
  expect(ENSEMBLE_MODELS).toEqual(['seasonalNaive', 'dowProfile', 'holtWinters']);
  expect(MODEL_ORDER).toContain('combination');
});
