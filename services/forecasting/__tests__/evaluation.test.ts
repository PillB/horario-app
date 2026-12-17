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
  bootstrapMean,
  calibrationReport,
  holdoutRun,
  pinballLoss,
  plannedHeadcount,
  seededRandom,
  wilsonInterval,
  winklerScore,
  DEFAULT_EVAL_OPTIONS,
  type HoldoutPoint,
  type HoldoutRun,
} from '../evaluation';
import { conformalQuantileSorted, errorModelFromBacktest, quantileSorted, weightedQuantile } from '../selection';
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

  it('planned headcount is the nearest whole person to the quantile, ignoring float noise (CHG-114)', () => {
    expect(plannedHeadcount(3.0000000001)).toBe(3);
    expect(plannedHeadcount(3.2)).toBe(3);
    expect(plannedHeadcount(3.5)).toBe(4);
    expect(plannedHeadcount(3.4999999999)).toBe(4); // float noise around a half rounds up
    expect(plannedHeadcount(0.3)).toBe(0);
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

describe('weighted quantile (CHG-114)', () => {
  const w = (pairs: [number, number][]) => pairs.map(([e, weight]) => ({ e, w: weight }));

  it('conformal median of an even sample takes the upper middle value', () => {
    expect(conformalQuantileSorted([1, 2, 3, 4], 0.5)).toBe(3); // ⌈5 × 0.5⌉ = 3rd
  });

  it('with equal weights is exactly the unweighted quantile', () => {
    const list = w([[1, 2], [2, 2], [3, 2], [4, 2], [5, 2]]);
    expect(weightedQuantile(list, 0.8)).toBe(quantileSorted([1, 2, 3, 4, 5], 0.8));
    expect(weightedQuantile(list, 0.9, 'conformal')).toBe(conformalQuantileSorted([1, 2, 3, 4, 5], 0.9));
  });

  it('lets heavy (recent) errors move the quantile: hand-worked', () => {
    // Weights 1, 1, 1, 4 on errors 0, 1, 2, 10: total 7. Inverse CDF at 0.5 needs 3.5: 0 (1), 1 (2), 2 (3), 10 (7) → 10.
    const list = w([[0, 1], [1, 1], [2, 1], [10, 4]]);
    expect(weightedQuantile(list, 0.5)).toBe(10);
    // At 0.4 it needs 2.8: reached at error 2 (cumulative 3).
    expect(weightedQuantile(list, 0.4)).toBe(2);
    // Conformal upper 0.6 needs 0.6 × (7 + 1) = 4.8: reached only at 10 (unweighted it would be 2).
    expect(weightedQuantile(list, 0.6, 'conformal')).toBe(10);
    // Conformal lower 0.1 mirrors the upper 0.9 of the negated errors: needs 7.2 of 8 → beyond the sample → the extreme, 0.
    expect(weightedQuantile(list, 0.1, 'conformal')).toBeCloseTo(0, 10);
    // Conformal lower 0.3 is the mirror of the upper 0.7 of the negated errors (−10 ×4, −2, −1, 0):
    // 0.7 × 8 = 5.6 is reached at −1, so the lower bound error is 1 (reading from the bottom would give 2).
    expect(weightedQuantile(list, 0.3, 'conformal')).toBe(1);
  });

  it('weighs newer backtest origins more, so a jump in the last origin moves the upper bound', () => {
    // 7 horizons × 8 origins (oldest first). Only the newest origin missed, by 10.
    // Equal weights: 1 miss in 8 is below the 20 % tail, so the conformal P80 error stays 0.
    // Half-life 4 origins: the newest origin carries 1 / Σ 0.5^(j/4), j = 0..7 ≈ 21 % of the weight,
    // so the P80 error becomes 10.
    const errorsByH = Array.from({ length: 7 }, () => [0, 0, 0, 0, 0, 0, 0, 10]);
    expect(errorModelFromBacktest(errorsByH, undefined, Infinity).quantile(4, 0.8, 'conformal')).toBe(0);
    expect(errorModelFromBacktest(errorsByH).quantile(4, 0.8, 'conformal')).toBe(10);
    // The same miss in the oldest origin carries ≈ 6 % and does not move it.
    const old = errorsByH.map((list) => [...list].reverse());
    expect(errorModelFromBacktest(old).quantile(4, 0.8, 'conformal')).toBe(0);
  });
});

describe('calibrationReport (hand-worked, CHG-115)', () => {
  // Four forecasts at two origins. Boundaries on purpose: p1's outcome equals its upper bound
  // and its plan, p2's equals its lower bound; p3 has no interval; p4 falls below its interval.
  const pt = (o: Partial<HoldoutPoint> & Pick<HoldoutPoint, 'origin' | 'h' | 'actual'>): HoldoutPoint => ({
    expected: 0, naive: 0, lower: null, upper: null, atServiceLevel: 0, planned: 0, scale: 1, ...o,
  });
  const run: HoldoutRun = {
    origins: [
      { origin: 20, model: 'seasonalNaive', reportedMase: 0.5 },
      { origin: 27, model: 'dowProfile', reportedMase: null },
    ],
    points: [
      pt({ origin: 20, h: 1, actual: 5, expected: 4, naive: 6, lower: 3, upper: 5, atServiceLevel: 5.4, planned: 5, scale: 2 }),
      pt({ origin: 20, h: 8, actual: 2, expected: 4, naive: 2, lower: 2, upper: 6, atServiceLevel: 4.6, planned: 5, scale: 2 }),
      pt({ origin: 27, h: 1, actual: 9, expected: 6, naive: 5, atServiceLevel: 6.5, planned: 7, scale: 4 }),
      pt({ origin: 27, h: 8, actual: 1, expected: 6, naive: 5, lower: 4, upper: 8, atServiceLevel: 7, planned: 7, scale: 4 }),
    ],
  };
  const r = calibrationReport([run]);

  it('counts a bound hit as covered, and leaves points without an interval out of coverage', () => {
    expect(r.coverage.n).toBe(3);
    expect(r.coverage.rate).toBeCloseTo(2 / 3, 12);
    expect(r.meanWidth).toBeCloseTo(10 / 3, 12); // widths 2, 4, 4
    expect(r.winkler).toBeCloseTo(40 / 3, 12); // 2 + 4 + (4 + 10 × 3)
  });

  it('scores the plan: a day at exactly the plan is covered; pinball and over-staffing by hand', () => {
    expect(r.plannedHit).toMatchObject({ rate: 0.75, n: 4 });
    expect(r.pinball).toBeCloseTo((0.08 + 0.52 + 2.0 + 1.2) / 4, 12);
    expect(r.meanOverstaff).toBeCloseTo((0 + 3 - 2 + 6) / 4, 12);
  });

  it('averages MASE per origin (each scaled by its own training data), then over origins', () => {
    expect(r.mase).toBeCloseTo((1.5 / 2 + 4 / 4) / 2, 12); // 0.875
    expect(r.naiveMase).toBeCloseTo((0.5 / 2 + 4 / 4) / 2, 12); // 0.625
    expect(r.skill).toBeCloseTo(1 - 0.875 / 0.625, 12); // −0.4: worse than naive here
    expect(r.reportedMase).toBe(0.5); // the null is skipped, not counted as 0
    expect(r.modelsChosen).toEqual({ seasonalNaive: 1, dowProfile: 1 });
    expect([r.points, r.origins, r.intervalLevel, r.serviceLevel]).toEqual([4, 2, 0.8, 0.8]);
  });

  it('splits horizons into days 1–7 and 8 on, each with its own coverage and plan hit', () => {
    expect(r.byHorizon.map((b) => [b.from, b.to, b.coverage.rate, b.coverage.n, b.plannedHit.rate, b.plannedHit.n])).toEqual([
      [1, 7, 1, 1, 0.5, 2],
      [8, 8, 0.5, 2, 1, 2],
    ]);
    // A horizon of exactly 7 days is one band.
    const week = calibrationReport([{ origins: run.origins, points: [pt({ origin: 20, h: 7, actual: 1, scale: 1 })] }]);
    expect(week.byHorizon.map((b) => [b.from, b.to])).toEqual([[1, 7]]);
  });

  it('pools several runs: MASE is the mean of each run\'s MASE', () => {
    const other: HoldoutRun = { origins: [{ origin: 40, model: 'holtWinters', reportedMase: 1 }], points: [pt({ origin: 40, h: 1, actual: 3, expected: 1, naive: 3, scale: 1 })] };
    const pooled = calibrationReport([run, other]);
    expect(pooled.mase).toBeCloseTo((0.875 + 2) / 2, 12);
    expect(pooled.reportedMase).toBeCloseTo(0.75, 12);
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

  it('small team: the plan stays at the service level without the extra person a day (CHG-114: was 1.49 over demand, the oracle 0.79)', () => {
    const r = pooled('small-team', 365);
    const summary = `small-team: plan covered ${(100 * r.plannedHit.rate).toFixed(1)}% of days, ${r.meanOverstaff.toFixed(2)} people/day above demand`;
    expect({ summary, ok: r.plannedHit.rate >= 0.8 && r.meanOverstaff < 1.15 }).toEqual({ summary, ok: true });
  });

  it('the oracle quantile of a Poisson(6) day is 8 at 80 % (P(Y ≤ 7) = 0.744, P(Y ≤ 8) = 0.847)', () => {
    const flat = { name: 'flat', description: '', meanAt: () => 6 };
    expect(trueQuantile(flat, 0, 1, 0.8)).toBe(8);
    expect(trueQuantile(flat, 0, 1, 0.7)).toBe(7);
  });
});

describe('bootstrapMean (CHG-142)', () => {
  it('gives a zero-width interval at the value when every value is the same', () => {
    expect(bootstrapMean([2.5, 2.5, 2.5, 2.5])).toEqual({ mean: 2.5, ci95: [2.5, 2.5], n: 4 });
  });

  it('keeps each stratum at its own size, so a stratum of constants cannot move the pooled mean', () => {
    // Every stratified resample has four 0s and two 10s: the mean is 20 / 6 each time.
    const strata = ['a', 'a', 'a', 'a', 'b', 'b'];
    const fixed = bootstrapMean([0, 0, 0, 0, 10, 10], { strata });
    expect(fixed.ci95[0]).toBeCloseTo(20 / 6, 12);
    expect(fixed.ci95[1]).toBeCloseTo(20 / 6, 12);
    // Unstratified, a resample can draw more 10s or fewer: the interval opens.
    const free = bootstrapMean([0, 0, 0, 0, 10, 10]);
    expect(free.ci95[1] - free.ci95[0]).toBeGreaterThan(3);
  });

  it('is the same on every run for one seed', () => {
    const values = [1, 4, 2, 8, 5, 7];
    expect(bootstrapMean(values, { seed: 7 })).toEqual(bootstrapMean(values, { seed: 7 }));
  });

  it('covers the true mean about 95 % of the time on normal samples', () => {
    // Box-Muller from the same seeded generator; 300 samples of 40 from N(0, 1).
    const random = seededRandom(123);
    const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    let covered = 0;
    const trials = 300;
    for (let t = 0; t < trials; t += 1) {
      const sample = Array.from({ length: 40 }, normal);
      const { ci95 } = bootstrapMean(sample, { resamples: 400, seed: t + 1 });
      if (ci95[0] <= 0 && 0 <= ci95[1]) covered += 1;
    }
    // Percentile bootstrap at n = 40 runs slightly under 95 %; 300 trials give ± 2.5 points.
    expect(covered / trials).toBeGreaterThan(0.89);
    expect(covered / trials).toBeLessThan(0.99);
  });
});
