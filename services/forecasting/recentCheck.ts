/**
 * The forecast checked against the last weeks it did not see (CHG-118). Pure functions.
 *
 * The MASE the Demand step showed so far is the chosen model's backtest score on the same
 * origins it was chosen on: optimistic (selection bias; CHG-113 measured 1.07 shown vs 1.19
 * out of sample on real data). This runs the whole pipeline at each of the last `weeks`
 * weekly cut-offs on the history before it, forecasts the next 7 days, and compares with
 * what happened, so the manager sees an honest score and the days themselves.
 * About 5 ms per cut-off on a year of history.
 */
import { addDaysToKey } from '@/utils/dateKeys';

import { calibrationReport, holdoutRun } from './evaluation';
import { plannedHeadcount, type BacktestConfig } from './selection';

export const RECENT_CHECK_WEEKS = 8;

export type CheckedDay = {
  date: string;
  actual: number;
  /** Forecast made up to 7 days before. */
  expected: number;
  /** Headcount the plan would have asked for. */
  planned: number;
  lower: number | null;
  upper: number | null;
};

export type RecentCheck = {
  /** Weekly cut-offs scored (fewer than RECENT_CHECK_WEEKS on a short history). */
  weeks: number;
  /** Mean |actual − forecast|, in people per day. */
  meanAbsError: number;
  /** Out-of-sample MASE, and seasonal naive's on the same days. */
  mase: number;
  naiveMase: number;
  /** Share of days inside the interval; null without intervals. */
  coverage: number | null;
  intervalLevel: number;
  /** Share of days on which the plan covered demand. */
  plannedHit: number;
  days: CheckedDay[];
};

const round = (v: number, digits: number) => Math.round(v * 10 ** digits) / 10 ** digits;

/**
 * `values` is the role's daily series (signal-normalised) ending on `end`; `multiplier`
 * turns it back into shifts for display, as the forecast does. Null when no cut-off has
 * two weeks of history before it.
 */
export function recentCheck(
  values: readonly number[],
  end: string,
  options: { serviceLevel: number; intervalLevel: number; backtest: BacktestConfig },
  multiplier: (date: string) => number = () => 1,
): RecentCheck | null {
  const run = holdoutRun(values, { origins: RECENT_CHECK_WEEKS, step: 7, horizon: 7 }, options);
  if (!run.points.length) return null;
  const report = calibrationReport([run], options);
  const dateOf = (index: number) => addDaysToKey(end, index - (values.length - 1));
  const days = run.points.map((p): CheckedDay => {
    const date = dateOf(p.origin + p.h - 1);
    const m = multiplier(date);
    return {
      date,
      actual: round(p.actual * m, 2),
      expected: round(p.expected * m, 2),
      planned: plannedHeadcount(p.atServiceLevel * m),
      lower: p.lower === null ? null : round(p.lower * m, 1),
      upper: p.upper === null ? null : round(p.upper * m, 1),
    };
  });
  return {
    weeks: run.origins.length,
    meanAbsError: round(days.reduce((s, d) => s + Math.abs(d.actual - d.expected), 0) / days.length, 2),
    mase: round(report.mase, 3),
    naiveMase: round(report.naiveMase, 3),
    coverage: report.coverage.n ? round(report.coverage.rate, 3) : null,
    intervalLevel: options.intervalLevel,
    plannedHit: round(days.filter((d) => d.actual <= d.planned + 1e-9).length / days.length, 3),
    days,
  };
}
