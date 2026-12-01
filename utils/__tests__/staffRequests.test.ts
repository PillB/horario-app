/**
 * Staff requests (CHG-111): input checks and the state machines the app uses
 * to show buttons. The expected values come from the SQL functions' rules
 * (migration 20261130000118), written out by hand here, not recomputed.
 */
import {
  claimEvents,
  daysInRange,
  pendingForManager,
  swapEvents,
  timeOffEvents,
  validateShiftChoice,
  validateSwapOfferInput,
  validateTimeOffRequestInput,
  type ShiftSwapRequest,
  type TimeOffRequest,
  type Viewer,
  type WorkerClaim,
} from '../staffRequests';

const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';

describe('validateTimeOffRequestInput', () => {
  const base = { id: ID, startDate: '2027-02-01', endDate: '2027-02-01', reason: ' Wedding ' };

  it('accepts one day, trims the reason', () => {
    expect(validateTimeOffRequestInput(base)).toEqual({ ok: true, value: { ...base, reason: 'Wedding' } });
  });

  it('accepts 62 days and refuses 63 (the database check end - start < 62)', () => {
    // 2027-01-01 + 61 days = 2027-03-03 (Jan 31 + Feb 28 + 3 = 62 days inclusive).
    expect(daysInRange('2027-01-01', '2027-03-03')).toBe(62);
    expect(validateTimeOffRequestInput({ ...base, startDate: '2027-01-01', endDate: '2027-03-03' }).ok).toBe(true);
    expect(validateTimeOffRequestInput({ ...base, startDate: '2027-01-01', endDate: '2027-03-04' })).toEqual({ ok: false, error: 'a request covers at most 62 days' });
  });

  it('counts across a leap day', () => {
    expect(daysInRange('2028-02-28', '2028-03-01')).toBe(3);
  });

  it.each([
    [{ ...base, id: 'x' }, 'id must be a UUID'],
    [{ ...base, startDate: '2027-02-30' }, 'startDate must be a real YYYY-MM-DD date'],
    [{ ...base, endDate: '2027-01-31' }, 'endDate must be on or after startDate'],
    [{ ...base, reason: 'x'.repeat(201) }, 'reason must be at most 200 characters'],
    [{ ...base, reason: 5 }, 'reason must be text'],
    [null, 'request is required'],
  ])('refuses %j', (input, error) => {
    expect(validateTimeOffRequestInput(input)).toEqual({ ok: false, error });
  });
});

describe('validateSwapOfferInput and validateShiftChoice', () => {
  it('an open offer has no target', () => {
    expect(validateSwapOfferInput({ id: ID, rosterId: ID2 })).toEqual({ ok: true, value: { id: ID, rosterId: ID2, targetWorkerId: null, note: '' } });
  });
  it('refuses a made-up target', () => {
    expect(validateSwapOfferInput({ id: ID, rosterId: ID2, targetWorkerId: 'ana' })).toEqual({ ok: false, error: 'targetWorkerId must be a UUID or empty' });
  });
  it('no choice yet is null; a choice names keep or remove with the shifts seen', () => {
    expect(validateShiftChoice(undefined, undefined)).toEqual({ ok: true, value: null });
    expect(validateShiftChoice('remove', [ID])).toEqual({ ok: true, value: { action: 'remove', shiftIds: [ID] } });
    expect(validateShiftChoice('delete', [ID]).ok).toBe(false);
    expect(validateShiftChoice('keep', 'x').ok).toBe(false);
  });
});

const viewer = (over: Partial<Viewer> = {}): Viewer => ({ userId: 'u_ben', canManage: false, worker: { id: 'w_ben', name: 'Ben', role: 'Cook', archived: false }, claim: null, ...over });
const swap = (over: Partial<ShiftSwapRequest> = {}): ShiftSwapRequest => ({
  id: 's1', rosterId: 'r1', fromWorkerId: 'w_ana', requestedBy: 'u_ana', targetWorkerId: null, takerWorkerId: null,
  shiftDate: '2027-05-03', shiftTemplateId: 't1', shiftLocation: '', note: '', managerNote: '', status: 'offered',
  expiredReason: null, createdAt: '', decidedAt: null, ...over,
});

describe('swapEvents (mirrors respond_to_swap / cancel_swap / decide_swap)', () => {
  it('an open offer: a coworker with the role may accept, never refuse', () => {
    expect(swapEvents(swap(), viewer(), 'Cook')).toEqual(['accept']);
  });
  it('an open offer for another role offers nothing to Ben', () => {
    expect(swapEvents(swap(), viewer(), 'Server')).toEqual([]);
  });
  it('a direct offer: only the named person accepts or refuses', () => {
    expect(swapEvents(swap({ targetWorkerId: 'w_ben' }), viewer(), 'Cook')).toEqual(['accept', 'refuse']);
    expect(swapEvents(swap({ targetWorkerId: 'w_eve' }), viewer(), 'Cook')).toEqual([]);
  });
  it('the requester can cancel while open, not take their own shift', () => {
    const ana = viewer({ userId: 'u_ana', worker: { id: 'w_ana', name: 'Ana', role: 'Cook', archived: false } });
    expect(swapEvents(swap(), ana, 'Cook')).toEqual(['cancel']);
    expect(swapEvents(swap({ status: 'accepted', takerWorkerId: 'w_ben' }), ana, 'Cook')).toEqual(['cancel']);
    expect(swapEvents(swap({ status: 'approved', takerWorkerId: 'w_ben' }), ana, 'Cook')).toEqual([]);
  });
  it('a manager approves only once someone accepted, and may decline while open', () => {
    const boss = viewer({ userId: 'u_boss', canManage: true, worker: null });
    expect(swapEvents(swap(), boss, 'Cook')).toEqual(['decline']);
    expect(swapEvents(swap({ status: 'accepted', takerWorkerId: 'w_ben' }), boss, 'Cook')).toEqual(['approve', 'decline']);
    expect(swapEvents(swap({ status: 'expired' }), boss, 'Cook')).toEqual([]);
  });
  it('former staff and unlinked users cannot take shifts', () => {
    expect(swapEvents(swap(), viewer({ worker: { id: 'w_ben', name: 'Ben', role: 'Cook', archived: true } }), 'Cook')).toEqual([]);
    expect(swapEvents(swap(), viewer({ worker: null }), 'Cook')).toEqual([]);
  });
});

describe('claimEvents and timeOffEvents', () => {
  const claim: WorkerClaim = { id: 'c1', workerId: 'w', userId: 'u_ben', status: 'pending', createdAt: '', decidedAt: null };
  const request: TimeOffRequest = {
    id: 'r', workerId: 'w', requestedBy: 'u_ben', startDate: '2027-02-01', endDate: '2027-02-02', reason: '', status: 'pending',
    managerNote: '', shiftAction: null, createdAt: '', decidedAt: null,
  };
  it('pending: the manager decides, the sender cancels', () => {
    expect(claimEvents(claim, { userId: 'u_ben', canManage: false })).toEqual(['cancel']);
    expect(claimEvents(claim, { userId: 'u_boss', canManage: true })).toEqual(['confirm', 'reject']);
    expect(timeOffEvents(request, { userId: 'u_ben', canManage: false })).toEqual(['cancel']);
    expect(timeOffEvents(request, { userId: 'u_boss', canManage: true })).toEqual(['approve', 'decline']);
  });
  it('a decided request has no event left', () => {
    expect(claimEvents({ ...claim, status: 'confirmed' }, { userId: 'u_boss', canManage: true })).toEqual([]);
    expect(timeOffEvents({ ...request, status: 'approved' }, { userId: 'u_ben', canManage: true })).toEqual([]);
  });
  it('counts what waits for a manager: pending claims and time off, accepted swaps', () => {
    expect(
      pendingForManager({
        claims: [claim, { ...claim, id: 'c2', status: 'rejected' }],
        timeOff: [request],
        swaps: [swap(), swap({ id: 's2', status: 'accepted', takerWorkerId: 'w_ben' })],
      }),
    ).toBe(3);
  });
});
