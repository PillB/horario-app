/**
 * Predictions-vs-reality ledger for the six-hourly QA rounds (CHG-153).
 *
 * Every round scores the forecaster and the auto-assign solver on inputs no earlier round
 * and no development run has seen (fresh seed blocks), appends one record per round to a
 * JSONL file, and compares the pooled result with the claims the project states in
 * CLAUDE.md. The claims are written below before any round runs (preregistration), so a
 * round cannot move the target after seeing the data.
 *
 * Statistics, stated:
 *  - The unit is one simulated series (one seed). The days inside one series overlap in
 *    time and are correlated, so a Wilson interval over days is too narrow; intervals here
 *    resample whole series (percentile bootstrap, Efron & Tibshirani 1993).
 *  - Each round adds new series; the pooled interval narrows as rounds accumulate.
 *    Looking at a growing sample after every round inflates false alarms (optional
 *    stopping), so an alarm needs the pooled interval at a Bonferroni level over every
 *    claim checked in the round to lie wholly outside the claimed band. That is
 *    conservative on purpose: a false alarm every few days would train people to ignore it.
 *  - Pass / fail forecasts of each check are scored with the Brier score (Brier 1950).
 */
import { seededRandom } from '@/services/forecasting/evaluation';

/** Development and confirmation runs used seeds 0..999 (EVAL_SEED_OFFSET 0, 100). Rounds start far above. */
export const FIRST_ROUND_SEED = 100_000;
/** Seeds reserved per round, whatever the round uses, so blocks never overlap. */
export const SEED_BLOCK = 1_000;

export type SeriesScore = {
  seed: number;
  /** Share of forecast days whose actual fell inside the 80 % interval. */
  coverage: number;
  /** Share of days on which the planned headcount met demand (service level 80 %). */
  plannedHit: number;
  mase: number;
  naiveMase: number;
};

export type ForecastRow = { dgp: string; history: number; series: SeriesScore[] };

export type SolverCase = {
  workers: number;
  seed: number;
  positions: number;
  greedyFilled: number;
  ilpFilled: number;
  bound: number | null;
  dropped: number;
  ms: number;
  status: string;
};

export type CheckForecast = { check: string; p: number; passed: boolean };

export type RoundRecord = {
  round: number;
  at: string;
  sha: string;
  seedOffset: number;
  forecast: ForecastRow[];
  solver: SolverCase[];
  /** The round's stated chance that each check passes, written before the check ran. */
  checks: CheckForecast[];
};

/** A claim: the pooled mean of a metric lies in [low, high]. Sources in `source`. */
export type Claim = {
  id: string;
  metric: 'coverage' | 'plannedHit' | 'skill';
  /** Which rows the claim covers. */
  rows: (row: ForecastRow) => boolean;
  low: number;
  high: number;
  source: string;
};

const isShift = (r: ForecastRow) => r.dgp === 'level-shift';

/**
 * The claims, from CLAUDE.md §4 "Demand forecasting" and §11.21 as they stood on 2026-12-25,
 * before the first round. Changing one is a change to the project's claim, not to the test.
 */
export const CLAIMS: readonly Claim[] = [
  {
    id: 'cov80-stable',
    metric: 'coverage',
    rows: (r) => !isShift(r),
    low: 0.83,
    high: 0.88,
    source: 'CLAUDE.md §4: 80 % intervals hold 83–88 % out of sample',
  },
  {
    id: 'cov80-shift',
    metric: 'coverage',
    rows: isShift,
    low: 0.75,
    high: 0.78,
    source: 'CLAUDE.md §4: 76–77 % after a sudden level shift (band widened by one point each side for rounding)',
  },
  {
    id: 'p80-hit-stable',
    metric: 'plannedHit',
    rows: (r) => !isShift(r),
    low: 0.8,
    high: 1,
    source: 'Service level 80 %: the plan should meet demand on at least 80 % of days where demand is stable',
  },
  {
    id: 'skill-positive',
    metric: 'skill',
    rows: () => true,
    low: 0,
    high: Infinity,
    source: 'AGENTS.md §1: the forecaster beats seasonal naive out of sample (skill = 1 − MASE ÷ naive MASE > 0)',
  },
];

export function parseLedger(text: string): RoundRecord[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, i) => {
      try {
        return JSON.parse(line) as RoundRecord;
      } catch {
        throw new Error(`ledger line ${i + 1} is not JSON: ${line.slice(0, 80)}`);
      }
    });
}

/** The next round number and its seed offset; throws when the ledger already reuses a block. */
export function nextRound(records: readonly RoundRecord[]): { round: number; seedOffset: number } {
  const seen = new Map<number, number>();
  for (const r of records) {
    if (r.seedOffset < FIRST_ROUND_SEED) throw new Error(`round ${r.round} used seed offset ${r.seedOffset}, inside the development range below ${FIRST_ROUND_SEED}`);
    const other = seen.get(r.seedOffset);
    if (other !== undefined) throw new Error(`rounds ${other} and ${r.round} both used seed offset ${r.seedOffset}: their series are not independent`);
    seen.set(r.seedOffset, r.round);
  }
  const round = records.reduce((max, r) => Math.max(max, r.round), 0) + 1;
  const highest = records.reduce((max, r) => Math.max(max, r.seedOffset), FIRST_ROUND_SEED - SEED_BLOCK);
  return { round, seedOffset: highest + SEED_BLOCK };
}

/** Percentile bootstrap interval of a mean at `level` (two-sided), resampling whole units. */
export function bootstrapInterval(values: readonly number[], level: number, resamples = 4000, seed = 7): { mean: number; low: number; high: number; n: number } {
  const n = values.length;
  if (n === 0) return { mean: NaN, low: NaN, high: NaN, n };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const random = seededRandom(seed);
  const means = new Float64Array(resamples);
  for (let b = 0; b < resamples; b += 1) {
    let sum = 0;
    for (let i = 0; i < n; i += 1) sum += values[Math.floor(random() * n)];
    means[b] = sum / n;
  }
  means.sort();
  const tail = (1 - level) / 2;
  const at = (q: number) => means[Math.min(resamples - 1, Math.max(0, Math.floor(q * resamples)))];
  return { mean, low: at(tail), high: at(1 - tail), n };
}

const metricOf = (metric: Claim['metric'], s: SeriesScore): number =>
  metric === 'skill' ? 1 - s.mase / s.naiveMase : metric === 'coverage' ? s.coverage : s.plannedHit;

export type Verdict = 'consistent' | 'below' | 'above' | 'too few';

export type ClaimCheck = {
  claim: string;
  row: string;
  /** Pooled over every round so far. */
  pooled: { mean: number; low: number; high: number; n: number };
  /** This round alone. */
  latest: { mean: number; n: number };
  verdict: Verdict;
};

/** Fewer series than this and a verdict is not given. */
export const MIN_SERIES = 12;

/**
 * Checks every claim on every row it covers, pooled over all rounds. The interval level is
 * 1 − 0.05 ÷ (number of checks): Bonferroni over the round's checks.
 */
export function checkClaims(records: readonly RoundRecord[], claims: readonly Claim[] = CLAIMS): ClaimCheck[] {
  if (records.length === 0) return [];
  const latestRound = records[records.length - 1];
  const keys = new Map<string, ForecastRow[]>();
  for (const r of records) for (const row of r.forecast) keys.set(`${row.dgp} ${row.history}`, [...(keys.get(`${row.dgp} ${row.history}`) ?? []), row]);
  const pairs: { claim: Claim; key: string; rows: ForecastRow[] }[] = [];
  for (const claim of claims) for (const [key, rows] of keys) if (claim.rows(rows[0])) pairs.push({ claim, key, rows });
  const level = 1 - 0.05 / Math.max(1, pairs.length);
  return pairs.map(({ claim, key, rows }) => {
    const values = rows.flatMap((row) => row.series.map((s) => metricOf(claim.metric, s)));
    const latestValues = latestRound.forecast.filter((row) => `${row.dgp} ${row.history}` === key).flatMap((row) => row.series.map((s) => metricOf(claim.metric, s)));
    const pooled = bootstrapInterval(values, level);
    const verdict: Verdict = pooled.n < MIN_SERIES ? 'too few' : pooled.high < claim.low ? 'below' : pooled.low > claim.high ? 'above' : 'consistent';
    return {
      claim: claim.id,
      row: key,
      pooled,
      latest: { mean: latestValues.length ? latestValues.reduce((a, b) => a + b, 0) / latestValues.length : NaN, n: latestValues.length },
      verdict,
    };
  });
}

/** Hard properties of the solver on every fresh instance; each failure is one sentence. */
export function solverFailures(cases: readonly SolverCase[], budgetMs: number): string[] {
  const out: string[] = [];
  for (const c of cases) {
    const tag = `${c.workers} workers, seed ${c.seed}`;
    if (c.ilpFilled < c.greedyFilled) out.push(`${tag}: the exact engine filled ${c.ilpFilled}, fewer than the greedy's ${c.greedyFilled}`);
    if (c.bound !== null && c.ilpFilled > c.bound) out.push(`${tag}: filled ${c.ilpFilled}, above its own proven bound ${c.bound} (the bound or the re-check is wrong)`);
    if (c.ilpFilled > c.positions) out.push(`${tag}: filled ${c.ilpFilled} of ${c.positions} positions`);
    if (c.dropped > 0) out.push(`${tag}: the independent re-check dropped ${c.dropped} solver assignments`);
    // Every case here has a solver, so a fallback means the exact engine failed (Codex review, PR 99).
    if (c.status.startsWith('greedy:')) out.push(`${tag}: the exact engine did not answer (${c.status.slice('greedy:'.length)}); the greedy's schedule was used`);
    if (c.ms > budgetMs) out.push(`${tag}: took ${Math.round(c.ms)} ms, over the ${budgetMs} ms budget`);
  }
  return out;
}

/** The checks a round reports from outside the ML run (CHG-163). */
export const OUTER_CHECKS = ['tsc', 'lint', 'complexity', 'jest', 'explorer', 'drift'] as const;

/**
 * Reads QA_CHECKS: a JSON object of known check names to true / false. Round 3 passed strings
 * ("pass", "17 a11y findings") under a misspelt name, and a string counted as a pass in the
 * Brier score; anything but a boolean under a known name is refused (CHG-163).
 */
export function parseOuterChecks(json: string | undefined): Record<string, boolean> {
  const raw: unknown = JSON.parse(json ?? '{}');
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('QA_CHECKS must be a JSON object of check name to true / false');
  const out: Record<string, boolean> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (!(OUTER_CHECKS as readonly string[]).includes(name)) throw new Error(`QA_CHECKS: unknown check "${name}"; known: ${OUTER_CHECKS.join(', ')}`);
    if (typeof value !== 'boolean') throw new Error(`QA_CHECKS: "${name}" must be true or false, got ${JSON.stringify(value)}`);
    out[name] = value;
  }
  return out;
}

/** The app's own solver budget (`runAutoAssign` default). Rounds give the solver 10 s so a slow week still yields a verdict. */
export const APP_SOLVER_BUDGET_MS = 2_000;

/**
 * Share of fresh instances per size that the exact engine finished within the app's budget,
 * pooled over rounds, with a Wilson 95 % interval (round 3 needed 2.6 s on one 50-worker week,
 * which the round's 10 s let pass but the app's 2 s would have cut; CHG-163). Reported, not a
 * gate: a miss in the app means the best schedule found by 2 s, not a wrong one.
 */
export function withinAppBudget(records: readonly RoundRecord[], budgetMs = APP_SOLVER_BUDGET_MS): { workers: number; within: number; n: number; low: number; high: number }[] {
  const sizes = [...new Set(records.flatMap((r) => r.solver.map((c) => c.workers)))].sort((a, b) => a - b);
  return sizes.map((workers) => {
    const cases = records.flatMap((r) => r.solver.filter((c) => c.workers === workers));
    const n = cases.length;
    const within = cases.filter((c) => c.ms <= budgetMs).length;
    const z = 1.959964;
    const p = within / n;
    const centre = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
    const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
    return { workers, within, n, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
  });
}

/** Brier score of pass / fail forecasts: mean of (p − outcome)²; 0 is perfect, 0.25 is a coin. */
export function brierScore(forecasts: readonly CheckForecast[]): number {
  if (forecasts.length === 0) return NaN;
  return forecasts.reduce((sum, f) => sum + (f.p - (f.passed ? 1 : 0)) ** 2, 0) / forecasts.length;
}

/**
 * The chance a check passes, from its history (Laplace's rule of succession with a prior
 * of `prior` passes in `prior + 1` runs): a check that has always passed gets close to 1,
 * never exactly 1, so one failure still costs Brier points.
 */
export function passChance(records: readonly RoundRecord[], check: string, prior = 3): number {
  let runs = 0;
  let passes = 0;
  for (const r of records) for (const c of r.checks) if (c.check === check) {
    runs += 1;
    passes += c.passed ? 1 : 0;
  }
  return (passes + prior) / (runs + prior + 1);
}
