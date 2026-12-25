/**
 * The QA round ledger (CHG-153): seed blocks never overlap, verdicts follow the pooled
 * interval, the Brier score and the pass chance match hand calculations.
 */
import {
  bootstrapInterval,
  brierScore,
  checkClaims,
  FIRST_ROUND_SEED,
  MIN_SERIES,
  nextRound,
  parseLedger,
  passChance,
  SEED_BLOCK,
  solverFailures,
  parseOuterChecks,
  withinAppBudget,
  type Claim,
  type RoundRecord,
  type SeriesScore,
} from '../ledger';
import { bandChart, renderHtml, renderMarkdown } from '../report';

const series = (coverages: number[], offset = 0): SeriesScore[] =>
  coverages.map((coverage, i) => ({ seed: offset + i, coverage, plannedHit: 0.8, mase: 0.8, naiveMase: 1 }));

const record = (round: number, seedOffset: number, coverages: number[], checks: RoundRecord['checks'] = []): RoundRecord => ({
  round,
  at: '2026-12-25T00:00:00Z',
  sha: 'abc1234',
  seedOffset,
  forecast: [{ dgp: 'poisson-weekly', history: 120, series: series(coverages, seedOffset) }],
  solver: [],
  checks,
});

const claim: Claim = { id: 'cov', metric: 'coverage', rows: () => true, low: 0.83, high: 0.88, source: 'test' };

describe('nextRound', () => {
  it('starts above the development seeds and moves one block per round', () => {
    expect(nextRound([])).toEqual({ round: 1, seedOffset: FIRST_ROUND_SEED });
    expect(nextRound([record(1, FIRST_ROUND_SEED, [])])).toEqual({ round: 2, seedOffset: FIRST_ROUND_SEED + SEED_BLOCK });
  });

  it('refuses a ledger whose rounds share a seed block, naming both rounds', () => {
    expect(() => nextRound([record(1, FIRST_ROUND_SEED, []), record(2, FIRST_ROUND_SEED, [])])).toThrow(/rounds 1 and 2 both used seed offset 100000/);
  });

  it('refuses a round that used the development seed range', () => {
    expect(() => nextRound([record(1, 100, [])])).toThrow(/inside the development range/);
  });
});

describe('parseLedger', () => {
  it('reads one record per line and names a broken line', () => {
    const line = JSON.stringify(record(1, FIRST_ROUND_SEED, [0.8]));
    expect(parseLedger(`${line}\n\n${line}\n`)).toHaveLength(2);
    expect(() => parseLedger(`${line}\n{oops`)).toThrow(/ledger line 2 is not JSON/);
  });
});

describe('bootstrapInterval', () => {
  it('is a point when every unit is the same', () => {
    expect(bootstrapInterval([0.5, 0.5, 0.5], 0.95)).toEqual({ mean: 0.5, low: 0.5, high: 0.5, n: 3 });
  });

  it('covers the true mean of a known distribution about as often as its level says', () => {
    // Oracle: Bernoulli(0.3) samples of 40; a 90 % interval should hold 0.3 in roughly 85-95 % of 200 samples.
    let a = 12345;
    const random = () => {
      a = (1103515245 * a + 12345) % 2147483648;
      return a / 2147483648;
    };
    let held = 0;
    for (let k = 0; k < 200; k += 1) {
      const values = Array.from({ length: 40 }, () => (random() < 0.3 ? 1 : 0));
      const ci = bootstrapInterval(values, 0.9, 1000, k + 1);
      if (ci.low <= 0.3 && 0.3 <= ci.high) held += 1;
    }
    expect(held / 200).toBeGreaterThan(0.82);
    expect(held / 200).toBeLessThan(0.97);
  });
});

describe('checkClaims', () => {
  const spread = (centre: number, n: number) => Array.from({ length: n }, (_, i) => centre + ((i % 5) - 2) * 0.01);

  it('flags pooled coverage well below the claimed band', () => {
    const [check] = checkClaims([record(1, FIRST_ROUND_SEED, spread(0.7, 24))], [claim]);
    expect(check).toMatchObject({ claim: 'cov', row: 'poisson-weekly 120', verdict: 'below' });
    expect(check.pooled.high).toBeLessThan(0.83);
  });

  it('flags pooled coverage well above the band (intervals too wide)', () => {
    expect(checkClaims([record(1, FIRST_ROUND_SEED, spread(0.95, 24))], [claim])[0].verdict).toBe('above');
  });

  it('calls data inside the band consistent', () => {
    expect(checkClaims([record(1, FIRST_ROUND_SEED, spread(0.85, 24))], [claim])[0].verdict).toBe('consistent');
  });

  it('gives no verdict below the minimum number of series, then pools rounds to reach it', () => {
    const half = Math.floor(MIN_SERIES / 2);
    const first = record(1, FIRST_ROUND_SEED, spread(0.6, half));
    expect(checkClaims([first], [claim])[0].verdict).toBe('too few');
    const pooled = checkClaims([first, record(2, FIRST_ROUND_SEED + SEED_BLOCK, spread(0.6, half))], [claim])[0];
    expect(pooled).toMatchObject({ verdict: 'below', latest: { n: half } });
    expect(pooled.pooled.n).toBe(2 * half);
  });

  it('widens the interval as more claims are checked (Bonferroni)', () => {
    const r = record(1, FIRST_ROUND_SEED, Array.from({ length: 24 }, (_, i) => 0.8 + (i % 7) * 0.02));
    const one = checkClaims([r], [claim])[0].pooled;
    const many = checkClaims([r], Array.from({ length: 20 }, (_, i) => ({ ...claim, id: `c${i}` })))[0].pooled;
    expect(many.high - many.low).toBeGreaterThan(one.high - one.low);
  });
});

describe('solverFailures', () => {
  const ok = { workers: 10, seed: 1, positions: 70, greedyFilled: 40, ilpFilled: 43, bound: 43, dropped: 0, ms: 200, status: 'optimal' };

  it('passes a case that meets every property, at the limits', () => {
    expect(solverFailures([ok, { ...ok, ilpFilled: 40, greedyFilled: 40, bound: 40, ms: 15_000 }], 15_000)).toEqual([]);
  });

  it('says which property broke, one sentence each', () => {
    expect(solverFailures([{ ...ok, ilpFilled: 39 }], 15_000)).toEqual(['10 workers, seed 1: the exact engine filled 39, fewer than the greedy\'s 40']);
    expect(solverFailures([{ ...ok, bound: 42 }], 15_000)[0]).toMatch(/above its own proven bound 42/);
    expect(solverFailures([{ ...ok, dropped: 2 }], 15_000)[0]).toMatch(/dropped 2/);
    expect(solverFailures([{ ...ok, ms: 15_001 }], 15_000)[0]).toMatch(/over the 15000 ms budget/);
    expect(solverFailures([{ ...ok, positions: 42 }], 15_000)[0]).toMatch(/filled 43 of 42 positions/);
    // A broken exact engine falls back to the greedy with equal coverage and no bound: still a failure.
    expect(solverFailures([{ ...ok, ilpFilled: 40, bound: null, status: 'greedy:solver_error' }], 15_000)).toEqual([
      '10 workers, seed 1: the exact engine did not answer (solver_error); the greedy\'s schedule was used',
    ]);
  });
});

describe('Brier score and pass chance', () => {
  it('matches a hand calculation', () => {
    // (0.9 − 1)² = 0.01, (0.9 − 0)² = 0.81, (0.5 − 1)² = 0.25 → 1.07 / 3
    expect(brierScore([{ check: 'a', p: 0.9, passed: true }, { check: 'a', p: 0.9, passed: false }, { check: 'b', p: 0.5, passed: true }])).toBeCloseTo(1.07 / 3, 10);
    expect(brierScore([])).toBeNaN();
  });

  it('uses the rule of succession with three prior passes', () => {
    expect(passChance([], 'jest')).toBeCloseTo(3 / 4, 10);
    const history = [1, 2, 3, 4].map((round) => record(round, FIRST_ROUND_SEED + round * SEED_BLOCK, [], [{ check: 'jest', p: 0.5, passed: round !== 2 }]));
    // 3 passes in 4 runs plus 3 of 4 prior → 6 / 8
    expect(passChance(history, 'jest')).toBeCloseTo(6 / 8, 10);
    expect(passChance(history, 'other')).toBeCloseTo(3 / 4, 10);
  });
});

describe('report', () => {
  it('lists contradicted claims first and escapes text in the page', () => {
    const records = [record(1, FIRST_ROUND_SEED, Array.from({ length: 24 }, () => 0.6))];
    expect(renderMarkdown(records)).toMatch(/claim\(s\) contradicted/);
    expect(renderMarkdown([])).toMatch(/No round recorded yet/);
    const html = renderHtml(records);
    expect(html).toMatch(/^<!DOCTYPE html>/);
    expect(html).toContain('<table>');
    expect(bandChart('a < b', [{ round: 1, mean: 0.5, low: 0.4, high: 0.6 }], { low: 0.4, high: 0.6 }, String)).toContain('a &lt; b');
  });
});

describe('withinAppBudget', () => {
  const c = (workers: number, ms: number) => ({ workers, seed: 1, positions: 70, greedyFilled: 40, ilpFilled: 43, bound: 43, dropped: 0, ms, status: 'optimal' });
  it('counts per size, pooled over rounds, the instances solved within the app budget', () => {
    const r1 = { ...record(1, 100_000, []), solver: [c(10, 200), c(50, 1400), c(50, 1999)] };
    const r2 = { ...record(2, 101_000, []), solver: [c(10, 65), c(50, 2623), c(50, 2000)] };
    const out = withinAppBudget([r1, r2]);
    expect(out.map(({ workers, within, n }) => ({ workers, within, n }))).toEqual([
      { workers: 10, within: 2, n: 2 },
      { workers: 50, within: 3, n: 4 },
    ]);
  });
  it('gives a Wilson interval that contains the observed share and stays inside 0..1', () => {
    const [b] = withinAppBudget([{ ...record(1, 100_000, []), solver: [c(50, 100), c(50, 100), c(50, 100), c(50, 3000)] }]);
    // Wilson 95 % for 3 of 4: 0.301 to 0.954.
    expect(b.low).toBeCloseTo(0.301, 3);
    expect(b.high).toBeCloseTo(0.954, 3);
    const [all] = withinAppBudget([{ ...record(1, 100_000, []), solver: [c(10, 1), c(10, 1)] }]);
    expect(all.high).toBe(1);
    expect(all.low).toBeGreaterThan(0.3);
  });
  it('is in the markdown report', () => {
    const md = renderMarkdown([{ ...record(1, 100_000, [0.85]), solver: [c(50, 2623), c(50, 900)] }]);
    expect(md).toContain("Exact solver finished within the app's 2 s budget (all rounds): 50 workers 1 of 2");
  });
});

describe('parseOuterChecks', () => {
  it('reads known checks as booleans', () => {
    expect(parseOuterChecks('{"tsc":true,"explorer":false}')).toEqual({ tsc: true, explorer: false });
    expect(parseOuterChecks(undefined)).toEqual({});
  });
  it('refuses a string outcome, which a Brier score would count as a pass (round 3)', () => {
    expect(() => parseOuterChecks('{"tsc":"pass"}')).toThrow('"tsc" must be true or false, got "pass"');
  });
  it('refuses an unknown or misspelt check name', () => {
    expect(() => parseOuterChecks('{"explore":false}')).toThrow('unknown check "explore"');
  });
  it('refuses anything but an object', () => {
    expect(() => parseOuterChecks('[true]')).toThrow('must be a JSON object');
    expect(() => parseOuterChecks('null')).toThrow('must be a JSON object');
  });
});
