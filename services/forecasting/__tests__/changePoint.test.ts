/**
 * Level-shift check (CHG-116). Oracles: hand-built weekly series where the answer is known,
 * and a simulated business whose demand jumps 5 → 8 seven weeks before the end, scored only
 * on cut-offs made 2–3 weeks after the jump (before that no forecaster can know it).
 */
import { adjustForShift, detectLevelShift, weeklyNoise, weeklyTotals, SHIFT_THRESHOLD } from '../changePoint';
import { holdoutRun } from '../evaluation';
import { DEFAULT_BACKTEST } from '../selection';
import { DGPS, generate } from '../testUtils/dgp';

/** n weeks of a flat restaurant-like week scaled by `level`, then `post` weeks at `jump`. */
const weeks = (pre: number, post: number, level: number, jump: number): number[] => {
  const shape = [1, 1, 1, 1, 2, 2, 0];
  const out: number[] = [];
  for (let w = 0; w < pre + post; w += 1) for (const s of shape) out.push(s * (w < pre ? level : jump));
  return out;
};

describe('weekly totals and noise', () => {
  it('counts whole weeks back from the last day', () => {
    // 10 days: only the last 7 form a week.
    expect(weeklyTotals([100, 100, 100, 1, 2, 3, 4, 5, 6, 7])).toEqual([28]);
    expect(weeklyTotals(Array.from({ length: 14 }, (_, i) => i))).toEqual([21, 70]);
  });

  it('takes the noise from week-to-week differences: median |diff| ÷ (0.6745 √2)', () => {
    expect(weeklyNoise([10, 12, 10, 12, 10])).toBeCloseTo(2 / (0.6745 * Math.SQRT2), 10);
    // One odd week moves the median little.
    expect(weeklyNoise([10, 12, 10, 100, 10, 12, 10])).toBeCloseTo(2 / (0.6745 * Math.SQRT2), 10);
  });
});

describe('detectLevelShift', () => {
  it('finds a clean jump, where it happened and by how much', () => {
    const y = weeks(8, 3, 10, 16);
    const shift = detectLevelShift(y);
    expect(shift).not.toBeNull();
    expect(shift!.at).toBe(8 * 7);
    expect(shift!.postWeeks).toBe(3);
    expect(shift!.ratio).toBeCloseTo(1.6, 10);
    expect(shift!.t).toBeGreaterThan(SHIFT_THRESHOLD);
  });

  it('finds a drop as a ratio below 1', () => {
    expect(detectLevelShift(weeks(8, 4, 10, 5))!.ratio).toBeCloseTo(0.5, 10);
  });

  it('waits for two weeks at the new level: one odd last week is not a shift', () => {
    expect(detectLevelShift(weeks(10, 1, 10, 30))).toBeNull();
    // …nor is a spike week followed by a normal one.
    const spike = weeks(12, 0, 10, 10);
    for (let i = 10 * 7; i < 11 * 7; i += 1) spike[i] *= 3;
    expect(detectLevelShift(spike)).toBeNull();
  });

  it('needs four weeks before the change to know the old level', () => {
    expect(detectLevelShift(weeks(3, 2, 10, 30))).toBeNull();
    expect(detectLevelShift(weeks(4, 2, 10, 30))).not.toBeNull();
  });

  it('ignores a change small against Poisson noise even when the old weeks were identical', () => {
    // Old weekly total 80, sd at least √80 ≈ 8.9; a move to 88 is t ≈ 1.1, not a shift.
    expect(detectLevelShift(weeks(10, 3, 10, 11))).toBeNull();
  });

  it('returns null on a closed (all-zero) history', () => {
    expect(detectLevelShift(new Array(70).fill(0))).toBeNull();
  });
});

it('adjustForShift scales only the days before the change point', () => {
  const y = [1, 2, 3, 4];
  expect(adjustForShift(y, { at: 2, postWeeks: 2, ratio: 1.5, t: 9 })).toEqual([1.5, 3, 3, 4]);
});

describe('after a jump in demand, on a simulated business (12 seeds, 120 days)', () => {
  const dgp = DGPS.find((d) => d.name === 'level-shift')!;
  const n = 120;
  const jumpAt = n - 49;
  const hitRate = (changePoint: boolean) => {
    let hit = 0;
    let count = 0;
    for (let seed = 1; seed <= 12; seed += 1) {
      const run = holdoutRun(generate(dgp, n, seed), undefined, { intervalLevel: 0.8, serviceLevel: 0.8, backtest: DEFAULT_BACKTEST, changePoint });
      for (const p of run.points) {
        const weeksAfter = (p.origin - jumpAt) / 7;
        if (weeksAfter < 2 || weeksAfter > 3) continue;
        count += 1;
        if (p.actual <= p.planned) hit += 1;
      }
    }
    return { rate: hit / count, count };
  };

  it('plans cover at least 80% of days from two weeks after the jump; without the check they do not', () => {
    const on = hitRate(true);
    const off = hitRate(false);
    expect(on.count).toBe(12 * 2 * 14);
    expect(on.rate).toBeGreaterThanOrEqual(0.8); // measured 85.1%
    expect(off.rate).toBeLessThan(0.8); // measured 78.0%
  });
});

describe('false alarms on steady simulated businesses', () => {
  const steady = ['poisson-weekly', 'negbin-weekly', 'closed-sunday', 'small-team'];
  it.each(steady)('%s: at most 2% of cut-offs see a shift that is not there (12 seeds × 30 weekly cut-offs)', (name) => {
    const dgp = DGPS.find((d) => d.name === name)!;
    let alarms = 0;
    let checks = 0;
    for (let seed = 1; seed <= 12; seed += 1) {
      const y = generate(dgp, 365, seed);
      for (let end = 365 - 29 * 7; end <= 365; end += 7) {
        checks += 1;
        if (detectLevelShift(y.slice(0, end))) alarms += 1;
      }
    }
    expect(checks).toBe(12 * 30);
    expect(alarms / checks).toBeLessThanOrEqual(0.02);
  });
});
