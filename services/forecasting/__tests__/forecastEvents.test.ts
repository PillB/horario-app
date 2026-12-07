/** `forecast_checked` events (CHG-123): one per role that has a recent check, numbers only. */
import { forecastCheckedEvents } from '../forecastEvents';
import type { RoleModelSummary } from '../statisticalForecast';

const model = (over: Partial<RoleModelSummary>): RoleModelSummary => ({
  role: 'Cook', model: 'holtWinters', mase: 0.9, scores: [], historyDays: 120, lastDataDate: '2026-12-06', historyEndsDaysAgo: 0,
  backtestOrigins: 8, intervalSource: 'conformal', params: {}, recentCheck: null, ...over,
} as RoleModelSummary);

const check = { weeks: 8, meanAbsError: 0.62, mase: 0.88, naiveMase: 1.04, coverage: 0.84, intervalLevel: 0.8, plannedHit: 0.82, days: Array.from({ length: 56 }, () => ({})) };

it('one event per role with a check; roles without history send nothing; the role name is not sent', () => {
  const events = forecastCheckedEvents([
    model({ recentCheck: check as never }),
    model({ role: 'Server', recentCheck: null }),
    model({ role: 'Host', model: 'seasonalNaive', historyDays: 30, recentCheck: { ...check, weeks: 2, coverage: null, days: Array.from({ length: 14 }, () => ({})) } as never }),
  ]);
  expect(events).toEqual([
    { model: 'holtWinters', history_days: 120, weeks: 8, days: 56, mean_abs_error: 0.62, mase: 0.88, naive_mase: 1.04, planned_hit: 0.82, coverage: 0.84, interval_level: 0.8 },
    { model: 'seasonalNaive', history_days: 30, weeks: 2, days: 14, mean_abs_error: 0.62, mase: 0.88, naive_mase: 1.04, planned_hit: 0.82, coverage: -1, interval_level: 0.8 },
  ]);
  expect(JSON.stringify(events)).not.toMatch(/Cook|Host|Server/);
});
