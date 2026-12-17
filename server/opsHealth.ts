/**
 * The proxy's `adminOpsHealth` action (CHG-138): the platform health summary from the SQL
 * function `ops_health`, and the alerts the admin screen shows on top of it.
 *
 * Each alert names its threshold and the sample it rests on, and fires only once that sample is
 * big enough to mean something; below it the screen says there is not enough data yet. The
 * thresholds are the ones in docs/architecture/features/observability.md and the scorecard's
 * time-to-first-week target.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type OpsHealth = {
  days: number;
  generated_at: string;
  events: { total: number; businesses: number; from_phones: number };
  solver: { runs: number; failures: number; failure_rate: number | null; p95_wall_ms: number | null; by_reason: Record<string, number> };
  forecast: { checks: number; businesses: number; planned_hit: number | null; mase: number | null; naive_mase: number | null };
  crashes: {
    reports: number;
    groups: { name: string | null; message: string | null; frame: string | null; platform: string | null; reports: number; businesses: number; last_seen: string }[];
  };
  activation: { accounts_started: number; accounts_published: number; within_15_min: number; median_minutes: number | null };
};

export type HealthAlert = {
  code: 'solver_failures' | 'forecast_coverage' | 'crash_spread' | 'slow_first_week' | 'solver_slow';
  value: number;
  threshold: number;
  sample: number;
};

/** Thresholds and the smallest sample each needs before it can fire. */
export const HEALTH_RULES = {
  solverFailureRate: { max: 0.05, minRuns: 20 },
  solverP95WallMs: { max: 5000, minRuns: 20 },
  forecastPlannedHit: { min: 0.75, minChecks: 5 },
  crashBusinesses: { max: 2 },
  firstWeekMedianMinutes: { max: 15, minAccounts: 3 },
} as const;

type Rule = (h: OpsHealth) => HealthAlert | null;

/** One check per alert, in the order the screen lists them; each returns null when it stays quiet. */
const RULES: Rule[] = [
  ({ solver }) => {
    const r = HEALTH_RULES.solverFailureRate;
    const rate = solver.failure_rate ?? 0;
    return solver.runs >= r.minRuns && rate > r.max ? { code: 'solver_failures', value: rate, threshold: r.max, sample: solver.runs } : null;
  },
  ({ solver }) => {
    const r = HEALTH_RULES.solverP95WallMs;
    const p95 = solver.p95_wall_ms ?? 0;
    return solver.runs >= r.minRuns && p95 > r.max ? { code: 'solver_slow', value: p95, threshold: r.max, sample: solver.runs } : null;
  },
  ({ forecast }) => {
    const r = HEALTH_RULES.forecastPlannedHit;
    const hit = forecast.planned_hit;
    return forecast.checks >= r.minChecks && hit !== null && hit < r.min
      ? { code: 'forecast_coverage', value: hit, threshold: r.min, sample: forecast.checks }
      : null;
  },
  ({ crashes }) => {
    const r = HEALTH_RULES.crashBusinesses;
    const worst = crashes.groups[0];
    return worst && worst.businesses > r.max ? { code: 'crash_spread', value: worst.businesses, threshold: r.max, sample: worst.reports } : null;
  },
  ({ activation }) => {
    const r = HEALTH_RULES.firstWeekMedianMinutes;
    const median = activation.median_minutes ?? 0;
    return activation.accounts_published >= r.minAccounts && median > r.max
      ? { code: 'slow_first_week', value: median, threshold: r.max, sample: activation.accounts_published }
      : null;
  },
];

export function healthAlerts(h: OpsHealth): HealthAlert[] {
  return RULES.map((rule) => rule(h)).filter((a): a is HealthAlert => a !== null);
}

type Result = { status: number; body: unknown };
type DbFailure = (context: string, error: { message?: string; code?: string } | null) => Result;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The parts healthAlerts reads are present. */
const isHealthShape = (v: unknown): v is OpsHealth =>
  isObject(v) && isObject(v.solver) && isObject(v.forecast) && isObject(v.activation) && isObject(v.crashes) && Array.isArray(v.crashes.groups);

const isWindow = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 90;

export async function adminOpsHealth(client: SupabaseClient, days: unknown, dbFailure: DbFailure): Promise<Result> {
  const window = days === undefined ? 7 : days;
  if (!isWindow(window)) return { status: 400, body: { error: 'days must be a whole number from 1 to 90' } };
  const { data, error } = await client.rpc('ops_health', { p_days: window });
  if (error) return dbFailure('read platform health', error);
  // ops_health returns one jsonb object. Anything else (null after a failed migration, a list from a
  // changed signature) is answered as a database failure instead of crashing in healthAlerts.
  if (!isHealthShape(data)) return dbFailure('read platform health', { message: 'ops_health returned an unexpected shape' });
  const health = data;
  return { status: 200, body: { health, alerts: healthAlerts(health) } };
}
