/**
 * @jest-environment node
 *
 * Attendance in the secure proxy (CHG-111), without a database: the service
 * client is a fake that records each rpc / select and answers what the SQL
 * functions of 20261130000117_attendance.sql answer.
 *   - the client never sends the time of a clock in or out, and the actor is the session's user;
 *   - bad input is a 400 before any database call;
 *   - every sentence the SQL raises for the manager reaches the app as a coded refusal;
 *   - a correction is sent with the updatedAt exactly as received; {conflict: true} is 409.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

import { installJwksFetch, signToken, TEST_JWKS_URL } from '../testUtils/testTokens';
import { en } from '@/locales/en';
import { es } from '@/locales/es';

type Route = { POST: (req: Request) => Promise<Response> };
type RpcAnswer = { data: unknown; error: { code?: string; message?: string } | null };

const W1 = '11111111-1111-4111-8111-111111111111';
const R1 = '22222222-2222-4222-8222-222222222222';
const E1 = '44444444-4444-4444-8444-444444444444';
const STORED = '2026-11-30T13:05:00.123456+00:00';

const mockRpc = jest.fn<Promise<RpcAnswer>, [string, Record<string, unknown>]>();
const selects: { or?: string; eq: [string, unknown][] }[] = [];
/** What the next table request answers. */
let tableAnswer: RpcAnswer = { data: [], error: null };

/** A query chain that records its filters and answers `tableAnswer`. */
const mockSelect = () => {
  const seen: { or?: string; eq: [string, unknown][] } = { eq: [] };
  selects.push(seen);
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  Object.assign(chain, {
    select: self,
    eq: (col: string, val: unknown) => { seen.eq.push([col, val]); return chain; },
    or: (filter: string) => { seen.or = filter; return chain; },
    order: self,
    range: self,
    delete: self,
    then: (resolve: (v: RpcAnswer) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(tableAnswer).then(resolve, reject),
  });
  return chain;
};

jest.mock('@/server/serviceClient', () => ({
  getServiceClient: () => ({ rpc: (name: string, args: Record<string, unknown>) => mockRpc(name, args), from: () => mockSelect() }),
}));
// The plan gate has its own tests (plans.test.ts); here every account is under its limits.
jest.mock('@/server/plans', () => ({ ...jest.requireActual('@/server/plans'), gatedClient: (client: unknown) => client }));

const row = (over: Record<string, unknown> = {}) => ({
  id: E1, account_id: 'user_mgr', worker_id: W1, roster_id: R1, clock_in: '2026-11-30T13:00:00+00:00', clock_out: null,
  source: 'manager', corrected_at: null, created_by: 'user_mgr', updated_by: 'user_mgr',
  created_at: '2026-11-30T13:00:00+00:00', updated_at: STORED, ...over,
});

describe('secure proxy attendance', () => {
  let route: Route;
  let fetchSpy: jest.SpyInstance;
  const saved = { ...process.env };

  beforeAll(() => {
    process.env.CLERK_JWKS_URL = TEST_JWKS_URL;
    process.env.EXPO_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
    delete process.env.CLERK_AUTHORIZED_PARTIES;
    fetchSpy = installJwksFetch();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- load after env is set
    route = require('../../app/api/secure-proxy+api') as Route;
  });

  afterAll(() => {
    fetchSpy.mockRestore();
    jest.restoreAllMocks();
    process.env = saved;
  });

  beforeEach(() => {
    mockRpc.mockReset();
    selects.length = 0;
    tableAnswer = { data: [], error: null };
  });

  const call = async (body: Record<string, unknown>) => {
    const res = await route.POST(
      new Request('http://localhost/api/secure-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${signToken('user_mgr')}` },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  it('clocks in with the session user as the actor and no time from the client', async () => {
    mockRpc.mockResolvedValue({ data: row({ planned_start: '08:00', planned_end: '16:00', planned_time_zone: 'America/Lima' }), error: null });
    // A time sent by a client is not part of the request to the database.
    const res = await call({ action: 'clockIn', entry: { id: E1, workerId: W1, rosterId: R1, clockIn: '2020-01-01T00:00:00Z' } });
    expect(res.status).toBe(200);
    expect(mockRpc.mock.calls).toEqual([
      ['attendance_clock_in', { p_account_id: 'user_mgr', p_id: E1, p_worker_id: W1, p_roster_id: R1, p_actor: 'user_mgr' }],
    ]);
    expect(res.body.entry).toEqual({
      id: E1, accountId: 'user_mgr', workerId: W1, rosterId: R1, clockIn: '2026-11-30T13:00:00+00:00', clockOut: null,
      source: 'manager', correctedAt: null, createdBy: 'user_mgr', updatedBy: 'user_mgr',
      createdAt: '2026-11-30T13:00:00+00:00', updatedAt: STORED,
      // The shift's plan as it was at the clock in (20261130000120).
      plannedStart: '08:00', plannedEnd: '16:00', plannedTimeZone: 'America/Lima',
    });
  });

  // CHG-111 red-team fix: a clock in was gated by the people limit; the record of entry is a legal duty.
  it('gates no attendance action by the plan: clock in, clock out and corrections are the record of work', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- the route module, loaded above with its env
    const { SCHEDULING_WRITE_ACTIONS } = require('../../app/api/secure-proxy+api') as { SCHEDULING_WRITE_ACTIONS: Set<string> };
    const { needsPlan } = jest.requireActual('@/server/plans') as typeof import('@/server/plans');
    expect(['clockIn', 'clockOut', 'correctAttendance', 'listAttendance'].map((a) => [a, needsPlan(a, SCHEDULING_WRITE_ACTIONS)])).toEqual([
      ['clockIn', false], ['clockOut', false], ['correctAttendance', false], ['listAttendance', false],
    ]);
  });

  it('clocks in without a shift as rosterId null', async () => {
    mockRpc.mockResolvedValue({ data: row({ roster_id: null }), error: null });
    await call({ action: 'clockIn', entry: { id: E1, workerId: W1 } });
    expect(mockRpc.mock.calls[0][1]).toMatchObject({ p_roster_id: null });
  });

  it('clocks out by id only', async () => {
    mockRpc.mockResolvedValue({ data: row({ clock_out: '2026-11-30T21:00:00+00:00' }), error: null });
    const res = await call({ action: 'clockOut', id: E1, clockOut: '2020-01-01T00:00:00Z' });
    expect(res.status).toBe(200);
    expect(mockRpc.mock.calls).toEqual([['attendance_clock_out', { p_account_id: 'user_mgr', p_id: E1, p_actor: 'user_mgr' }]]);
  });

  it('sends a correction with the trimmed reason and the updatedAt exactly as received', async () => {
    mockRpc.mockResolvedValue({ data: row({ corrected_at: STORED }), error: null });
    const res = await call({
      action: 'correctAttendance',
      correction: { id: E1, clockIn: '2026-11-02T08:00:00-05:00', clockOut: '2026-11-02T16:00:00-05:00', reason: '  forgot  ' },
      ifUpdatedAt: STORED,
    });
    expect(res.status).toBe(200);
    expect(mockRpc.mock.calls[0]).toEqual(['attendance_correct', {
      p_account_id: 'user_mgr', p_id: E1, p_clock_in: '2026-11-02T08:00:00-05:00', p_clock_out: '2026-11-02T16:00:00-05:00',
      p_if_updated_at: STORED, p_reason: 'forgot', p_actor: 'user_mgr',
    }]);
  });

  it('answers 409 EDIT_CONFLICT when the entry changed since it was read', async () => {
    mockRpc.mockResolvedValue({ data: { conflict: true }, error: null });
    const res = await call({
      action: 'correctAttendance', correction: { id: E1, clockIn: '2026-11-30T08:00:00Z', clockOut: null, reason: 'x' }, ifUpdatedAt: STORED,
    });
    expect(res).toEqual({ status: 409, body: expect.objectContaining({ code: 'EDIT_CONFLICT' }) });
  });

  it.each([
    ['a clock in with a made-up id', { action: 'clockIn', entry: { id: 'e1', workerId: W1 } }, /entry.id must be a UUID/],
    ['a clock in for a shift id that is not a UUID', { action: 'clockIn', entry: { id: E1, workerId: W1, rosterId: 'shift-1' } }, /rosterId/],
    ['a clock out of a made-up id', { action: 'clockOut', id: 'e1' }, /UUID/],
    ['a correction without a reason', { action: 'correctAttendance', correction: { id: E1, clockIn: '2026-11-30T08:00:00Z', clockOut: null, reason: ' ' }, ifUpdatedAt: STORED }, /reason/],
    ['a correction with a time without an offset', { action: 'correctAttendance', correction: { id: E1, clockIn: '2026-11-30T08:00', clockOut: null, reason: 'x' }, ifUpdatedAt: STORED }, /offset/],
    ['a correction in the future', { action: 'correctAttendance', correction: { id: E1, clockIn: '2999-01-01T08:00:00Z', clockOut: null, reason: 'x' }, ifUpdatedAt: STORED }, /future/],
    ['a correction that ends before it starts', { action: 'correctAttendance', correction: { id: E1, clockIn: '2026-11-30T08:00:00Z', clockOut: '2026-11-30T07:00:00Z', reason: 'x' }, ifUpdatedAt: STORED }, /after the entry/],
    ['a correction without the version read', { action: 'correctAttendance', correction: { id: E1, clockIn: '2026-11-30T08:00:00Z', clockOut: null, reason: 'x' } }, /ifUpdatedAt/],
    ['a list without dates', { action: 'listAttendance' }, /fromDate and toDate/],
    ['a list that ends before it starts', { action: 'listAttendance', fromDate: '2026-11-30', toDate: '2026-11-01' }, /on or after/],
    ['a list of 401 days', { action: 'listAttendance', fromDate: '2025-01-01', toDate: '2026-02-06' }, /400 days/],
  ])('refuses %s with 400 before any database call', async (_name, body, message) => {
    const res = await call(body);
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(message);
    expect(mockRpc).not.toHaveBeenCalled();
    expect(selects).toEqual([]);
  });

  it('lists a period of exactly 400 days', async () => {
    expect((await call({ action: 'listAttendance', fromDate: '2025-01-01', toDate: '2026-02-05' })).status).toBe(200);
  });

  it('lists the period with a day of margin each side, open entries included, for the session tenant only', async () => {
    const res = await call({ action: 'listAttendance', fromDate: '2026-11-01', toDate: '2026-11-30', accountId: 'org_other' });
    expect(res.status).toBe(200);
    expect(selects).toEqual([{
      eq: [['account_id', 'user_mgr']],
      or: 'clock_out.is.null,and(clock_in.gte.2026-10-31T00:00:00Z,clock_in.lt.2026-12-02T00:00:00Z)',
    }]);
  });

  it('answers 404 for an entry of another account (P0002) and 400 for the function\'s own input checks', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { code: 'P0002', message: 'attendance: no such entry' } });
    expect((await call({ action: 'clockOut', id: E1 })).status).toBe(404);
    mockRpc.mockResolvedValueOnce({ data: null, error: { code: '22023', message: 'attendance: the shift belongs to another person' } });
    expect(await call({ action: 'clockIn', entry: { id: E1, workerId: W1, rosterId: R1 } })).toEqual({
      status: 400, body: { error: 'the shift belongs to another person' },
    });
  });

  // The SQL's sentences for the manager, read from the migration itself, so a reworded sentence fails here.
  const migration = readFileSync(join(__dirname, '../../supabase/migrations/20261130000117_attendance.sql'), 'utf8');
  const sentences = [...migration.matchAll(/raise exception '([A-Z][^']+)'\s+using errcode = '(\w+)'/g)]
    .map((m) => [m[1], m[2]] as const)
    // Refused before the proxy can reach them: deletes and history edits (no grant), not answered to the app.
    .filter(([, code]) => code !== '42501');

  it('finds the manager sentences in the migration', () => {
    expect(sentences.map(([text]) => text).sort()).toEqual([
      'A corrected time cannot be in the future',
      'The exit time must be after the entry time',
      'This correction overlaps another attendance entry of this person',
      'This person is already clocked in',
      'This person is former staff. Restore them on the team step before clocking them in',
      'This shift has clock-in records. Its date, person and template stay as they were',
    ]);
  });

  it.each(sentences)('turns "%s" (%s) into a coded 409 the app shows in Spanish', async (message, code) => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { code, message } });
    const res = await call({ action: 'clockIn', entry: { id: E1, workerId: W1 } });
    expect(res.status).toBe(409);
    const coded = String(res.body.code);
    expect(coded).not.toBe('CONFLICT');
    expect(Object.keys(en.serverErrors)).toContain(coded);
    expect((es.serverErrors as Record<string, string>)[coded]).toEqual(expect.any(String));
  });

  it('a shift with clock-in records cannot be deleted: 409 IN_USE_SHIFT, not a bare "still referenced"', async () => {
    // attendance.roster_id is ON DELETE RESTRICT: the database answers 23503.
    tableAnswer = { data: null, error: { code: '23503', message: 'update or delete on table "roster" violates foreign key constraint' } };
    const res = await call({ action: 'deleteRosterShift', id: R1 });
    expect(res).toEqual({ status: 409, body: expect.objectContaining({ code: 'IN_USE_SHIFT', error: en.serverErrors.IN_USE_SHIFT }) });
  });
});
