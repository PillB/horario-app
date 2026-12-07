/**
 * Level-shift check on weekly totals (CHG-116). Pure functions.
 *
 * Why: after a sudden, lasting change in demand (a new contract, a road closed), every model
 * is chosen and scored on mostly pre-change weeks, so the plan lags for weeks (CHG-114
 * measured 70–73 % of days covered against an 80 % target). The standard remedy is an
 * intervention: find the change point, then forecast from the post-change level
 * (Box & Tiao 1975; at most one recent mean shift, as in a two-sample CUSUM split).
 *
 * Method: weekly totals counted back from the last day (so weeks end on the series end).
 * For each split leaving k = MIN_POST_WEEKS..MAX_POST_WEEKS recent weeks, the statistic is
 * the difference of means over its standard error, with the noise scale taken from the
 * pre-change weeks only (median absolute week-to-week difference ÷ (0.6745·√2), robust to
 * one odd week) and never below the Poisson floor √mean. Every week after the split must sit on
 * the new side of the midpoint of the two means. The largest |t| wins if it clears
 * SHIFT_THRESHOLD (3.5: no false alarm on the steady simulated series); a split with fewer than
 * MIN_PRE_WEEKS before it is not tried. A shift is applied as a ratio to the history before
 * the change point (multiplicative, so the weekday shape is kept and zeros stay zero).
 */

export const SEASON_DAYS = 7;
/** Fewest weeks after the change before it is acted on (one odd week is not a shift). */
export const MIN_POST_WEEKS = 2;
/** Most recent weeks searched for a change point. */
export const MAX_POST_WEEKS = 8;
/** Fewest weeks before the change, to estimate the old level and the noise. */
export const MIN_PRE_WEEKS = 4;
/** |t| needed: false alarms on a steady series must be rare (checked in the tests at 12 seeds). */
export const SHIFT_THRESHOLD = 3.5;

export type LevelShift = {
  /** Index of the first day at the new level. */
  at: number;
  /** Weeks at the new level. */
  postWeeks: number;
  /** New weekly mean ÷ old weekly mean. */
  ratio: number;
  t: number;
};

/** Totals of the last `weeks` full weeks, oldest first, the last ending on the last day. */
export function weeklyTotals(y: ArrayLike<number>, weeks = Math.floor(y.length / SEASON_DAYS)): number[] {
  const out: number[] = [];
  for (let j = weeks - 1; j >= 0; j -= 1) {
    let sum = 0;
    const end = y.length - j * SEASON_DAYS;
    for (let i = end - SEASON_DAYS; i < end; i += 1) sum += y[i];
    out.push(sum);
  }
  return out;
}

const median = (values: number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const meanOf = (values: readonly number[]): number => values.reduce((s, v) => s + v, 0) / values.length;

/** Robust standard deviation of weekly totals from week-to-week differences. */
export function weeklyNoise(totals: readonly number[]): number {
  const diffs = totals.slice(1).map((v, i) => Math.abs(v - totals[i]));
  return median(diffs) / (0.6745 * Math.SQRT2);
}

/** The most significant recent shift in the weekly level, or null. */
export function detectLevelShift(y: ArrayLike<number>): LevelShift | null {
  const totals = weeklyTotals(y);
  let best: LevelShift | null = null;
  for (let k = MIN_POST_WEEKS; k <= MAX_POST_WEEKS; k += 1) {
    const pre = totals.slice(0, totals.length - k);
    if (pre.length < MIN_PRE_WEEKS) break;
    const post = totals.slice(totals.length - k);
    const preMean = meanOf(pre);
    const postMean = meanOf(post);
    // Every week after the change sits on the new side of the midpoint: one spike week
    // averaged with a normal one is not a shift.
    const mid = (preMean + postMean) / 2;
    if (!post.every((v) => (postMean > preMean ? v > mid : v < mid))) continue;
    // Poisson floor: a count's variance is at least its mean, so a flat run of weeks
    // (median difference 0) cannot make any wobble look significant.
    const sd = Math.max(weeklyNoise(pre), Math.sqrt(Math.max(preMean, 1)));
    const t = (postMean - preMean) / (sd * Math.sqrt(1 / k + 1 / pre.length));
    if (Math.abs(t) >= SHIFT_THRESHOLD && (!best || Math.abs(t) > Math.abs(best.t)) && preMean > 0) {
      best = { at: y.length - k * SEASON_DAYS, postWeeks: k, ratio: postMean / preMean, t };
    }
  }
  return best;
}

/** The series with the days before the change point scaled to the new level. */
export function adjustForShift(y: ArrayLike<number>, shift: LevelShift): number[] {
  return Array.from(y, (v, i) => (i < shift.at ? v * shift.ratio : v));
}
