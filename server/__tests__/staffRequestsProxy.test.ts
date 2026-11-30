/**
 * @jest-environment node
 *
 * Staff requests in the secure proxy (CHG-111): input is refused with 400
 * before any database call; the SQL functions' refusals become coded answers
 * the app shows in the user's language; a member's list holds only their own
 * requests and the open offers for their role.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

import { en } from '@/locales/en';
import { es } from '@/locales/es';
import type { AuthContext } from '@/server/proxyAuth';
import { listStaffRequests, staffRequestRefusal, STAFF_REQUEST_REFUSALS, visibleSwapsForMember } from '@/server/staffRequests';
import { serverErrorText } from '@/utils/serverErrors';
import type { ShiftSwapRequest } from '@/utils/staffRequests';
import { installJwksFetch, signToken, TEST_JWKS_URL } from '../testUtils/testTokens';

type Route = { POST: (req: Request) => Promise<Response> };

const ID = '11111111-1111-4111-8111-111111111111';

describe('staff request actions: validation before the database', () => {
  let route: Route;
  let fetchSpy: jest.SpyInstance;
  const saved = { ...process.env };

  beforeAll(() => {
    process.env.CLERK_JWKS_URL = TEST_JWKS_URL;
    process.env.EXPO_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
    delete process.env.CLERK_AUTHORIZED_PARTIES;
    fetchSpy = installJwksFetch();
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- load after env is set
    route = require('../../app/api/secure-proxy+api') as Route;
  });
  afterAll(() => {
    fetchSpy.mockRestore();
    process.env = saved;
  });

  const member = () => signToken('user_m', { claims: { o: { id: 'org_sr', rol: 'org:member' } } });
  const call = async (body: Record<string, unknown>, token = member()) => {
    const res = await route.POST(
      new Request('http://localhost/api/secure-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  it.each([
    ['a claim without a worker', { action: 'claimWorker', id: ID }, /workerId must be a UUID/],
    ['a claim with a made-up id', { action: 'claimWorker', id: 'c1', workerId: ID }, /id must be a UUID/],
    ['time off ending before it starts', { action: 'requestTimeOff', request: { id: ID, startDate: '2027-02-02', endDate: '2027-02-01' } }, /on or after/],
    ['63 days off', { action: 'requestTimeOff', request: { id: ID, startDate: '2027-01-01', endDate: '2027-03-04' } }, /at most 62 days/],
    ['time off on 2027-02-30', { action: 'requestTimeOff', request: { id: ID, startDate: '2027-02-30', endDate: '2027-03-01' } }, /real YYYY-MM-DD/],
    ['a 201-character reason', { action: 'requestTimeOff', request: { id: ID, startDate: '2027-02-01', endDate: '2027-02-01', reason: 'x'.repeat(201) } }, /200 characters/],
    ['an offer of a made-up shift', { action: 'offerShift', offer: { id: ID, rosterId: 'shift-1' } }, /rosterId must be a UUID/],
    ['an answer that is not true or false', { action: 'respondToSwap', id: ID, accept: 'yes' }, /accept must be true or false/],
    ['a cancel without an id', { action: 'cancelSwap' }, /id must be a UUID/],
  ])('member: refuses %s with 400', async (_label, body, message) => {
    const res = await call(body);
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(message);
  });

  it.each([
    ['a decision that is not true or false', { action: 'decideTimeOffRequest', id: ID, approve: 'ok' }, /approve must be true or false/],
    ['a shift choice other than keep or remove', { action: 'decideTimeOffRequest', id: ID, approve: true, shiftAction: 'move', shiftIds: [ID] }, /keep or remove/],
    ['a shift choice without the shifts seen', { action: 'decideTimeOffRequest', id: ID, approve: true, shiftAction: 'remove' }, /shiftIds/],
    ['a 201-character manager note', { action: 'decideSwap', id: ID, approve: false, note: 'x'.repeat(201) }, /200 characters/],
    ['a claim decision without confirm', { action: 'decideWorkerClaim', id: ID }, /confirm must be true or false/],
  ])('manager: refuses %s with 400', async (_label, body, message) => {
    const res = await call(body, signToken('user_solo'));
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(message);
  });
});

describe('staffRequestRefusal', () => {
  it('turns a function refusal into a coded answer with its HTTP status', () => {
    expect(staffRequestRefusal({ code: 'P0001', message: 'staff_request:SWAP_TAKEN' })).toEqual({
      status: 409,
      body: { error: 'Someone else already took this shift', code: 'SWAP_TAKEN' },
    });
    expect(staffRequestRefusal({ code: 'P0002', message: 'staff_request:REQUEST_NOT_FOUND' })?.status).toBe(404);
    expect(staffRequestRefusal({ code: 'P0001', message: 'staff_request:REQUEST_NOT_LINKED' })?.status).toBe(403);
  });

  it('leaves any other error to the generic handler (no internal text reaches the user)', () => {
    expect(staffRequestRefusal({ code: 'P0001', message: 'something else' })).toBeNull();
    expect(staffRequestRefusal({ code: 'P0001', message: 'staff_request:UNKNOWN_CODE' })).toBeNull();
  });

  it('every refusal has an English and a Spanish sentence', () => {
    const missing = Object.values(STAFF_REQUEST_REFUSALS).flatMap(({ code }) =>
      [['en', en], ['es', es]].filter(([, locale]) => typeof (locale as typeof en).serverErrors[code] !== 'string').map(([lang]) => `${lang}:${code}`),
    );
    expect(missing).toEqual([]);
    const body = staffRequestRefusal({ message: 'staff_request:SWAP_TAKER_DAY_OFF' })?.body;
    expect(serverErrorText(body, es as unknown as typeof en)).toBe('Quien lo toma tiene un día libre en esa fecha. No se cambió nada');
  });
});

const swap = (over: Partial<ShiftSwapRequest>): ShiftSwapRequest => ({
  id: 's', rosterId: 'r', fromWorkerId: 'w_ana', requestedBy: 'u_ana', targetWorkerId: null, takerWorkerId: null,
  shiftDate: '2027-05-03', shiftTemplateId: 't_cook', shiftLocation: '', note: '', managerNote: '', status: 'offered',
  expiredReason: null, createdAt: '', decidedAt: null, ...over,
});

describe('what a member sees of the swaps', () => {
  const roles = new Map([['t_cook', 'Cook'], ['t_server', 'Server']]);
  const ben = { userId: 'u_ben', worker: { id: 'w_ben', role: 'Cook' } };
  const all = [
    swap({ id: 'open_cook' }),
    swap({ id: 'open_server', shiftTemplateId: 't_server' }),
    swap({ id: 'to_eve', targetWorkerId: 'w_eve' }),
    swap({ id: 'to_ben', targetWorkerId: 'w_ben' }),
    swap({ id: 'taken_by_eve', status: 'accepted', takerWorkerId: 'w_eve' }),
    swap({ id: 'bens_own', fromWorkerId: 'w_ben', requestedBy: 'u_ben' }),
    swap({ id: 'old_taken_by_ben', status: 'approved', takerWorkerId: 'w_ben' }),
  ];

  it('their own, offers to them, what they took, and open offers for their role', () => {
    expect(visibleSwapsForMember(all, ben, roles).map((s) => s.id)).toEqual(['open_cook', 'to_ben', 'bens_own', 'old_taken_by_ben']);
  });

  it('a user linked to nobody sees only what they sent', () => {
    expect(visibleSwapsForMember(all, { userId: 'u_ben', worker: null }, roles).map((s) => s.id)).toEqual(['bens_own']);
  });
});

/** A Supabase stand-in that records each query's filters and answers rows per table. */
function fakeClient(rows: Record<string, unknown[]>) {
  const queries: { table: string; filters: string[] }[] = [];
  const rpcs: string[] = [];
  const query = (table: string) => {
    const filters: string[] = [];
    queries.push({ table, filters });
    const q = {
      select: () => q,
      eq: (col: string, value: unknown) => (filters.push(`${col}=${String(value)}`), q),
      or: (expr: string) => (filters.push(`or(${expr.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/, 'SINCE')})`), q),
      not: (col: string, op: string, value: unknown) => (filters.push(`not(${col}.${op}.${String(value)})`), q),
      order: () => q,
      limit: () => Promise.resolve({ data: rows[table] ?? [], error: null }),
      maybeSingle: () => Promise.resolve({ data: (rows[table] ?? [])[0] ?? null, error: null }),
    };
    return q;
  };
  const client = { from: query, rpc: (name: string) => (rpcs.push(name), Promise.resolve({ data: 0, error: null })) };
  return { client: client as unknown as SupabaseClient, queries, rpcs };
}

describe('listStaffRequests', () => {
  const failure = jest.fn();
  const ctx = (canManage: boolean): AuthContext => ({ userId: 'u_ben', accountId: 'org_sr', canManage, insecureDev: false });

  it('expires started swaps first, then a member reads only their own claims and time off', async () => {
    const { client, queries, rpcs } = fakeClient({
      workers: [{ id: 'w_ben', name: 'Ben', role: 'Cook', archived_at: null }],
      shift_templates: [{ id: 't_cook', role: 'Cook' }],
      shift_swap_requests: [
        { id: 'open_cook', from_worker_id: 'w_ana', requested_by: 'u_ana', shift_template_id: 't_cook', status: 'offered', target_worker_id: null },
        { id: 'to_eve', from_worker_id: 'w_ana', requested_by: 'u_ana', shift_template_id: 't_cook', status: 'offered', target_worker_id: 'w_eve' },
      ],
    });
    const res = await listStaffRequests(client, ctx(false), failure);
    expect(rpcs).toEqual(['expire_shift_swaps']);
    const filtersOf = (table: string) => queries.find((q) => q.table === table)?.filters;
    expect(filtersOf('worker_claims')).toEqual(['account_id=org_sr', 'or(status.in.(pending),updated_at.gte.SINCE)', 'user_id=u_ben']);
    expect(filtersOf('time_off_requests')).toEqual(['account_id=org_sr', 'or(status.in.(pending),updated_at.gte.SINCE)', 'requested_by=u_ben']);
    expect((res.body as { swaps: ShiftSwapRequest[] }).swaps.map((s) => s.id)).toEqual(['open_cook']);
  });

  it('a manager reads the whole account, and every current link whatever its age', async () => {
    const { client, queries } = fakeClient({
      shift_swap_requests: [{ id: 'to_eve', status: 'offered', target_worker_id: 'w_eve' }],
      workers: [{ id: 'w_ana', user_id: 'u_ana' }],
    });
    const res = await listStaffRequests(client, ctx(true), failure);
    // Before: a link showed only through its confirmed claim, which leaves the list after 30 days.
    expect(queries.find((q) => q.table === 'workers')?.filters).toEqual(['account_id=org_sr', 'not(user_id.is.null)']);
    expect((res.body as { links: unknown[] }).links).toEqual([{ workerId: 'w_ana', userId: 'u_ana' }]);
    expect(queries.find((q) => q.table === 'time_off_requests')?.filters).toEqual(['account_id=org_sr', 'or(status.in.(pending),updated_at.gte.SINCE)']);
    expect((res.body as { swaps: ShiftSwapRequest[] }).swaps.map((s) => s.id)).toEqual(['to_eve']);
    expect(failure).not.toHaveBeenCalled();
  });
});
