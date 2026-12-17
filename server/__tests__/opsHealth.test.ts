/**
 * CHG-138: the platform health alerts and the proxy action that serves them. Each alert must fire
 * just past its threshold, stay quiet at it, and stay quiet below its sample size, because a
 * 1-of-3 failure rate is noise and an alert on noise teaches people to ignore alerts.
 */
import { HEALTH_RULES, adminOpsHealth, healthAlerts, type OpsHealth } from '@/server/opsHealth';

function quiet(): OpsHealth {
  return {
    days: 7,
    generated_at: '2026-12-12T00:00:00Z',
    events: { total: 100, businesses: 4, from_phones: 10 },
    solver: { runs: 40, failures: 1, failure_rate: 0.025, p95_wall_ms: 900, by_reason: { none: 30, no_solver: 9, timeout: 1 } },
    forecast: { checks: 10, businesses: 3, planned_hit: 0.82, mase: 0.8, naive_mase: 1 },
    crashes: { reports: 2, groups: [{ name: 'TypeError', message: 'x is undefined', frame: 'app.js:1:2', platform: 'web', reports: 2, businesses: 1, last_seen: '2026-12-11T00:00:00Z' }] },
    activation: { accounts_started: 5, accounts_published: 4, within_15_min: 3, median_minutes: 12 },
  };
}

const codes = (h: OpsHealth) => healthAlerts(h).map((a) => a.code);

describe('healthAlerts', () => {
  it('is empty for a healthy week', () => {
    expect(healthAlerts(quiet())).toEqual([]);
  });

  it('flags solver failures above 5 % once there are 20 runs, and names value, threshold and sample', () => {
    const h = quiet();
    h.solver = { ...h.solver, runs: 20, failures: 2, failure_rate: 0.1 };
    expect(healthAlerts(h)).toEqual([{ code: 'solver_failures', value: 0.1, threshold: HEALTH_RULES.solverFailureRate.max, sample: 20 }]);
  });

  it('stays quiet at exactly 5 % and below 20 runs', () => {
    const at = quiet();
    at.solver = { ...at.solver, failure_rate: 0.05 };
    expect(codes(at)).toEqual([]);
    const few = quiet();
    few.solver = { ...few.solver, runs: 19, failures: 19, failure_rate: 1, p95_wall_ms: 60_000 };
    expect(codes(few)).toEqual([]);
  });

  it('flags a slow p95 above 5000 ms, not at it', () => {
    const slow = quiet();
    slow.solver = { ...slow.solver, p95_wall_ms: 5001 };
    expect(codes(slow)).toEqual(['solver_slow']);
    slow.solver = { ...slow.solver, p95_wall_ms: 5000 };
    expect(codes(slow)).toEqual([]);
  });

  it('flags forecast coverage below 75 % from 5 checks, and ignores a missing value', () => {
    const low = quiet();
    low.forecast = { ...low.forecast, checks: 5, planned_hit: 0.74 };
    expect(healthAlerts(low)).toEqual([{ code: 'forecast_coverage', value: 0.74, threshold: 0.75, sample: 5 }]);
    low.forecast = { ...low.forecast, checks: 4 };
    expect(codes(low)).toEqual([]);
    low.forecast = { ...low.forecast, checks: 50, planned_hit: null };
    expect(codes(low)).toEqual([]);
  });

  it('flags a crash that reached more than 2 businesses, using the first (widest) group', () => {
    const h = quiet();
    h.crashes = {
      reports: 9,
      groups: [
        { name: 'Error', message: 'boom', frame: 'a.js:1:1', platform: 'ios', reports: 7, businesses: 3, last_seen: '2026-12-11T00:00:00Z' },
        { name: 'Error', message: 'other', frame: 'b.js:1:1', platform: 'web', reports: 2, businesses: 1, last_seen: '2026-12-11T00:00:00Z' },
      ],
    };
    expect(healthAlerts(h)).toEqual([{ code: 'crash_spread', value: 3, threshold: 2, sample: 7 }]);
    h.crashes.groups[0].businesses = 2;
    expect(codes(h)).toEqual([]);
    h.crashes = { reports: 0, groups: [] };
    expect(codes(h)).toEqual([]);
  });

  it('flags a slow first week above 15 minutes once 3 accounts published', () => {
    const h = quiet();
    h.activation = { ...h.activation, accounts_published: 3, median_minutes: 16 };
    expect(codes(h)).toEqual(['slow_first_week']);
    h.activation = { ...h.activation, accounts_published: 2 };
    expect(codes(h)).toEqual([]);
  });

  it('reports every alert that fires, in a fixed order', () => {
    const h = quiet();
    h.solver = { ...h.solver, failure_rate: 0.2, p95_wall_ms: 9000 };
    h.forecast = { ...h.forecast, planned_hit: 0.5 };
    h.crashes.groups[0].businesses = 5;
    h.activation = { ...h.activation, median_minutes: 90 };
    expect(codes(h)).toEqual(['solver_failures', 'solver_slow', 'forecast_coverage', 'crash_spread', 'slow_first_week']);
  });
});

describe('adminOpsHealth', () => {
  const dbFailure = jest.fn((context: string, error: { message?: string } | null) => ({ status: 500, body: { error: `${context}: ${error?.message}` } }));
  const clientWith = (result: { data: unknown; error: { message: string } | null }) => {
    const rpc = jest.fn().mockResolvedValue(result);
    return { client: { rpc } as never, rpc };
  };

  beforeEach(() => dbFailure.mockClear());

  it.each([0, 91, 7.5, '7', null, Number.NaN])('refuses days = %p with 400 and never reads the database', async (days) => {
    const { client, rpc } = clientWith({ data: quiet(), error: null });
    const res = await adminOpsHealth(client, days, dbFailure);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'days must be a whole number from 1 to 90' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('defaults to 7 days and returns the health with its alerts', async () => {
    const health = quiet();
    health.forecast = { ...health.forecast, planned_hit: 0.6 };
    const { client, rpc } = clientWith({ data: health, error: null });
    const res = await adminOpsHealth(client, undefined, dbFailure);
    expect(rpc).toHaveBeenCalledWith('ops_health', { p_days: 7 });
    expect(res).toEqual({ status: 200, body: { health, alerts: [{ code: 'forecast_coverage', value: 0.6, threshold: 0.75, sample: 10 }] } });
  });

  it('passes the window through and hands a database error to dbFailure', async () => {
    const { client, rpc } = clientWith({ data: null, error: { message: 'permission denied for function ops_health' } });
    const res = await adminOpsHealth(client, 30, dbFailure);
    expect(rpc).toHaveBeenCalledWith('ops_health', { p_days: 30 });
    expect(dbFailure).toHaveBeenCalledWith('read platform health', { message: 'permission denied for function ops_health' });
    expect(res.status).toBe(500);
  });

  // CHG-146 red team: the fuzz found a 500 "Request failed" when ops_health answered an empty list.
  it.each([
    ['null', null],
    ['an empty list', []],
    ['an object without the solver part', { days: 7 }],
    ['crashes without groups', { solver: {}, forecast: {}, activation: {}, crashes: {} }],
  ])('answers %s from ops_health as a database failure instead of throwing', async (_label, data) => {
    const { client } = clientWith({ data, error: null });
    const res = await adminOpsHealth(client, 7, dbFailure);
    expect(dbFailure).toHaveBeenCalledWith('read platform health', { message: 'ops_health returned an unexpected shape' });
    expect(res.status).toBe(500);
  });
});
