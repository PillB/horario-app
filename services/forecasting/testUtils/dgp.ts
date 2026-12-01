/**
 * Data-generating processes with a known truth for the forecast evaluation (CHG-113).
 * Daily staff counts are integers, so every process draws counts, not Gaussian levels.
 */
import { rng } from './synthetic';

/** Poisson draw by inversion (Knuth for small means, normal approximation above 60). */
export function poisson(random: () => number, mean: number): number {
  if (mean <= 0) return 0;
  if (mean > 60) {
    const u = Math.max(random(), 1e-12);
    const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
    return Math.max(0, Math.round(mean + Math.sqrt(mean) * z));
  }
  const limit = Math.exp(-mean);
  let k = 0;
  let p = random();
  while (p > limit) {
    k += 1;
    p *= random();
  }
  return k;
}

/** Gamma(shape, 1) draw (Marsaglia–Tsang), for a negative binomial as a Poisson–gamma mixture. */
function gamma(random: () => number, shape: number): number {
  if (shape < 1) return gamma(random, shape + 1) * Math.pow(Math.max(random(), 1e-12), 1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const u1 = Math.max(random(), 1e-12);
    const x = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * random());
    const v = (1 + c * x) ** 3;
    if (v <= 0) continue;
    if (Math.log(Math.max(random(), 1e-12)) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
  }
}

/** Weekday multipliers of a restaurant week, Monday first (quiet start, busy Friday and Saturday). */
export const RESTAURANT_WEEK = [0.75, 0.8, 0.85, 0.95, 1.25, 1.4, 1.0];

export type Dgp = {
  name: string;
  description: string;
  /** True mean of day t in a series of n days (day 0 a Monday). */
  meanAt: (t: number, n: number) => number;
  /** Negative binomial size (overdispersion); undefined = Poisson. */
  size?: number;
};

const seasonalMean = (level: number, t: number) => level * RESTAURANT_WEEK[t % 7];

/** Draws a series from a process. */
export function generate(dgp: Dgp, n: number, seed: number): number[] {
  const r = rng(seed);
  return Array.from({ length: n }, (_, t) => {
    const m = dgp.meanAt(t, n);
    return dgp.size ? poisson(r, (m * gamma(r, dgp.size)) / dgp.size) : poisson(r, m);
  });
}

const lgamma = (x: number): number => {
  // Lanczos approximation (g = 7), enough for pmf sums.
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  const z = x - 1;
  let a = c[0];
  for (let i = 1; i < 9; i += 1) a += c[i] / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
};

/** Smallest k with P(Y ≤ k) ≥ p for the process on day t: the oracle planned headcount. */
export function trueQuantile(dgp: Dgp, t: number, n: number, p: number): number {
  const m = dgp.meanAt(t, n);
  if (m <= 0) return 0;
  const logPmf = (k: number) =>
    dgp.size
      ? lgamma(k + dgp.size) - lgamma(dgp.size) - lgamma(k + 1) + dgp.size * Math.log(dgp.size / (dgp.size + m)) + k * Math.log(m / (dgp.size + m))
      : -m + k * Math.log(m) - lgamma(k + 1);
  let cdf = 0;
  for (let k = 0; k < 10_000; k += 1) {
    cdf += Math.exp(logPmf(k));
    if (cdf >= p - 1e-12) return k;
  }
  return Math.ceil(m);
}

export const DGPS: readonly Dgp[] = [
  {
    name: 'poisson-weekly',
    description: 'Poisson counts, mean 6 × a restaurant week (the weekday profile is the true model)',
    meanAt: (t) => seasonalMean(6, t),
  },
  {
    name: 'negbin-weekly',
    description: 'Overdispersed counts (negative binomial, size 8), mean 6 × a restaurant week',
    meanAt: (t) => seasonalMean(6, t),
    size: 8,
  },
  {
    name: 'poisson-trend',
    description: 'Poisson counts, mean grows from 4 to 8 over a year (a growing business)',
    meanAt: (t) => seasonalMean(4 + (4 * t) / 365, t),
  },
  {
    name: 'level-shift',
    description: 'Poisson counts, mean 5 jumps to 8 seven weeks before the end (a new contract)',
    meanAt: (t, n) => seasonalMean(t < n - 49 ? 5 : 8, t),
  },
  {
    name: 'closed-sunday',
    description: 'Poisson counts, mean 5 × a restaurant week, closed every Sunday',
    meanAt: (t) => (t % 7 === 6 ? 0 : seasonalMean(5, t)),
  },
  {
    name: 'small-team',
    description: 'Poisson counts, mean 1.5 × a restaurant week (a team of two or three)',
    meanAt: (t) => seasonalMean(1.5, t),
  },
];
