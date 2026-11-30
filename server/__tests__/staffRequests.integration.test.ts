/**
 * @jest-environment node
 *
 * Staff requests (CHG-111) through the secure proxy against a real local
 * Supabase. Skipped unless SUPABASE_TEST_URL and SUPABASE_TEST_SERVICE_KEY are
 * set (see proxyTenantIsolation.integration.test.ts).
 *   - members link themselves ("This is me"), the admin confirms;
 *   - a member cannot decide; an admin approves time off over a shift only
 *     after choosing keep or remove;
 *   - two coworkers take an open shift at the same moment: exactly one gets it;
 *   - approval moves the roster row; an approval after the shift changed moves nothing;
 *   - a member's list holds only their own time off; the reason of a day off is a manager's to read;
 *   - two offers of one shift at the same moment: one is saved, the other is SWAP_ACTIVE;
 *   - removing a person who accepted a swap works and reopens the offer (20261130000120).
 */
import { randomUUID } from 'crypto';

import { addDaysToKey, todayKey } from '@/utils/dateKeys';
import { installJwksFetch, signToken, TEST_JWKS_URL } from '../testUtils/testTokens';

const SUPABASE_URL = process.env.SUPABASE_TEST_URL;
const SERVICE_KEY = process.env.SUPABASE_TEST_SERVICE_KEY;
const describeIfDb = SUPABASE_URL && SERVICE_KEY ? describe : describe.skip;

type Route = { POST: (req: Request) => Promise<Response> };
type Body = Record<string, unknown>;

const run = randomUUID().slice(0, 8);
const ORG = `org_staff_${run}`;
const ADMIN = `user_sadmin_${run}`;
const ANA = `user_sana_${run}`;
const BEN = `user_sben_${run}`;
const EVE = `user_seve_${run}`;

describeIfDb('staff requests (local Supabase)', () => {
  let route: Route;
  let fetchSpy: jest.SpyInstance;

  const call = async (token: string, body: Body) => {
    const res = await route.POST(
      new Request('http://localhost/api/secure-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: (await res.json()) as Body };
  };
  const as = (user: string, role: 'org:admin' | 'org:member') => (body: Body) => call(signToken(user, { claims: { o: { id: ORG, rol: role } } }), body);
  const admin = as(ADMIN, 'org:admin');
  const ana = as(ANA, 'org:member');
  const ben = as(BEN, 'org:member');
  const eve = as(EVE, 'org:member');

  const ids = { ana: '', ben: '', eve: '', am: '', late: '' };
  // Far enough ahead that no shift has started, built from today (drift-safe).
  const day = (n: number) => addDaysToKey(todayKey(), 30 + n);

  const addShift = async (date: string, workerId: string, templateId: string) => {
    const res = await admin({ action: 'upsertRosterShift', shift: { id: randomUUID(), date, workerId, templateId, location: '' } });
    expect(res.status).toBe(200);
    return (res.body.shift as { id: string }).id;
  };
  const rosterRow = async (id: string) => {
    const res = await admin({ action: 'listRoster', fromDate: day(-1), toDate: day(30) });
    return (res.body.shifts as { id: string; workerId: string; templateId: string; notified: boolean }[]).find((s) => s.id === id);
  };

  beforeAll(async () => {
    process.env.CLERK_JWKS_URL = TEST_JWKS_URL;
    process.env.EXPO_PUBLIC_SUPABASE_URL = SUPABASE_URL;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    delete process.env.CLERK_AUTHORIZED_PARTIES;
    fetchSpy = installJwksFetch();
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- load after env is set
    route = require('../../app/api/secure-proxy+api') as Route;

    for (const [key, name] of [['ana', 'Ana'], ['ben', 'Ben'], ['eve', 'Eve']] as const) {
      const res = await admin({ action: 'upsertWorker', worker: { id: randomUUID(), name, role: 'Cook' } });
      expect(res.status).toBe(200);
      ids[key] = (res.body.worker as { id: string }).id;
    }
    for (const [key, name, start, end] of [['am', 'AM', '08:00', '16:00'], ['late', 'Late', '16:00', '23:00']] as const) {
      const res = await admin({ action: 'upsertShiftTemplate', template: { id: randomUUID(), name, role: 'Cook', startTime: start, endTime: end, coverage: 1 } });
      expect(res.status).toBe(200);
      ids[key] = (res.body.template as { id: string }).id;
    }
  });

  afterAll(() => fetchSpy.mockRestore());

  it('links each member after the admin confirms, and only then lets them ask', async () => {
    expect((await ana({ action: 'requestTimeOff', request: { id: randomUUID(), startDate: day(0), endDate: day(0) } })).body.code).toBe('REQUEST_NOT_LINKED');
    for (const [who, workerId] of [[ana, ids.ana], [ben, ids.ben], [eve, ids.eve]] as const) {
      const claim = await who({ action: 'claimWorker', id: randomUUID(), workerId });
      expect(claim.status).toBe(200);
      const claimId = (claim.body.claim as { id: string }).id;
      expect((await who({ action: 'decideWorkerClaim', id: claimId, confirm: true })).status).toBe(403);
      expect((await admin({ action: 'decideWorkerClaim', id: claimId, confirm: true })).status).toBe(200);
    }
    const me = await ana({ action: 'whoAmI' });
    expect(me.body).toMatchObject({ canManage: false, worker: { id: ids.ana, name: 'Ana', role: 'Cook', archived: false }, claim: null });
  });

  it('approves time off over a shift only after the admin chose, then removes it', async () => {
    const shift = await addShift(day(1), ids.ana, ids.am);
    const sent = await ana({ action: 'requestTimeOff', request: { id: randomUUID(), startDate: day(1), endDate: day(2), reason: 'Family' } });
    expect(sent.status).toBe(200);
    const requestId = (sent.body.request as { id: string }).id;

    expect((await ana({ action: 'decideTimeOffRequest', id: requestId, approve: true })).status).toBe(403);
    const ask = await admin({ action: 'decideTimeOffRequest', id: requestId, approve: true });
    expect(ask.body).toMatchObject({ outcome: 'needs_choice', shifts: [expect.objectContaining({ id: shift })] });
    const done = await admin({ action: 'decideTimeOffRequest', id: requestId, approve: true, shiftAction: 'remove', shiftIds: [shift] });
    expect(done.body).toMatchObject({ outcome: 'approved', daysOff: 2, removedShifts: 1 });
    expect(await rosterRow(shift)).toBeUndefined();
    const off = await admin({ action: 'listTimeOff', date: day(2) });
    expect((off.body.timeOff as { workerId: string; reason: string }[]).map((d) => [d.workerId, d.reason])).toEqual([[ids.ana, 'Family']]);
    // A coworker sees that Ana is off, not why.
    const seen = await eve({ action: 'listTimeOff', date: day(2) });
    expect((seen.body.timeOff as { workerId: string; reason: string }[]).map((d) => [d.workerId, d.reason])).toEqual([[ids.ana, '']]);

    // Eve sees none of Ana's time off.
    expect(((await eve({ action: 'listStaffRequests' })).body.timeOff as unknown[])).toEqual([]);
  });

  it('gives an open shift to exactly one of two coworkers who take it at the same moment', async () => {
    const shift = await addShift(day(5), ids.ana, ids.am);
    expect((await admin({ action: 'updateShiftStatus', id: shift, status: 'Published' })).status).toBe(200);
    expect((await admin({ action: 'markShiftNotified', id: shift })).status).toBe(200);
    const offer = await ana({ action: 'offerShift', offer: { id: randomUUID(), rosterId: shift, targetWorkerId: null, note: 'Exam' } });
    expect(offer.status).toBe(200);
    const swapId = (offer.body.swap as { id: string }).id;

    const [b, e] = await Promise.all([ben({ action: 'respondToSwap', id: swapId, accept: true }), eve({ action: 'respondToSwap', id: swapId, accept: true })]);
    expect([b.status, e.status].sort()).toEqual([200, 409]);
    expect([b.body.code, e.body.code]).toContain('SWAP_TAKEN');
    const taker = b.status === 200 ? ids.ben : ids.eve;
    expect((await rosterRow(shift))?.workerId).toBe(ids.ana);

    const approved = await admin({ action: 'decideSwap', id: swapId, approve: true, note: '' });
    expect(approved.status).toBe(200);
    expect(await rosterRow(shift)).toMatchObject({ workerId: taker, notified: false });
  });

  it('moves nothing when the shift changed after it was offered', async () => {
    const shift = await addShift(day(8), ids.ana, ids.am);
    const offer = await ana({ action: 'offerShift', offer: { id: randomUUID(), rosterId: shift, targetWorkerId: ids.ben, note: '' } });
    const swapId = (offer.body.swap as { id: string }).id;
    expect((await ben({ action: 'respondToSwap', id: swapId, accept: true })).status).toBe(200);
    expect((await admin({ action: 'upsertRosterShift', shift: { id: shift, date: day(8), workerId: ids.ana, templateId: ids.late, location: '' } })).status).toBe(200);
    const res = await admin({ action: 'decideSwap', id: swapId, approve: true, note: '' });
    expect(res).toMatchObject({ status: 409, body: { code: 'SWAP_SHIFT_CHANGED' } });
    expect(await rosterRow(shift)).toMatchObject({ workerId: ids.ana, templateId: ids.late });
  });

  it('answers SWAP_ACTIVE to the second of two offers of one shift sent at the same moment', async () => {
    const shift = await addShift(day(11), ids.ana, ids.am);
    const offer = () => ana({ action: 'offerShift', offer: { id: randomUUID(), rosterId: shift, targetWorkerId: null, note: '' } });
    const results = await Promise.all([offer(), offer()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)?.body.code).toBe('SWAP_ACTIVE');
  });

  it('removes a person who accepted a swap, and the offer is open again', async () => {
    const extra = await admin({ action: 'upsertWorker', worker: { id: randomUUID(), name: 'Zoe', role: 'Cook' } });
    const zoe = (extra.body.worker as { id: string }).id;
    const ZOE = `user_szoe_${run}`;
    const asZoe = as(ZOE, 'org:member');
    const claim = await asZoe({ action: 'claimWorker', id: randomUUID(), workerId: zoe });
    expect((await admin({ action: 'decideWorkerClaim', id: (claim.body.claim as { id: string }).id, confirm: true })).status).toBe(200);
    const shift = await addShift(day(14), ids.ana, ids.am);
    const offer = await ana({ action: 'offerShift', offer: { id: randomUUID(), rosterId: shift, targetWorkerId: null, note: '' } });
    const swapId = (offer.body.swap as { id: string }).id;
    expect((await asZoe({ action: 'respondToSwap', id: swapId, accept: true })).status).toBe(200);

    // Before: the taker's foreign key set to null broke the CHECK on an accepted swap (500).
    expect((await admin({ action: 'deleteWorker', id: zoe, withShifts: true })).status).toBe(200);
    const swaps = (await admin({ action: 'listStaffRequests' })).body.swaps as { id: string; status: string; takerWorkerId: string | null }[];
    expect(swaps.find((x) => x.id === swapId)).toMatchObject({ status: 'offered', takerWorkerId: null });
  });
});
