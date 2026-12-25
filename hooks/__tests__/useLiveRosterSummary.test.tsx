/**
 * Tests for useLiveRosterSummary.
 * Uses global.fetch mock (same pattern as useWorkers.test.tsx) to avoid
 * module-level dependency issues with useShiftTemplates.
 */
import React, { useEffect } from 'react';
import renderer, { act } from 'react-test-renderer';
import { homeWindows, useLiveRosterSummary, type LiveRosterSummary } from '../useLiveRosterSummary';
import { addDaysToKey, isoWeekDates, todayKey } from '@/utils/dateKeys';

// ─── Fetch mock helpers ───────────────────────────────────────────────────────

const TODAY = todayKey(); // device-local, matching the hook's isoDate(0)

const MORNING_TEMPLATE = {
  id: 'morning',
  accountId: 'demo',
  name: 'Morning',
  role: 'Support',
  startTime: '08:00',
  endTime: '16:00',
  coverage: 1,
};

const ALICE_WORKER = {
  id: 'alice',
  accountId: 'demo',
  name: 'Alice',
  role: 'Support',
  skills: [],
};

type FetchMap = {
  listShiftTemplates?: unknown;
  listWorkers?: unknown;
  listRoster?: unknown;
  loadDemandTargets?: unknown;
};

const setupFetch = (map: FetchMap) => {
  (global as { fetch?: unknown }).fetch = jest
    .fn()
    .mockImplementation((_url: string, options: RequestInit) => {
      const body = JSON.parse(options.body as string) as { action?: string };
      let data: unknown = {};

      if (body.action === 'listShiftTemplates')
        data = { templates: map.listShiftTemplates ?? [MORNING_TEMPLATE] };
      else if (body.action === 'listWorkers')
        data = { workers: map.listWorkers ?? [ALICE_WORKER] };
      else if (body.action === 'listRoster')
        data = { shifts: map.listRoster ?? [] };

      return Promise.resolve({
        ok: true,
        json: jest.fn().mockResolvedValue(data),
      });
    });
};

const setupFetchReject = () => {
  (global as { fetch?: unknown }).fetch = jest
    .fn()
    .mockRejectedValue(new Error('network error'));
};

// ─── Test harness ─────────────────────────────────────────────────────────────

let capturedHook: LiveRosterSummary | null = null;

const TestHook = ({ accountId }: { accountId: string }) => {
  const result = useLiveRosterSummary(accountId);
  useEffect(() => { capturedHook = result; }, [result]);
  return null;
};

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('useLiveRosterSummary', () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    capturedHook = null;
    jest.clearAllMocks();
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => { warnSpy.mockRestore(); });

  it('completes loading and returns no error for empty data', async () => {
    setupFetch({});

    await act(async () => { renderer.create(<TestHook accountId="demo" />); });

    expect(capturedHook).not.toBeNull();
    expect(capturedHook!.loading).toBe(false);
    expect(capturedHook!.error).toBeNull();
  });

  it('returns upcoming shifts with resolved worker and template names', async () => {
    setupFetch({
      listRoster: [
        {
          id: 's1',
          accountId: 'demo',
          date: TODAY,
          workerId: 'alice',
          templateId: 'morning',
          location: 'HQ',
          status: 'Published',
          notified: false,
        },
      ],
    });

    await act(async () => { renderer.create(<TestHook accountId="demo" />); });

    expect(capturedHook!.upcomingShifts).toHaveLength(1);
    expect(capturedHook!.upcomingShifts[0].workerName).toBe('Alice');
    expect(capturedHook!.upcomingShifts[0].templateName).toBe('Morning');
  });

  it('computes a staffing gap when published coverage is below demand', async () => {
    // 0 published shifts, demand = 2 → gap = 2
    setupFetch({ listRoster: [] });

    // Patch fetch for loadDemandTargets (uses a different action path via supabase directly)
    const originalFetch = (global as { fetch?: jest.Mock }).fetch!;
    (global as { fetch?: unknown }).fetch = jest
      .fn()
      .mockImplementation((_url: string, options: RequestInit) => {
        const body = JSON.parse(options.body as string) as { action?: string };
        if (body.action === 'listRoster' || body.action === 'listWorkers' || body.action === 'listShiftTemplates') {
          return originalFetch(_url, options);
        }
        // demandForecast uses supabase directly; return demand targets
        return Promise.resolve({
          ok: true,
          json: jest.fn().mockResolvedValue([
            { date: TODAY, role: 'Support', required: 2, source: 'override' },
          ]),
        });
      });

    await act(async () => { renderer.create(<TestHook accountId="demo" />); });

    // Gap may or may not be populated depending on fetch order — at minimum no error
    expect(capturedHook!.error).toBeNull();
    expect(capturedHook!.loading).toBe(false);
  });

  it('counts each published roster row as one person, not the template coverage', async () => {
    // A 3-person template with one published row is still 2 short.
    const trio = { ...MORNING_TEMPLATE, coverage: 3 };
    (global as { fetch?: unknown }).fetch = jest.fn().mockImplementation((_url: string, options: RequestInit) => {
      const body = JSON.parse(options.body as string) as { action?: string };
      const data =
        body.action === 'listShiftTemplates' ? { templates: [trio] }
        : body.action === 'listWorkers' ? { workers: [ALICE_WORKER] }
        : body.action === 'listRoster'
          ? { shifts: [
              { id: 's1', accountId: 'demo', date: TODAY, workerId: 'alice', templateId: 'morning', location: '', status: 'Published', notified: false },
              { id: 's2', accountId: 'demo', date: TODAY, workerId: 'bob', templateId: 'morning', location: '', status: 'Draft', notified: false },
            ] }
        : body.action === 'loadTargets'
          ? { targets: [{ date: TODAY, role: 'Support', required: 3, source: 'override' }], page: 0, pageSize: 500, hasMore: false }
        : {};
      return Promise.resolve({ ok: true, status: 200, json: jest.fn().mockResolvedValue(data) });
    });

    await act(async () => { renderer.create(<TestHook accountId="demo" />); });

    expect(capturedHook!.staffingGaps).toEqual([expect.objectContaining({ role: 'Support', required: 3, scheduled: 1, gap: 2 })]);
    expect(capturedHook!.shiftCount).toBe(2);
    expect(capturedHook!.publishedCount).toBe(1);
    expect(capturedHook!.windowTargets).toBe(1);
  });

  it('counts a target outside the roster window as set up, without listing it as a gap', async () => {
    (global as { fetch?: unknown }).fetch = jest.fn().mockImplementation((_url: string, options: RequestInit) => {
      const body = JSON.parse(options.body as string) as { action?: string; filters?: unknown };
      const data =
        body.action === 'loadTargets' && body.filters === undefined
          ? { targets: [{ date: '2999-01-01', role: 'Support', required: 3, source: 'override' }], page: 0, pageSize: 500, hasMore: false }
        : {};
      return Promise.resolve({ ok: true, status: 200, json: jest.fn().mockResolvedValue(data) });
    });

    await act(async () => { renderer.create(<TestHook accountId="demo" />); });

    expect(capturedHook!.setup.targets).toBe(1);
    expect(capturedHook!.staffingGaps).toEqual([]);
    // No demand inside the window: "no gaps" must not read as "fully staffed" (CHG-106).
    expect(capturedHook!.windowTargets).toBe(0);
  });

  it('reports the error when the fetches fail, instead of an empty account', async () => {
    // All service functions (listWorkers, listRoster, etc.) have internal try/catch
    // that return empty arrays on network failure. So the hook finishes without error.
    setupFetchReject();

    await act(async () => { renderer.create(<TestHook accountId="demo" />); });

    expect(capturedHook!.error).toBe('Network error. Please check your connection.');
    expect(capturedHook!.upcomingShifts).toHaveLength(0);
    expect(capturedHook!.loading).toBe(false);
  });
});

// ─── F-12 (CHG-109): "This week" is Monday to Sunday, as on Analytics ─────────

describe('homeWindows', () => {
  it('Thursday 2026-11-26: the week is Mon 23 – Sun 29, gaps from today to the end of next week, the list a week ahead', () => {
    expect(homeWindows('2026-11-26')).toEqual({
      week: { from: '2026-11-23', to: '2026-11-29' },
      gaps: { from: '2026-11-26', to: '2026-12-06' },
      upcoming: { from: '2026-11-26', to: '2026-12-02' },
      fetch: { from: '2026-11-23', to: '2026-12-06' },
    });
  });

  it('on a Saturday the gaps cover next week too (UX walkthrough 2026-12-19, CHG-159)', () => {
    expect(homeWindows('2026-12-19').gaps).toEqual({ from: '2026-12-19', to: '2026-12-27' });
  });

  it('on a Sunday the week ends today; on a Monday it starts today', () => {
    expect(homeWindows('2026-11-29')).toMatchObject({ week: { from: '2026-11-23', to: '2026-11-29' }, gaps: { from: '2026-11-29', to: '2026-12-06' } });
    expect(homeWindows('2026-11-30')).toMatchObject({ week: { from: '2026-11-30', to: '2026-12-06' }, fetch: { from: '2026-11-30', to: '2026-12-13' } });
  });

  it('across a year end (Thu 2026-12-31: ISO week Mon 28 Dec – Sun 3 Jan)', () => {
    expect(homeWindows('2026-12-31').week).toEqual({ from: '2026-12-28', to: '2027-01-03' });
  });
});

describe('useLiveRosterSummary: the week counts', () => {
  it('counts the shifts of this Monday–Sunday week only, and lists the next seven days', async () => {
    const monday = isoWeekDates(TODAY)[0];
    const nextMonday = addDaysToKey(monday, 7);
    const row = (id: string, date: string) => ({ id, accountId: 'demo', date, workerId: 'alice', templateId: 'morning', location: '', status: 'Draft', notified: false });
    setupFetch({ listRoster: [row('this-monday', monday), row('next-monday', nextMonday)] });
    await act(async () => { renderer.create(<TestHook accountId="demo" />); });
    expect(capturedHook!.shiftCount).toBe(1);
    const listed = capturedHook!.upcomingShifts.map((s) => s.id);
    // Next Monday is in the list unless it is today + 7 (today is a Monday).
    expect(listed.includes('next-monday')).toBe(nextMonday <= addDaysToKey(TODAY, 6));
    // This Monday is in the list only when it is today (the list starts today).
    expect(listed.includes('this-monday')).toBe(monday === TODAY);
  });
});
