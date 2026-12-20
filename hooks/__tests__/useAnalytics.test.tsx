// @ts-nocheck
/* eslint-disable import/first */

// Mock all four service dependencies so the hook never makes real HTTP calls.
// The hook reads the fetch* services (a failure is reported, CHG-109). The tests
// set plain lists on listRoster & co.; the fetch* mocks wrap them as the
// services do, and a rejected list becomes { ok: false, error }.
jest.mock('@/services/rosterService', () => {
  const listRoster = jest.fn();
  const listWorkers = jest.fn();
  const listShiftTemplates = jest.fn();
  const wrap = (fn: jest.Mock) => async () => {
    try {
      return { ok: true, data: await fn(), truncated: false };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  };
  return {
    listRoster,
    listWorkers,
    listShiftTemplates,
    fetchRoster: jest.fn(wrap(listRoster)),
    fetchWorkers: jest.fn(wrap(listWorkers)),
    fetchShiftTemplates: jest.fn(wrap(listShiftTemplates)),
  };
});
jest.mock('@/services/demandForecast', () => {
  const loadDemandTargets = jest.fn();
  return {
    loadDemandTargets,
    fetchOverrideTargets: jest.fn(async () => {
      try {
        return { ok: true, targets: await loadDemandTargets(), truncated: false };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    }),
  };
});

import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { inRange, periodRange, useAnalytics, shiftHours, stdDev, type AnalyticsRange } from '../useAnalytics';
import { fetchWorkers, listRoster, listWorkers, listShiftTemplates } from '@/services/rosterService';
import { fetchOverrideTargets, loadDemandTargets } from '@/services/demandForecast';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const mockWorkers = [
  { id: 'w1', accountId: 'acc', name: 'Alice', role: 'Barista', skills: [] },
  { id: 'w2', accountId: 'acc', name: 'Bob', role: 'Barista', skills: [] },
];

const mockTemplates = [
  { id: 't1', accountId: 'acc', name: 'Morning', role: 'Barista', startTime: '07:00', endTime: '15:00', coverage: 1 },
  { id: 't2', accountId: 'acc', name: 'Evening', role: 'Barista', startTime: '15:00', endTime: '23:00', coverage: 2 },
];

const mockShifts = [
  { id: 's1', accountId: 'acc', date: '2026-04-01', workerId: 'w1', templateId: 't1', location: '', status: 'Published', notified: false },
  { id: 's2', accountId: 'acc', date: '2026-04-02', workerId: 'w1', templateId: 't1', location: '', status: 'Published', notified: false },
  { id: 's3', accountId: 'acc', date: '2026-04-03', workerId: 'w2', templateId: 't2', location: '', status: 'Published', notified: false },
  { id: 's4', accountId: 'acc', date: '2026-04-04', workerId: 'w2', templateId: 't1', location: '', status: 'Draft', notified: false },
];

const mockTargets = [
  { date: '2026-04-01', role: 'Barista', required: 2, source: 'override' },
  { date: '2026-04-02', role: 'Barista', required: 1, source: 'override' },
];

// ─── Helper: render the hook and capture returned state ───────────────────────

function renderHook(accountId = 'acc', range?: AnalyticsRange) {
  let result: ReturnType<typeof useAnalytics> | null = null;

  function HookConsumer() {
    result = useAnalytics(accountId, range);
    return null;
  }

  let tree: renderer.ReactTestRenderer | null = null;
  act(() => {
    tree = renderer.create(<HookConsumer />);
  });

  return {
    getResult: () => result!,
    unmount: () => act(() => { tree!.unmount(); }),
  };
}

// ─── Pure helper tests ────────────────────────────────────────────────────────

describe('shiftHours', () => {
  it('computes hours from startTime/endTime', () => {
    expect(shiftHours({ startTime: '07:00', endTime: '15:00' } as any)).toBe(8);
    expect(shiftHours({ startTime: '09:00', endTime: '09:30' } as any)).toBeCloseTo(0.5);
  });

  it('counts an overnight shift across midnight and returns 0 for equal times', () => {
    expect(shiftHours({ startTime: '22:00', endTime: '06:00' } as any)).toBe(8);
    expect(shiftHours({ startTime: '09:00', endTime: '09:00' } as any)).toBe(0);
  });
});

describe('stdDev', () => {
  it('returns 0 for empty array', () => {
    expect(stdDev([])).toBe(0);
  });

  it('returns 0 for single-element array', () => {
    expect(stdDev([5])).toBe(0);
  });

  it('returns 0 for perfectly equal values', () => {
    expect(stdDev([4, 4, 4])).toBe(0);
  });

  it('computes population std dev correctly', () => {
    // mean = 2, deviations = 1,0,1 → variance = 2/3 → std ≈ 0.816
    expect(stdDev([1, 2, 3])).toBeCloseTo(0.816, 2);
  });
});

describe('date ranges (CHG-098)', () => {
  it('inRange includes both ends and treats a missing end as open', () => {
    expect(inRange('2026-04-01', { from: '2026-04-01', to: '2026-04-02' })).toBe(true);
    expect(inRange('2026-04-02', { from: '2026-04-01', to: '2026-04-02' })).toBe(true);
    expect(inRange('2026-04-03', { from: '2026-04-01', to: '2026-04-02' })).toBe(false);
    expect(inRange('2026-04-03', { from: '2026-04-01' })).toBe(true);
    expect(inRange('2026-04-03')).toBe(true);
  });

  it('periodRange gives the ISO week, the last 28 days, or nothing', () => {
    // 2026-04-01 is a Wednesday.
    expect(periodRange('week', '2026-04-01')).toEqual({ from: '2026-03-30', to: '2026-04-05' });
    expect(periodRange('month', '2026-04-01')).toEqual({ from: '2026-03-05', to: '2026-04-01' });
    expect(periodRange('all', '2026-04-01')).toBeUndefined();
    expect(periodRange('week', null)).toBeUndefined();
  });
});

// ─── Hook integration tests ───────────────────────────────────────────────────

describe('useAnalytics', () => {
  beforeEach(() => {
    (listRoster as jest.Mock).mockResolvedValue(mockShifts);
    (listWorkers as jest.Mock).mockResolvedValue(mockWorkers);
    (listShiftTemplates as jest.Mock).mockResolvedValue(mockTemplates);
    (loadDemandTargets as jest.Mock).mockResolvedValue(mockTargets);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('starts in loading state', () => {
    (listRoster as jest.Mock).mockReturnValue(new Promise(() => {})); // never resolves
    const { getResult, unmount } = renderHook();
    expect(getResult().loading).toBe(true);
    unmount();
  });

  it('counts only the shifts and demand inside the range', async () => {
    const { getResult, unmount } = renderHook('acc', { from: '2026-04-02', to: '2026-04-03' });
    await act(async () => { await Promise.resolve(); });

    const { workerHours, publishedShifts, draftShifts, coverageRate } = getResult();
    // In range: s2 (Alice, 8 h) and s3 (Bob, 8 h); the 04-04 draft and 04-01 are outside.
    expect(publishedShifts).toBe(2);
    expect(draftShifts).toBe(0);
    expect(workerHours.map((e) => e.hours)).toEqual([8, 8]);
    // Demand in range: 1 Barista on 04-02, covered by s2.
    expect(coverageRate).toBe(100);
    unmount();
  });

  it('resolves worker hours for published shifts only', async () => {
    const { getResult, unmount } = renderHook();
    // Alice: 2 × Morning (8h each) = 16h
    // Bob: 1 × Evening (8h) = 8h (Draft shift excluded)
    await act(async () => { await Promise.resolve(); });

    const { workerHours } = getResult();
    const alice = workerHours.find((e) => e.workerName === 'Alice');
    const bob = workerHours.find((e) => e.workerName === 'Bob');

    expect(alice?.hours).toBe(16);
    expect(alice?.shiftsCount).toBe(2);
    expect(bob?.hours).toBe(8);
    expect(bob?.shiftsCount).toBe(1);
    unmount();
  });

  // CHG-110: a person removed after working keeps their hours, under their name.
  it('asks for former staff and keeps their hours, marked former', async () => {
    (listWorkers as jest.Mock).mockResolvedValueOnce([mockWorkers[0], { ...mockWorkers[1], archivedAt: '2026-04-10T00:00:00Z' }]);
    const { getResult, unmount } = renderHook();
    await act(async () => { await Promise.resolve(); });

    expect(fetchWorkers).toHaveBeenLastCalledWith({ includeFormer: true });
    expect(getResult().workerHours.map((e) => [e.workerName, e.former, e.hours])).toEqual([
      ['Alice', false, 16],
      ['Bob', true, 8],
    ]);
    unmount();
  });

  it('sorts workerHours descending', async () => {
    const { getResult, unmount } = renderHook();
    await act(async () => { await Promise.resolve(); });

    const hours = getResult().workerHours.map((e) => e.hours);
    expect(hours).toEqual([...hours].sort((a, b) => b - a));
    unmount();
  });

  it('counts draft and published shifts correctly', async () => {
    const { getResult, unmount } = renderHook();
    await act(async () => { await Promise.resolve(); });

    expect(getResult().publishedShifts).toBe(3);
    expect(getResult().draftShifts).toBe(1);
    unmount();
  });

  it('computes coverageRate as a percentage (0–100)', async () => {
    // Required: 2 on 04-01, 1 on 04-02 (3 in total). One published row is one
    // person: 04-01 has 1 of 2, 04-02 has 1 of 1, and the shift on 04-03 has no
    // target. Filled 2 of 3 = 67 % (the old sum of template coverage said 100 %).
    const { getResult, unmount } = renderHook();
    await act(async () => { await Promise.resolve(); });

    expect(getResult().coverageRate).toBe(67);
    expect(getResult().hasDemand).toBe(true);
    // CHG-147: the open positions are the same count, 3 required − 2 filled (not a money figure).
    expect(getResult().uncoveredPositions).toBe(1);
    unmount();
  });

  it('returns error string on fetch failure, sets loading=false', async () => {
    (listRoster as jest.Mock).mockRejectedValue(new Error('network fail'));
    const { getResult, unmount } = renderHook();
    await act(async () => { await Promise.resolve(); });

    expect(getResult().error).toBe('network fail');
    expect(getResult().loading).toBe(false);
    unmount();
  });

  it('returns zero metrics when all data is empty', async () => {
    (listRoster as jest.Mock).mockResolvedValue([]);
    (listWorkers as jest.Mock).mockResolvedValue([]);
    (listShiftTemplates as jest.Mock).mockResolvedValue([]);
    (loadDemandTargets as jest.Mock).mockResolvedValue([]);

    const { getResult, unmount } = renderHook();
    await act(async () => { await Promise.resolve(); });

    expect(getResult().coverageRate).toBe(0);
    expect(getResult().draftShifts).toBe(0);
    expect(getResult().publishedShifts).toBe(0);
    expect(getResult().workerHours).toHaveLength(0);
    expect(getResult().fairnessScore).toBe(0);
    expect(getResult().uncoveredPositions).toBe(0);
    unmount();
  });

  // D2 (CHG-109): the deprecated list* services turned a failed request into [],
  // so a proxy error showed as 0 % coverage and no published shifts, as fact.
  it('reports a failed list as an error, not as an empty account', async () => {
    (fetchOverrideTargets as jest.Mock).mockResolvedValueOnce({ ok: false, error: 'Proxy 503: try again' });
    const { getResult, unmount } = renderHook();
    await act(async () => { await Promise.resolve(); });

    expect(getResult().error).toBe('Proxy 503: try again');
    expect(getResult().hasDemand).toBe(false);
    expect(getResult().loading).toBe(false);
    unmount();
  });

  it('says when a list was cut short', async () => {
    (fetchWorkers as jest.Mock).mockResolvedValueOnce({ ok: true, data: mockWorkers, truncated: true });
    const { getResult, unmount } = renderHook();
    await act(async () => { await Promise.resolve(); });

    expect(getResult().error).toBeNull();
    expect(getResult().truncated).toBe(true);
    expect(getResult().publishedShifts).toBe(3);
    unmount();
  });

  // A return to Analytics reloads: the screen keeps the figures it has (no
  // skeleton) while the same tenant and period reload; a new period or tenant
  // has no figures yet (CHG-109).
  it('stays loaded while the same tenant and period reload, not for a new period or tenant', async () => {
    let result: ReturnType<typeof useAnalytics> | null = null;
    function Consumer({ id, range }: { id: string; range?: AnalyticsRange }) {
      result = useAnalytics(id, range);
      return null;
    }
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<Consumer id="acc" />);
    });
    expect(result!.loaded).toBe(false);
    await act(async () => { await Promise.resolve(); });
    expect(result!.loaded).toBe(true);

    (listRoster as jest.Mock).mockReturnValue(new Promise(() => {})); // the reload never answers
    act(() => { result!.refresh(); });
    expect(result!.loading).toBe(true);
    expect(result!.loaded).toBe(true);
    expect(result!.publishedShifts).toBe(3);

    act(() => tree.update(<Consumer id="acc" range={{ from: '2026-04-02', to: '2026-04-03' }} />));
    expect(result!.loaded).toBe(false);
    act(() => tree.update(<Consumer id="other" />));
    expect(result!.loaded).toBe(false);
    act(() => tree.unmount());
  });
});
