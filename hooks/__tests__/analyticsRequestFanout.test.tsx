/**
 * How many proxy requests one visit to Analytics sends (CHG-142).
 *
 * The harness mounts the same data hooks the Analytics tab mounts: the screen's
 * useAnalytics, the insights panel (useLeaderInsights, useCapacityForecast,
 * useDemandAnalysis) and the Hours card (useHoursReport). Before CHG-142 these
 * hooks asked for the same lists two or three times each (useLeaderInsights runs
 * its own useAnalytics and useCapacityForecast beside the panel's), which the
 * daily QA run measured as about 26 requests per visit.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { useAnalytics, periodRange } from '@/hooks/useAnalytics';
import { useLeaderInsights } from '@/hooks/useLeaderInsights';
import { useCapacityForecast } from '@/hooks/useCapacityForecast';
import { useDemandAnalysis } from '@/hooks/useDemandAnalysis';
import { useHoursReport } from '@/hooks/useHoursReport';
import { useUncoveredValue } from '@/hooks/useUncoveredValue';

const ACCOUNT = 'acc-fanout';

type Body = { action: string; page?: number };

const answer = (body: Body): Record<string, unknown> => {
  switch (body.action) {
    case 'listRoster': return { shifts: [], hasMore: false };
    case 'listWorkers': return { workers: [], hasMore: false };
    case 'listWorkerAvailability': return { availabilities: [], hasMore: false };
    case 'listShiftTemplates': return { templates: [], hasMore: false };
    case 'loadTargets': return { targets: [], hasMore: false };
    case 'listLocations': return { locations: [] };
    case 'listAttendance': return { attendance: [], entries: [], hasMore: false };
    case 'getAccountSettings': return { uncoveredPosition: { value: null, currency: null } };
    default: return { success: true };
  }
};

let calls: string[] = [];

/**
 * The lists that really differ: the roster four ways (every date for the period
 * figures, the capacity look-ahead, its look-back, the Hours range), the team
 * with and without former staff, and one each of the rest.
 */
const DISTINCT_LISTS = {
  listRoster: 4,
  listWorkers: 2,
  listShiftTemplates: 1,
  loadTargets: 1,
  listLocations: 1,
  listAttendance: 1,
  // The value per open position (CHG-147); its locations read joins the others.
  getAccountSettings: 1,
  // The stored availability, for who can work on a day with a gap (CHG-159; before,
  // it was guessed from the shifts people already had).
  listWorkerAvailability: 1,
};

beforeEach(() => {
  calls = [];
  (global as unknown as { fetch: jest.Mock }).fetch = jest.fn(async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Body;
    calls.push(body.action);
    // Answer on a later turn of the event loop, as a network would.
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { ok: true, status: 200, json: async () => answer(body) };
  });
});

function AnalyticsData({ signal }: { signal: number }) {
  const range = periodRange('week', '2026-12-15');
  useAnalytics(ACCOUNT, range);
  useLeaderInsights(signal, range);
  useCapacityForecast(ACCOUNT, signal);
  useDemandAnalysis(undefined, signal);
  useHoursReport(ACCOUNT, range ?? null, signal);
  useUncoveredValue(ACCOUNT, signal);
  return null;
}

const settle = async () => {
  for (let i = 0; i < 10; i += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
};

const countBy = (list: string[]) =>
  list.reduce<Record<string, number>>((acc, action) => ({ ...acc, [action]: (acc[action] ?? 0) + 1 }), {});

describe('Analytics request fan-out', () => {
  it('asks for each distinct list once when the tab mounts', async () => {
    await act(async () => { renderer.create(<AnalyticsData signal={0} />); });
    await settle();
    const counts = countBy(calls);
    // 26 requests before CHG-142 (roster 8, workers 5, templates 6, overrides 5).
    expect({ total: calls.length, counts }).toEqual({ total: 12, counts: DISTINCT_LISTS });
  });

  it('asks again on a focus reload, once per distinct list', async () => {
    let tree: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<AnalyticsData signal={0} />); });
    await settle();
    calls = [];
    await act(async () => { tree.update(<AnalyticsData signal={1} />); });
    await settle();
    const counts = countBy(calls);
    // 22 requests before CHG-142.
    expect({ total: calls.length, counts }).toEqual({ total: 12, counts: DISTINCT_LISTS });
  });
});
