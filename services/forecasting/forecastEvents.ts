/**
 * The `forecast_checked` event per role (CHG-123): how the chosen model did on the last weeks
 * it had not seen, as the Demand step shows it. Sent each time a forecast is made, so forecast
 * error and plan coverage are measured on real businesses. Numbers and the model name only;
 * no role name, date or person.
 */
import type { RoleModelSummary } from './statisticalForecast';

export type ForecastCheckedProps = Record<string, string | number | boolean>;

export function forecastCheckedEvents(models: readonly RoleModelSummary[]): ForecastCheckedProps[] {
  return models.flatMap((m) => {
    const c = m.recentCheck;
    if (!c) return [];
    return [{
      model: m.model,
      history_days: m.historyDays,
      weeks: c.weeks,
      days: c.days.length,
      mean_abs_error: c.meanAbsError,
      mase: c.mase,
      naive_mase: c.naiveMase,
      planned_hit: c.plannedHit,
      coverage: c.coverage ?? -1,
      interval_level: c.intervalLevel,
    }];
  });
}
