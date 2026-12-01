/**
 * Out-of-sample evaluation and interval calibration (CHG-113).
 *
 * Oracles: hand-worked values for the scores (Wilson, pinball, Winkler, the conformal
 * order statistic), a leakage check (forecasts at an origin must not change when the
 * future changes), and simulated businesses with known count distributions, where an
 * 80 % interval must hold about 80 % of the outcomes. Before CHG-113 the interpolated
 * error quantiles gave 73–74 % on the 365-day series below (scripts/eval, 12 seeds).
 */
import {
  calibrationReport,
  holdoutRun,
  pinballLoss,
  plannedHeadcount,
  wilsonInterval,
  winklerScore,
  DEFAULT_EVAL_OPTIONS,
} from '../evaluation';
import { conformalQuantileSorted, quantileSorted } from '../selection';
import { DGPS, generate, trueQuantile } from '../testUtils/dgp';

describe('scores (hand-worked)', () => {
  it('Wilson interval for 8 of 10 is [0.490, 0.943] (Newcombe 1998 formula, z = 1.96)', () => {
    const [lo, hi] = wilsonInterval(8, 10);
    expect(lo).toBeCloseTo(0.4902, 3);
    expect(hi).toBeCloseTo(0.9433, 3);
    expect(wilsonInterval(0, 0)).toEqual([0, 1]);
  });

  it('pinball loss weighs under-forecasts by tau and over-forecasts by 1 − tau', () => {
    expect(pinballLoss(10, 7, 0.8)).toBeCloseTo(2.4, 10); // 0.8 × 3
    expect(pinballLoss(5, 7, 0.8)).toBeCloseTo(0.4, 10); // 0.2 × 2
    expect(pinballLoss(7, 7, 0.8)).toBe(0);
  });

  it('Winkler score adds 2/alpha times the miss to the width', () => {
    expect(winklerScore(5, 4, 8, 0.2)).toBe(4);
    expect(winklerScore(10, 4, 8, 0.2)).toBeCloseTo(4 + 10 * 2, 10);
    expect(winklerScore(1, 4, 8, 0.2)).toBeCloseTo(4 + 10 * 3, 10);
  });

  it('planned headcount rounds the quantile up, ignoring float noise', () => {
    expect(plannedHeadcount(3.0000000001)).toBe(3);
    expect(plannedHeadcount(3.2)).toBe(4);
    expect(plannedHeadcount(-0.5)).toBe(0);
  });
});

describe('conformal quantile', () => {
  const sorted = [1, 2, 3, 4, 5, 6, 7, 8, 9]; // n = 9, (n + 1) = 10

  it('takes the ⌈(n+1)p⌉-th value for an upper level and the ⌊(n+1)p⌋-th for a lower one', () => {
    expect(conformalQuantileSorted(sorted, 0.9)).toBe(9); // rank 9
    expect(conformalQuantileSorted(sorted, 0.8)).toBe(8); // rank 8
    expect(conformalQuantileSorted(sorted, 0.1)).toBe(1); // rank 1
    expect(conformalQuantileSorted(sorted, 0.25)).toBe(2); // rank ⌊2.5⌋ = 2
  });

  it('is never inside the interpolated quantile in the tails (it does not pull them in)', () => {
    for (const p of [0.05, 0.1, 0.2]) expect(conformalQuantileSorted(sorted, p)).toBeLessThanOrEqual(quantileSorted(sorted, p));
    for (const p of [0.8, 0.9, 0.95]) expect(conformalQuantileSorted(sorted, p)).toBeGreaterThanOrEqual(quantileSorted(sorted, p));
  });

  it('clamps to the sample and is NaN when empty', () => {
    expect(conformalQuantileSorted(sorted, 0.99)).toBe(9);
    expect(conformalQuantileSorted(sorted, 0.01)).toBe(1);
    expect(conformalQuantileSorted([], 0.5)).toBeNaN();
  });
});

describe('holdoutRun', () => {
  const y = generate(DGPS[0], 140, 7);

  it('scores each origin only on data before it (changing the future changes no forecast)', () => {
    const a = holdoutRun(y);
    const poisoned = y.map((v, t) => (t >= 140 - 14 ? v + 1000 : v));
    const b = holdoutRun(poisoned);
    const last = a.origins[a.origins.length - 1].origin;
    expect(last).toBe(140 - 14);
    const forecastsOf = (run: typeof a) => run.points.map((p) => [p.origin, p.h, p.expected, p.lower, p.upper, p.planned]);
    expect(forecastsOf(b)).toEqual(forecastsOf(a));
    // …while the outcomes it is scored on did change.
    expect(b.points.filter((p) => p.origin === last).every((p) => p.actual >= 1000)).toBe(true);
  });

  it('uses the requested origins, a week apart, newest last, each with a full horizon', () => {
    const run = holdoutRun(y, { origins: 4, step: 7, horizon: 14 });
    expect(run.origins.map((o) => o.origin)).toEqual([105, 112, 119, 126]);
    expect(run.points).toHaveLength(4 * 14);
  });
});

describe('calibration on simulated businesses with a known truth', () => {
  const SEEDS = 12;
  const pooled = (name: string, n: number) => {
    const dgp = DGPS.find((d) => d.name === name)!;
    const runs = Array.from({ length: SEEDS }, (_, s) => holdoutRun(generate(dgp, n, 1000 * s + n)));
    return calibrationReport(runs, DEFAULT_EVAL_OPTIONS);
  };

  it.each([
    ['poisson-weekly', 365],
    ['negbin-weekly', 365],
    ['poisson-trend', 365],
    ['closed-sunday', 365],
  ])('%s, %i days: the 80%% interval holds 77–90%% of outcomes out of sample', (name, n) => {
    const r = pooled(name, n);
    const summary = `${name}: coverage ${(100 * r.coverage.rate).toFixed(1)}% of ${r.coverage.n}, MASE ${r.mase.toFixed(2)} vs naive ${r.naiveMase.toFixed(2)}`;
    expect({ summary, ok: r.coverage.rate >= 0.77 && r.coverage.rate <= 0.9 }).toEqual({ summary, ok: true });
  });

  it.each([
    ['poisson-weekly', 365],
    ['negbin-weekly', 365],
    ['small-team', 365],
  ])('%s, %i days: the pipeline beats seasonal naive out of sample and the plan covers ≥ 80%% of days', (name, n) => {
    const r = pooled(name, n);
    expect({ name, skillPositive: r.skill > 0.1, planHit: r.plannedHit.rate >= 0.8 }).toEqual({
      name,
      skillPositive: true,
      planHit: true,
    });
  });

  it('the oracle quantile of a Poisson(6) day is 8 at 80 % (P(Y ≤ 7) = 0.744, P(Y ≤ 8) = 0.847)', () => {
    const flat = { name: 'flat', description: '', meanAt: () => 6 };
    expect(trueQuantile(flat, 0, 1, 0.8)).toBe(8);
    expect(trueQuantile(flat, 0, 1, 0.7)).toBe(7);
  });
});
