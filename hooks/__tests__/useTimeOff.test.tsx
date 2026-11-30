/**
 * CHG-098: days off are stored through the proxy (`worker_time_off`), and the
 * days an earlier version kept on the device are uploaded once.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { deleteTimeOff, fetchTimeOff, importTimeOff, upsertTimeOff } from '@/services/rosterService';
import { fetchDaysOffOn, useTimeOff } from '../useTimeOff';

jest.mock('@/services/logger', () => ({ log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@/services/rosterService', () => ({
  fetchTimeOff: jest.fn(),
  upsertTimeOff: jest.fn(),
  importTimeOff: jest.fn(),
  deleteTimeOff: jest.fn(),
}));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const W1 = '11111111-1111-4111-8111-111111111111';
const W2 = '22222222-2222-4222-8222-222222222222';
const row = (id: string, workerId: string, date: string, reason = '') => ({ id, accountId: 'acc', workerId, date, reason });
const deviceKey = (workerId: string) => `@horario/availability_exceptions/${workerId}`;
const flush = async () => { await act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); }); };

const WORKERS = [W1, W2];

function renderHook() {
  let result: ReturnType<typeof useTimeOff> | null = null;
  function Consumer() {
    result = useTimeOff('acc', WORKERS);
    return null;
  }
  let tree: renderer.ReactTestRenderer | null = null;
  act(() => { tree = renderer.create(<Consumer />); });
  return { get: () => result!, unmount: () => act(() => { tree!.unmount(); }) };
}

describe('useTimeOff', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    (fetchTimeOff as jest.Mock).mockResolvedValue({ ok: true, data: [row('a', W1, '2026-12-24', 'Holiday')], truncated: false });
  });

  it('loads the stored days off', async () => {
    const hook = renderHook();
    await flush();
    expect(hook.get().timeOff).toEqual([{ id: 'a', workerId: W1, date: '2026-12-24', reason: 'Holiday' }]);
    hook.unmount();
  });

  it('shows a new day at once and keeps the stored row when the save succeeds', async () => {
    (upsertTimeOff as jest.Mock).mockResolvedValue({ success: true, timeOff: row('b', W2, '2026-12-25') });
    const hook = renderHook();
    await flush();
    await act(async () => { await hook.get().addTimeOff(W2, '2026-12-25', ' Family '); });
    expect(upsertTimeOff).toHaveBeenCalledWith({ id: expect.stringMatching(UUID_RE), workerId: W2, date: '2026-12-25', reason: 'Family' });
    expect(hook.get().timeOff.map((item) => item.id)).toEqual(['a', 'b']);
    hook.unmount();
  });

  it('sends the same client id again when a save is retried after it failed (CHG-110), a new one after it succeeded', async () => {
    (upsertTimeOff as jest.Mock)
      .mockResolvedValueOnce({ success: false, error: 'Network request failed' })
      .mockImplementation(async (t: { id: string }) => ({ success: true, timeOff: row(t.id, W2, '2026-12-25') }));
    const hook = renderHook();
    await flush();
    await act(async () => { await hook.get().addTimeOff(W2, '2026-12-25', ''); });
    await flush();
    await act(async () => { await hook.get().addTimeOff(W2, '2026-12-25', ''); });
    const [first, retry] = (upsertTimeOff as jest.Mock).mock.calls.map(([t]) => (t as { id: string }).id);
    expect(first).toMatch(UUID_RE);
    expect(retry).toBe(first);
    await act(async () => { await hook.get().addTimeOff(W2, '2026-12-26', ''); });
    expect((upsertTimeOff as jest.Mock).mock.calls[2][0].id).not.toBe(first);
    hook.unmount();
  });

  it('takes the day back out when the server refuses it', async () => {
    (upsertTimeOff as jest.Mock).mockResolvedValue({ success: false, error: 'Only an admin of this business can change the schedule' });
    const hook = renderHook();
    await flush();
    let result: Awaited<ReturnType<ReturnType<typeof useTimeOff>['addTimeOff']>> | undefined;
    await act(async () => { result = await hook.get().addTimeOff(W2, '2026-12-25', ''); });
    expect(result).toEqual({ success: false, error: 'Only an admin of this business can change the schedule' });
    expect(hook.get().timeOff.map((item) => item.id)).toEqual(['a']);
    hook.unmount();
  });

  it('refuses a date that is not a real day without calling the server', async () => {
    const hook = renderHook();
    await flush();
    let result: { success: boolean } | undefined;
    await act(async () => { result = await hook.get().addTimeOff(W1, '2026-02-31', ''); });
    expect(result?.success).toBe(false);
    expect(upsertTimeOff).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('restores a removed day when the delete fails', async () => {
    (deleteTimeOff as jest.Mock).mockResolvedValue({ success: false, error: 'Server error (500)' });
    const hook = renderHook();
    await flush();
    await act(async () => { await hook.get().removeTimeOff('a'); });
    expect(hook.get().timeOff.map((item) => item.id)).toEqual(['a']);
    hook.unmount();
  });

  it("uploads every worker's device days off in one request (CHG-110), and clears them once saved", async () => {
    await AsyncStorage.setItem(deviceKey(W1), JSON.stringify([
      { date: '2026-12-31', reason: 'Old', createdAt: 'x' },
      { date: '2026-02-31', reason: 'not a day', createdAt: 'x' },
    ]));
    await AsyncStorage.setItem(deviceKey(W2), JSON.stringify([{ date: '2027-01-01', reason: ' ', createdAt: 'x' }]));
    (importTimeOff as jest.Mock).mockResolvedValue({ success: true, timeOff: [] });
    const hook = renderHook();
    await flush();
    await flush();
    expect(upsertTimeOff).not.toHaveBeenCalled();
    expect(importTimeOff).toHaveBeenCalledTimes(1);
    expect(importTimeOff).toHaveBeenCalledWith([
      { id: expect.stringMatching(UUID_RE), workerId: W1, date: '2026-12-31', reason: 'Old' },
      { id: expect.stringMatching(UUID_RE), workerId: W2, date: '2027-01-01', reason: '' },
    ]);
    expect(await AsyncStorage.getItem(deviceKey(W1))).toBeNull();
    expect(await AsyncStorage.getItem(deviceKey(W2))).toBeNull();
    hook.unmount();
  });

  it('keeps every device day off when the one upload is refused: nothing is half uploaded', async () => {
    await AsyncStorage.setItem(deviceKey(W1), JSON.stringify([{ date: '2026-12-31', reason: 'Old', createdAt: 'x' }]));
    await AsyncStorage.setItem(deviceKey(W2), JSON.stringify([{ date: '2027-01-01', reason: '', createdAt: 'x' }]));
    (importTimeOff as jest.Mock).mockResolvedValue({ success: false, error: 'offline' });
    const hook = renderHook();
    await flush();
    await flush();
    expect(importTimeOff).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(deviceKey(W1))).not.toBeNull();
    expect(await AsyncStorage.getItem(deviceKey(W2))).not.toBeNull();
    hook.unmount();
  });
});

describe('fetchDaysOffOn (CHG-108: the week of an auto-assign run)', () => {
  it('returns each worker off on each date asked, reading only those dates', async () => {
    (fetchTimeOff as jest.Mock).mockImplementation(async (date: string) => ({
      ok: true,
      data: date === '2026-12-24' ? [row('a', W1, '2026-12-24'), row('b', W2, '2026-12-24')] : date === '2026-12-26' ? [row('c', W1, '2026-12-26')] : [],
      truncated: false,
    }));
    const result = await fetchDaysOffOn(['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-24']);
    expect((fetchTimeOff as jest.Mock).mock.calls.map(([d]) => d).sort()).toEqual(['2026-12-24', '2026-12-25', '2026-12-26']);
    expect(result).toEqual({
      ok: true,
      daysOff: [
        { workerId: W1, date: '2026-12-24' },
        { workerId: W2, date: '2026-12-24' },
        { workerId: W1, date: '2026-12-26' },
      ],
    });
  });

  it('reports a failed read of any date instead of "nobody is off"', async () => {
    (fetchTimeOff as jest.Mock).mockImplementation(async (date: string) =>
      date === '2026-12-25' ? { ok: false, error: 'Server error (500)' } : { ok: true, data: [], truncated: false });
    expect(await fetchDaysOffOn(['2026-12-24', '2026-12-25'])).toEqual({ ok: false, error: 'Server error (500)' });
  });
});
