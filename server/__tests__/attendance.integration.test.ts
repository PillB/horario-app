/**
 * @jest-environment node
 *
 * Attendance (CHG-111) against a real local Supabase, through the proxy.
 * Skipped unless SUPABASE_TEST_URL and SUPABASE_TEST_SERVICE_KEY are set (see
 * proxyTenantIsolation.integration.test.ts).
 *   - the time is the database's; a member cannot clock anyone in (403) and reads only
 *     their own linked person's entries (none while they are nobody on the team);
 *   - two clock ins of one person at the same moment: one entry, one 409;
 *   - a correction of a version that changed is 409 and changes nothing; a good one is recorded;
 *   - a shift with entries cannot be deleted (409 IN_USE_SHIFT);
 *   - the service role cannot delete an entry;
 *   - a clock in only against a shift of today or yesterday; a retried id of a closed entry is refused.
 */
import { randomUUID } from 'crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { installJwksFetch, signToken, TEST_JWKS_URL } from '../testUtils/testTokens';

const SUPABASE_URL = process.env.SUPABASE_TEST_URL;
const SERVICE_KEY = process.env.SUPABASE_TEST_SERVICE_KEY;
const describeIfDb = SUPABASE_URL && SERVICE_KEY ? describe : describe.skip;

type Route = { POST: (req: Request) => Promise<Response> };
type Entry = { id: string; workerId: string; rosterId: string | null; clockIn: string; clockOut: string | null; correctedAt: string | null; updatedAt: string };

const run = randomUUID().slice(0, 8);
const ORG = `org_att_${run}`;
const ADMIN = `user_aadmin_${run}`;
const MEMBER = `user_amember_${run}`;

describeIfDb('attendance through the proxy (local Supabase)', () => {
  let route: Route;
  let fetchSpy: jest.SpyInstance;
  let db: SupabaseClient;
  let worker1: string;
  let worker2: string;
  let template: string;

  const call = async (token: string, body: Record<string, unknown>) => {
    const res = await route.POST(
      new Request('http://localhost/api/secure-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const asAdmin = (body: Record<string, unknown>) => call(signToken(ADMIN, { claims: { o: { id: ORG, rol: 'org:admin' } } }), body);
  const asMember = (body: Record<string, unknown>) => call(signToken(MEMBER, { claims: { o: { id: ORG, rol: 'org:member' } } }), body);
  const today = () => new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    process.env.CLERK_JWKS_URL = TEST_JWKS_URL;
    process.env.EXPO_PUBLIC_SUPABASE_URL = SUPABASE_URL;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    fetchSpy = installJwksFetch();
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- load after env is set
    route = require('../../app/api/secure-proxy+api') as Route;
    db = createClient(SUPABASE_URL!, SERVICE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    worker1 = ((await asAdmin({ action: 'upsertWorker', worker: { id: randomUUID(), name: 'Ana', role: 'Cook' } })).body.worker as { id: string }).id;
    worker2 = ((await asAdmin({ action: 'upsertWorker', worker: { id: randomUUID(), name: 'Bea', role: 'Cook' } })).body.worker as { id: string }).id;
    template = ((await asAdmin({ action: 'upsertShiftTemplate', template: { id: randomUUID(), name: 'Early', role: 'Cook', startTime: '06:00', endTime: '14:00', coverage: 1 } })).body.template as { id: string }).id;
  });

  afterAll(() => fetchSpy.mockRestore());

  it('stamps a clock in with the database clock; a member reads only their own entries and cannot clock anyone in', async () => {
    const before = Date.now();
    const shift = await asAdmin({ action: 'upsertRosterShift', shift: { id: randomUUID(), date: today(), workerId: worker1, templateId: template } });
    const shiftId = (shift.body.shift as { id: string }).id;
    expect((await asMember({ action: 'clockIn', entry: { id: randomUUID(), workerId: worker1, rosterId: shiftId } })).status).toBe(403);
    const res = await asAdmin({ action: 'clockIn', entry: { id: randomUUID(), workerId: worker1, rosterId: shiftId } });
    expect(res.status).toBe(200);
    const entry = res.body.entry as Entry;
    // The database's clock, within a minute of this machine's.
    expect(Math.abs(Date.parse(entry.clockIn) - before)).toBeLessThan(60_000);
    const list = { action: 'listAttendance', fromDate: today(), toDate: today() };
    // A member who is nobody on the team reads no one's clock times (coworkers' times and late arrivals are private).
    expect(await asMember(list)).toEqual({ status: 200, body: expect.objectContaining({ entries: [] }) });
    await db.from('workers').update({ user_id: MEMBER }).eq('id', worker1);
    expect(((await asMember(list)).body.entries as Entry[]).map((e) => e.id)).toEqual([entry.id]);

    // The shift is now part of the record.
    const removed = await asAdmin({ action: 'deleteRosterShift', id: shiftId });
    expect(removed).toEqual({ status: 409, body: expect.objectContaining({ code: 'IN_USE_SHIFT' }) });
    // And the service role cannot delete the entry either.
    const { error } = await db.from('attendance').delete().eq('id', entry.id);
    expect(error?.code).toBe('42501');

    const out = await asAdmin({ action: 'clockOut', id: entry.id });
    expect(out.status).toBe(200);
    expect((out.body.entry as Entry).clockOut).not.toBeNull();
  });

  it('two clock ins of one person at the same moment make one entry and one 409', async () => {
    const results = await Promise.all([
      asAdmin({ action: 'clockIn', entry: { id: randomUUID(), workerId: worker2, rosterId: null } }),
      asAdmin({ action: 'clockIn', entry: { id: randomUUID(), workerId: worker2, rosterId: null } }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)?.body.code).toBe('ALREADY_CLOCKED_IN');
    const { data } = await db.from('attendance').select('id').eq('worker_id', worker2).is('clock_out', null);
    expect(data).toHaveLength(1);
    // The member is Ana (worker1): Bea's entry is not theirs to read; the manager reads it.
    const list = { action: 'listAttendance', fromDate: today(), toDate: today() };
    expect(((await asMember(list)).body.entries as Entry[]).filter((e) => e.workerId === worker2)).toEqual([]);
    expect(((await asAdmin(list)).body.entries as Entry[]).filter((e) => e.workerId === worker2)).toHaveLength(1);
  });

  it('clocks in only against a shift of today or yesterday, and refuses the id of a closed entry', async () => {
    const ahead = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    const later = await asAdmin({ action: 'upsertRosterShift', shift: { id: randomUUID(), date: ahead, workerId: worker1, templateId: template } });
    const laterId = (later.body.shift as { id: string }).id;
    const refused = await asAdmin({ action: 'clockIn', entry: { id: randomUUID(), workerId: worker1, rosterId: laterId } });
    expect(refused).toEqual({ status: 409, body: expect.objectContaining({ code: 'ATTENDANCE_SHIFT_NOT_NOW' }) });
    // The shift was not frozen by a refused clock in: it can still be removed.
    expect((await asAdmin({ action: 'deleteRosterShift', id: laterId })).status).toBe(200);

    const id = randomUUID();
    expect((await asAdmin({ action: 'clockIn', entry: { id, workerId: worker1, rosterId: null } })).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await asAdmin({ action: 'clockOut', id })).status).toBe(200);
    const again = await asAdmin({ action: 'clockIn', entry: { id, workerId: worker1, rosterId: null } });
    expect(again).toEqual({ status: 409, body: expect.objectContaining({ code: 'ATTENDANCE_ID_CLOSED' }) });
  });

  it('a correction of a changed version is 409; one of the version read is saved and marked', async () => {
    const open = ((await asAdmin({ action: 'listAttendance', fromDate: today(), toDate: today() })).body.entries as Entry[])
      .find((e) => e.workerId === worker2 && e.clockOut === null)!;
    const out = (await asAdmin({ action: 'clockOut', id: open.id })).body.entry as Entry;
    const clockIn = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const clockOut = new Date(Date.now() - 3_600_000).toISOString();
    const stale = await asAdmin({ action: 'correctAttendance', correction: { id: out.id, clockIn, clockOut, reason: 'forgot' }, ifUpdatedAt: open.updatedAt });
    expect(stale).toEqual({ status: 409, body: expect.objectContaining({ code: 'EDIT_CONFLICT' }) });
    const saved = await asAdmin({ action: 'correctAttendance', correction: { id: out.id, clockIn, clockOut, reason: 'forgot' }, ifUpdatedAt: out.updatedAt });
    expect(saved.status).toBe(200);
    expect(Date.parse((saved.body.entry as Entry).clockIn)).toBe(Date.parse(clockIn));
    expect((saved.body.entry as Entry).correctedAt).not.toBeNull();
    const { data: history } = await db.from('attendance_history').select('action, changed_by, reason').eq('attendance_id', out.id).order('id');
    expect(history).toEqual([
      { action: 'clock_in', changed_by: ADMIN, reason: null },
      { action: 'clock_out', changed_by: ADMIN, reason: null },
      { action: 'correct', changed_by: ADMIN, reason: 'forgot' },
    ]);
  });
});
