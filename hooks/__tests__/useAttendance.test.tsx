/**
 * useAttendance (CHG-111): the screen shows "saving" (no device time) until the
 * server's stored entry arrives, rolls back a refused write, keeps the client id
 * of a clock in until it is saved, and sends a correction with the updatedAt
 * exactly as it was received.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { clockIn, clockOut, correctAttendance, fetchAttendance } from '@/services/rosterService';
import { useAttendance } from '../useAttendance';

jest.mock('@/services/logger', () => ({ log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@/services/rosterService', () => ({
  fetchAttendance: jest.fn(),
  clockIn: jest.fn(),
  clockOut: jest.fn(),
  correctAttendance: jest.fn(),
}));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const W1 = '11111111-1111-4111-8111-111111111111';
const R1 = '22222222-2222-4222-8222-222222222222';
// Microseconds a Date round trip would drop.
const STORED = '2026-11-30T13:05:00.123456+00:00';

const entry = (id: string, over: Record<string, unknown> = {}) => ({
  id, accountId: 'acc', workerId: W1, rosterId: R1, clockIn: '2026-11-30T13:00:00+00:00', clockOut: null, source: 'manager',
  correctedAt: null, createdBy: 'u', updatedBy: 'u', createdAt: '2026-11-30T13:00:00+00:00', updatedAt: STORED, ...over,
});

const flush = async () => { await act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); }); };

function renderHook(range = { fromDate: '2026-11-29', toDate: '2026-11-30' }) {
  let result: ReturnType<typeof useAttendance> | null = null;
  function Consumer() {
    result = useAttendance('acc', range);
    return null;
  }
  let tree: renderer.ReactTestRenderer | null = null;
  act(() => { tree = renderer.create(<Consumer />); });
  return { get: () => result!, unmount: () => act(() => { tree!.unmount(); }) };
}

describe('useAttendance', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (fetchAttendance as jest.Mock).mockResolvedValue({ ok: true, data: [], truncated: false });
  });

  it('loads the range it was given', async () => {
    (fetchAttendance as jest.Mock).mockResolvedValue({ ok: true, data: [entry('e0')], truncated: false });
    const hook = renderHook();
    await flush();
    expect(fetchAttendance).toHaveBeenCalledWith({ fromDate: '2026-11-29', toDate: '2026-11-30' });
    expect(hook.get().entries.map((e) => e.id)).toEqual(['e0']);
    hook.unmount();
  });

  it('shows a clock in as pending with no time of its own, then the stored entry', async () => {
    let answer: (v: unknown) => void = () => {};
    (clockIn as jest.Mock).mockImplementation((e: { id: string }) => new Promise((resolve) => { answer = () => resolve({ success: true, entry: entry(e.id) }); }));
    const hook = renderHook();
    await flush();
    let pending: Promise<unknown> = Promise.resolve();
    act(() => { pending = hook.get().clockIn(W1, R1); });
    expect(hook.get().entries).toEqual([expect.objectContaining({ workerId: W1, rosterId: R1, clockIn: '', pending: 'in' })]);
    await act(async () => { answer(null); await pending; });
    const sent = (clockIn as jest.Mock).mock.calls[0][0];
    expect(sent).toEqual({ id: expect.stringMatching(UUID_RE), workerId: W1, rosterId: R1 });
    expect(hook.get().entries).toEqual([entry(sent.id)]);
    hook.unmount();
  });

  // CHG-111 red-team fix: the answer of a saved clock in was lost; the reload lists the entry; after a
  // clock out the person clocks in again on the same shift. The old id would be refused (closed entry).
  it('drops a kept id once a reload lists its entry, so the next clock in on that shift is a new one', async () => {
    (clockIn as jest.Mock)
      .mockResolvedValueOnce({ success: false, error: 'Network request failed' })
      .mockImplementation(async (e: { id: string }) => ({ success: true, entry: entry(e.id) }));
    const hook = renderHook();
    await flush();
    await act(async () => { await hook.get().clockIn(W1, R1); });
    const first = (clockIn as jest.Mock).mock.calls[0][0].id as string;
    (fetchAttendance as jest.Mock).mockResolvedValue({ ok: true, data: [entry(first, { clockOut: '2026-11-30T17:00:00+00:00' })], truncated: false });
    await act(async () => { await hook.get().refresh(); });
    await flush();
    await act(async () => { await hook.get().clockIn(W1, R1); });
    const second = (clockIn as jest.Mock).mock.calls[1][0].id as string;
    expect(second).not.toBe(first);
    hook.unmount();
  });

  it('removes a refused clock in and sends the same id when it is pressed again', async () => {
    (clockIn as jest.Mock)
      .mockResolvedValueOnce({ success: false, error: 'This person is already clocked in. Clock them out first', status: 409 })
      .mockImplementation(async (e: { id: string }) => ({ success: true, entry: entry(e.id) }));
    const hook = renderHook();
    await flush();
    let first: { success: boolean; error?: string } = { success: true };
    await act(async () => { first = await hook.get().clockIn(W1, R1); });
    expect(first).toEqual({ success: false, error: 'This person is already clocked in. Clock them out first', status: 409 });
    await flush();
    expect(hook.get().entries).toEqual([]);
    await act(async () => { await hook.get().clockIn(W1, R1); });
    const [a, b] = (clockIn as jest.Mock).mock.calls.map(([e]) => (e as { id: string }).id);
    expect(b).toBe(a);
    // After a success the next clock in of the same person and shift is a new entry.
    await act(async () => { await hook.get().clockIn(W1, R1); });
    expect((clockIn as jest.Mock).mock.calls[2][0].id).not.toBe(a);
    hook.unmount();
  });

  it('puts an open entry back when the clock out is refused', async () => {
    (fetchAttendance as jest.Mock).mockResolvedValue({ ok: true, data: [entry('e1')], truncated: false });
    (clockOut as jest.Mock).mockResolvedValue({ success: false, error: 'Server error (500)', status: 500 });
    const hook = renderHook();
    await flush();
    await act(async () => { await hook.get().clockOut('e1'); });
    await flush();
    expect(hook.get().entries).toEqual([entry('e1')]);
    hook.unmount();
  });

  it('sends a correction with the updatedAt exactly as received and shows the stored answer', async () => {
    (fetchAttendance as jest.Mock).mockResolvedValue({ ok: true, data: [entry('e1')], truncated: false });
    const saved = entry('e1', { clockIn: '2026-11-30T12:55:00+00:00', clockOut: '2026-11-30T21:00:00+00:00', correctedAt: '2026-11-30T22:00:00+00:00' });
    (correctAttendance as jest.Mock).mockResolvedValue({ success: true, entry: saved });
    const hook = renderHook();
    await flush();
    await act(async () => {
      await hook.get().correct('e1', { clockIn: '2026-11-30T12:55:00.000Z', clockOut: '2026-11-30T21:00:00.000Z' }, 'forgot');
    });
    expect(correctAttendance).toHaveBeenCalledWith(
      { id: 'e1', clockIn: '2026-11-30T12:55:00.000Z', clockOut: '2026-11-30T21:00:00.000Z', reason: 'forgot' },
      STORED,
    );
    expect(hook.get().entries).toEqual([saved]);
    hook.unmount();
  });

  it('reloads after a refused correction (someone else changed it), showing their version', async () => {
    const theirs = entry('e1', { clockOut: '2026-11-30T20:00:00+00:00', updatedAt: '2026-11-30T20:00:00.5+00:00' });
    (fetchAttendance as jest.Mock)
      .mockResolvedValueOnce({ ok: true, data: [entry('e1')], truncated: false })
      .mockResolvedValue({ ok: true, data: [theirs], truncated: false });
    (correctAttendance as jest.Mock).mockResolvedValue({ success: false, error: 'Someone else changed this', status: 409 });
    const hook = renderHook();
    await flush();
    await act(async () => { await hook.get().correct('e1', { clockIn: '2026-11-30T12:00:00.000Z', clockOut: null }, 'x'); });
    await flush();
    expect(fetchAttendance).toHaveBeenCalledTimes(2);
    expect(hook.get().entries).toEqual([theirs]);
    hook.unmount();
  });
});
