/**
 * The Demand step's out-of-sample check (CHG-118). Oracles: the evaluation's own holdout
 * run on the same series (the check must be exactly it, re-dated and re-scaled), and a
 * hand-checked date mapping.
 */
import { holdoutRun } from '../evaluation';
import { recentCheck, RECENT_CHECK_WEEKS } from '../recentCheck';
import { DEFAULT_BACKTEST } from '../selection';
import { DGPS, generate } from '../testUtils/dgp';

const options = { serviceLevel: 0.8, intervalLevel: 0.8, backtest: DEFAULT_BACKTEST };
const y = generate(DGPS[0], 120, 5);

it('is the holdout run of the last 8 weekly cut-offs, 7 days each, dated back from the series end', () => {
  const check = recentCheck(y, '2026-11-30', options)!;
  const run = holdoutRun(y, { origins: RECENT_CHECK_WEEKS, step: 7, horizon: 7 }, options);
  expect(check.weeks).toBe(8);
  expect(check.days).toHaveLength(56);
  // The last checked day is the last day of the series; the first is 55 days before it.
  expect(check.days[55].date).toBe('2026-11-30');
  expect(check.days[0].date).toBe('2026-10-06');
  check.days.forEach((d, i) => {
    expect(d.actual).toBeCloseTo(run.points[i].actual, 2);
    expect(d.expected).toBeCloseTo(run.points[i].expected, 2);
    expect(d.planned).toBe(run.points[i].planned);
  });
  const hits = check.days.filter((d) => d.actual <= d.planned).length;
  expect(check.plannedHit).toBeCloseTo(hits / 56, 3);
  const mae = check.days.reduce((s, d) => s + Math.abs(d.actual - d.expected), 0) / 56;
  expect(check.meanAbsError).toBeCloseTo(mae, 2);
  expect(check.mase).toBeLessThan(check.naiveMase); // this series is the weekday profile's own process
});

it('shows days in shifts, not signal-normalised units: the multiplier scales actual, forecast and plan', () => {
  const plain = recentCheck(y, '2026-11-30', options)!;
  const doubled = recentCheck(y, '2026-11-30', options, (date) => (date === '2026-11-30' ? 2 : 1))!;
  expect(doubled.days[55].actual).toBeCloseTo(2 * plain.days[55].actual, 2);
  expect(doubled.days[55].expected).toBeCloseTo(2 * plain.days[55].expected, 1);
  expect(doubled.days[54]).toEqual(plain.days[54]);
});

it('is null when no cut-off has two weeks of history before it', () => {
  expect(recentCheck(y.slice(0, 20), '2026-11-30', options)).toBeNull();
});
