/**
 * useStaffRequests (CHG-111):
 * - a retry after a failed send reuses the same client id (the server answers
 *   the stored request instead of creating a second one); a new request after
 *   a success gets a new id;
 * - every event reloads the lists, also after a refusal, and shows the refusal;
 * - the schedule reload is asked for only after an approval that succeeded;
 * - a manager's pending count comes from the loaded lists;
 * - a kept id is dropped once a reload lists its request (the save went through);
 * - a tenant switch clears the lists and the kept ids and loads the new account (CHG-111 fixes).
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { useStaffRequests, type StaffRequestsState } from '../useStaffRequests';

const mockApi = {
  decideTimeOffRequest: jest.fn(),
  fetchViewer: jest.fn(),
  fetchStaffRequests: jest.fn(),
  requestTimeOff: jest.fn(),
  decideSwap: jest.fn(),
  offerShift: jest.fn(),
};
jest.mock('@/services/staffRequestService', () => ({
  fetchViewer: (...a: unknown[]) => mockApi.fetchViewer(...a),
  fetchStaffRequests: (...a: unknown[]) => mockApi.fetchStaffRequests(...a),
  requestTimeOff: (...a: unknown[]) => mockApi.requestTimeOff(...a),
  decideSwap: (...a: unknown[]) => mockApi.decideSwap(...a),
  decideTimeOffRequest: (...a: unknown[]) => mockApi.decideTimeOffRequest(...a),
  offerShift: (...a: unknown[]) => mockApi.offerShift(...a),
}));

const lists = {
  claims: [{ id: 'c', workerId: 'w', userId: 'u', status: 'pending' }],
  timeOff: [],
  swaps: [{ id: 's', status: 'accepted' }, { id: 's2', status: 'offered' }],
  truncated: false,
};

let state!: StaffRequestsState;
function Probe({ onScheduleChanged, accountId }: { onScheduleChanged?: () => void; accountId?: string }) {
  state = useStaffRequests({ onScheduleChanged, accountId });
  return null;
}

const mount = async (onScheduleChanged?: () => void, accountId = 'acct_a') => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<Probe onScheduleChanged={onScheduleChanged} accountId={accountId} />);
  });
  return tree;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockApi.fetchViewer.mockResolvedValue({ ok: true, data: { userId: 'u_boss', canManage: true, worker: null, claim: null } });
  mockApi.fetchStaffRequests.mockResolvedValue({ ok: true, data: lists });
});

it('counts what waits for a manager: the pending claim and the accepted swap', async () => {
  await mount();
  expect(state.pendingCount).toBe(2);
});

it('retries a lost time-off request with the same id, and uses a new id after it was saved', async () => {
  mockApi.requestTimeOff
    .mockResolvedValueOnce({ success: false, error: 'Network request failed' })
    .mockResolvedValueOnce({ success: true, request: {} })
    .mockResolvedValueOnce({ success: true, request: {} });
  await mount();
  await act(async () => {
    await state.askTimeOff('2027-02-01', '2027-02-03', '');
  });
  expect(state.actionError).toBe('Network request failed');
  await act(async () => {
    await state.askTimeOff('2027-02-01', '2027-02-03', '');
  });
  await act(async () => {
    await state.askTimeOff('2027-02-01', '2027-02-03', '');
  });
  const ids = mockApi.requestTimeOff.mock.calls.map((c) => (c[0] as { id: string }).id);
  expect(ids[0]).toBe(ids[1]);
  expect(ids[2]).not.toBe(ids[1]);
  expect(state.actionError).toBeNull();
});

it('reloads after a refusal and asks for a schedule reload only after a successful approval', async () => {
  const onScheduleChanged = jest.fn();
  mockApi.decideSwap
    .mockResolvedValueOnce({ success: false, error: 'The person taking it has a day off on that date. Nothing was swapped', status: 409 })
    .mockResolvedValueOnce({ success: true, swap: {} })
    .mockResolvedValueOnce({ success: true, swap: {} });
  await mount(onScheduleChanged);
  const loadsBefore = mockApi.fetchStaffRequests.mock.calls.length;
  await act(async () => {
    await state.decideSwap('s', true, '');
  });
  expect(state.actionError).toMatch(/day off/);
  expect(onScheduleChanged).not.toHaveBeenCalled();
  expect(mockApi.fetchStaffRequests.mock.calls.length).toBe(loadsBefore + 1);
  await act(async () => {
    await state.decideSwap('s', false, '');
  });
  expect(onScheduleChanged).not.toHaveBeenCalled();
  await act(async () => {
    await state.decideSwap('s', true, '');
  });
  expect(onScheduleChanged).toHaveBeenCalledTimes(1);
});

it('shows a load error instead of an empty inbox', async () => {
  mockApi.fetchStaffRequests.mockResolvedValue({ ok: false, error: 'Server error (500)' });
  await mount();
  expect(state.loadError).toBe('Server error (500)');
  expect(state.viewer).toBeNull();
});

it('does not reload the schedule when approving time off only asked which shifts to keep', async () => {
  const onScheduleChanged = jest.fn();
  mockApi.decideTimeOffRequest
    .mockResolvedValueOnce({ success: true, outcome: 'needs_choice', request: {}, shifts: [{ id: 'x' }], daysOff: 0, removedShifts: 0 })
    .mockResolvedValueOnce({ success: true, outcome: 'approved', request: {}, daysOff: 2, removedShifts: 1 });
  await mount(onScheduleChanged);
  await act(async () => {
    await state.decideTimeOff('r', true, '');
  });
  expect(onScheduleChanged).not.toHaveBeenCalled();
  await act(async () => {
    await state.decideTimeOff('r', true, '', { action: 'remove', shiftIds: ['x'] });
  });
  expect(onScheduleChanged).toHaveBeenCalledTimes(1);
});

it('drops a kept id once a reload lists the request, so offering again later is a new request', async () => {
  // The first offer was saved but its answer was lost; the reload after it lists the saved offer.
  mockApi.offerShift.mockResolvedValueOnce({ success: false, error: 'Network request failed' }).mockResolvedValue({ success: true, swap: {} });
  await mount();
  mockApi.fetchStaffRequests.mockImplementation(async () => {
    const sent = (mockApi.offerShift.mock.calls[0]?.[0] as { id: string } | undefined)?.id;
    return { ok: true, data: { ...lists, swaps: sent ? [{ id: sent, status: 'cancelled' }] : [] } };
  });
  await act(async () => {
    await state.offerShift('shift1', null, '');
  });
  await act(async () => {
    await state.offerShift('shift1', null, '');
  });
  const ids = mockApi.offerShift.mock.calls.map((c) => (c[0] as { id: string }).id);
  // Before: the second offer reused the first id and the server answered the cancelled row as a success.
  expect(ids[1]).not.toBe(ids[0]);
});

it('a tenant switch clears the old lists and kept ids and loads the new account', async () => {
  mockApi.requestTimeOff.mockResolvedValue({ success: false, error: 'Network request failed' });
  const tree = await mount(undefined, 'acct_a');
  await act(async () => {
    await state.askTimeOff('2027-02-01', '2027-02-01', '');
  });
  const loadsBefore = mockApi.fetchStaffRequests.mock.calls.length;
  let release!: () => void;
  mockApi.fetchStaffRequests.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({ ok: true, data: { ...lists, claims: [] } }))));
  await act(async () => {
    tree.update(<Probe accountId="acct_b" />);
  });
  // While the new account loads, nothing of the old one is on screen.
  expect([state.claims, state.swaps, state.viewer]).toEqual([[], [], null]);
  await act(async () => {
    release();
  });
  expect(mockApi.fetchStaffRequests.mock.calls.length).toBe(loadsBefore + 1);
  await act(async () => {
    await state.askTimeOff('2027-02-01', '2027-02-01', '');
  });
  const ids = mockApi.requestTimeOff.mock.calls.map((c) => (c[0] as { id: string }).id);
  expect(ids[1]).not.toBe(ids[0]);
});
