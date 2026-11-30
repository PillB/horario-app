/**
 * @jest-environment node
 *
 * Tenant-isolation integration tests for the secure proxy against a real
 * local Supabase (PostgREST + Postgres with all migrations applied).
 *
 * Skipped unless SUPABASE_TEST_URL and SUPABASE_TEST_SERVICE_KEY are set:
 *   supabase start
 *   SUPABASE_TEST_URL=http://127.0.0.1:54321 \
 *   SUPABASE_TEST_SERVICE_KEY=<SECRET_KEY from `supabase status`> \
 *   npm run test:integration
 *
 * Tenant A is a personal account (user id); tenant B is a Clerk organization
 * whose member is user_b. For every action, B must not be able to read,
 * change or delete A's rows by id.
 */
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';

import { installJwksFetch, signToken, TEST_JWKS_URL } from '../testUtils/testTokens';

const SUPABASE_URL = process.env.SUPABASE_TEST_URL;
const SERVICE_KEY = process.env.SUPABASE_TEST_SERVICE_KEY;
const describeIfDb = SUPABASE_URL && SERVICE_KEY ? describe : describe.skip;

type Route = { POST: (req: Request) => Promise<Response> };

const run = randomUUID().slice(0, 8);
const USER_A = `user_a_${run}`;
const USER_B = `user_b_${run}`;
const ORG_B = `org_b_${run}`;
const tokenA = () => signToken(USER_A);
const tokenB = () => signToken(USER_B, { claims: { o: { id: ORG_B, rol: 'org:admin' } } });

describeIfDb('secure proxy tenant isolation (local Supabase)', () => {
  let route: Route;
  let fetchSpy: jest.SpyInstance;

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
  const asA = (body: Record<string, unknown>) => call(tokenA(), body);
  const asB = (body: Record<string, unknown>) => call(tokenB(), body);

  // Tenant A's fixtures, created through the proxy.
  let workerA: string;
  let templateA: string;
  let availabilityA: string;
  let rosterA: string;

  beforeAll(async () => {
    process.env.CLERK_JWKS_URL = TEST_JWKS_URL;
    process.env.EXPO_PUBLIC_SUPABASE_URL = SUPABASE_URL;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    delete process.env.EXPO_PUBLIC_FORECAST_API_URL;
    fetchSpy = installJwksFetch();
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- load after env is set
    route = require('../../app/api/secure-proxy+api') as Route;

    const w = await asA({ action: 'upsertWorker', worker: { id: randomUUID(), name: 'Ana', role: 'Barista' } });
    expect(w.status).toBe(200);
    workerA = (w.body.worker as { id: string }).id;

    const t = await asA({ action: 'upsertShiftTemplate', template: { name: 'Night', role: 'Barista', startTime: '22:00', endTime: '06:00', coverage: 1 } });
    expect(t.status).toBe(200);
    templateA = (t.body.template as { id: string }).id;

    const av = await asA({ action: 'upsertAvailability', availability: { workerId: workerA, dayOfWeek: 'Mon', fromTime: '21:00', toTime: '07:00' } });
    expect(av.status).toBe(200);
    availabilityA = (av.body.availability as { id: string }).id;

    const r = await asA({ action: 'upsertRosterShift', shift: { date: '2026-10-19', workerId: workerA, templateId: templateA } });
    expect(r.status).toBe(200);
    rosterA = (r.body.shift as { id: string }).id;
  });

  afterAll(() => fetchSpy.mockRestore());

  it('lists only the caller tenant rows', async () => {
    const lists = { listWorkers: 'workers', listWorkerAvailability: 'availabilities', listShiftTemplates: 'templates', listRoster: 'shifts' };
    for (const [action, key] of Object.entries(lists)) {
      const a = await asA({ action });
      const b = await asB({ action });
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      const aRows = a.body[key] as unknown[];
      const bRows = b.body[key] as unknown[];
      expect(aRows.length).toBeGreaterThan(0);
      expect(bRows).toEqual([]);
    }
  });

  it('ignores an accountId sent in the body', async () => {
    const res = await asB({ action: 'listWorkers', accountId: USER_A });
    expect(res.body.workers).toEqual([]);
  });

  it('stores worker labor attributes and keeps them when an update leaves them out', async () => {
    const id = randomUUID();
    const created = await asA({
      action: 'upsertWorker',
      worker: { id, name: 'Lia', role: 'Barista', birthDate: '2001-04-17', nightWorker: true, weeklyLimitOptOut: true, noFixedHours: true },
    });
    expect(created.status).toBe(200);
    expect(created.body.worker).toMatchObject({ birthDate: '2001-04-17', nightWorker: true, weeklyLimitOptOut: true, noFixedHours: true });

    const renamed = await asA({ action: 'upsertWorker', worker: { id, name: 'Lia M.', role: 'Barista' } });
    expect(renamed.body.worker).toMatchObject({ name: 'Lia M.', birthDate: '2001-04-17', nightWorker: true });

    const cleared = await asA({ action: 'upsertWorker', worker: { id, name: 'Lia M.', role: 'Barista', birthDate: null, nightWorker: false } });
    expect(cleared.body.worker).toMatchObject({ birthDate: null, nightWorker: false, weeklyLimitOptOut: true });

    const plain = (await asA({ action: 'listWorkers' })).body.workers as { id: string; nightWorker: boolean; birthDate: string | null }[];
    expect(plain.find((w) => w.id === workerA)).toMatchObject({ birthDate: null, nightWorker: false });
  });

  it("cannot overwrite A's worker by reusing its id", async () => {
    const res = await asB({ action: 'upsertWorker', worker: { id: workerA, name: 'Hijacked', role: 'Cook' } });
    expect(res.status).toBe(409);
    const a = await asA({ action: 'listWorkers' });
    expect((a.body.workers as { id: string; name: string }[]).find((w) => w.id === workerA)?.name).toBe('Ana');
  });

  it("cannot overwrite A's template or roster shift by id", async () => {
    const t = await asB({ action: 'upsertShiftTemplate', template: { id: templateA, name: 'X', role: 'Cook', startTime: '08:00', endTime: '09:00', coverage: 1 } });
    expect(t.status).toBe(409);
    const workerB = (await asB({ action: 'upsertWorker', worker: { name: 'Bruno', role: 'Cook' } })).body.worker as { id: string };
    const templateB = (await asB({ action: 'upsertShiftTemplate', template: { name: 'Day', role: 'Cook', startTime: '08:00', endTime: '16:00', coverage: 1 } })).body.template as { id: string };
    const r = await asB({ action: 'upsertRosterShift', shift: { id: rosterA, date: '2026-10-20', workerId: workerB.id, templateId: templateB.id } });
    expect(r.status).toBe(409);
  });

  it("cannot reference A's worker or template from B's writes", async () => {
    const templateB = (await asB({ action: 'listShiftTemplates' })).body.templates as { id: string }[];
    const workerB = (await asB({ action: 'listWorkers' })).body.workers as { id: string }[];
    expect((await asB({ action: 'upsertRosterShift', shift: { date: '2026-10-21', workerId: workerA, templateId: templateB[0].id } })).status).toBe(404);
    expect((await asB({ action: 'upsertRosterShift', shift: { date: '2026-10-21', workerId: workerB[0].id, templateId: templateA } })).status).toBe(404);
    expect((await asB({ action: 'upsertAvailability', availability: { workerId: workerA, dayOfWeek: 'Mon', fromTime: '21:00', toTime: '07:00' } })).status).toBe(404);
  });

  it("cannot delete or update A's rows by id", async () => {
    expect((await asB({ action: 'deleteWorker', id: workerA })).status).toBe(404);
    expect((await asB({ action: 'deleteAvailability', id: availabilityA })).status).toBe(404);
    expect((await asB({ action: 'deleteShiftTemplate', id: templateA })).status).toBe(404);
    expect((await asB({ action: 'deleteRosterShift', id: rosterA })).status).toBe(404);
    expect((await asB({ action: 'updateShiftStatus', id: rosterA, status: 'Published' })).status).toBe(404);
    expect((await asB({ action: 'markShiftNotified', id: rosterA })).status).toBe(404);

    const shifts = (await asA({ action: 'listRoster' })).body.shifts as { id: string; status: string; notified: boolean }[];
    expect(shifts.find((s) => s.id === rosterA)).toMatchObject({ status: 'Draft', notified: false });
  });

  it('owner can update and delete its own rows', async () => {
    expect((await asA({ action: 'updateShiftStatus', id: rosterA, status: 'Published' })).status).toBe(200);
    expect((await asA({ action: 'markShiftNotified', id: rosterA })).status).toBe(200);
    const extra = (await asA({ action: 'upsertWorker', worker: { name: 'Temp', role: 'Barista' } })).body.worker as { id: string };
    expect((await asA({ action: 'deleteWorker', id: extra.id })).status).toBe(200);
    expect((await asA({ action: 'deleteWorker', id: extra.id })).status).toBe(404);
  });

  it('keeps demand targets per tenant for the same date and role', async () => {
    const target = { date: '2026-10-19', role: 'Barista' };
    expect((await asA({ action: 'upsertTargets', targets: [{ ...target, required: 2 }] })).status).toBe(200);
    expect((await asB({ action: 'upsertTargets', targets: [{ ...target, required: 9 }] })).status).toBe(200);
    const a = (await asA({ action: 'loadTargets', filters: target })).body.targets as { required: number }[];
    const b = (await asB({ action: 'loadTargets', filters: target })).body.targets as { required: number }[];
    expect(a.map((t) => t.required)).toEqual([2]);
    expect(b.map((t) => t.required)).toEqual([9]);
    const forecast = (await asB({ action: 'forecast', filters: target })).body.forecasts as { required: number; source: string }[];
    expect(forecast).toEqual([expect.objectContaining({ required: 9, source: 'override' })]);
  });

  it('keeps onboarding, usage, POS sales and subscriptions per tenant', async () => {
    await asA({ action: 'upsertOnboarding', flags: { workers: true, templates: false, forecast: false } });
    expect((await asA({ action: 'getOnboarding' })).body.progress).toEqual({ workers: true, templates: false, forecast: false });
    expect((await asB({ action: 'getOnboarding' })).body.progress).toBeNull();

    // Counted for A only (the count-only action was removed in CHG-110; the counter is the RPC).
    const service = createClient(SUPABASE_URL as string, SERVICE_KEY as string, { auth: { persistSession: false } });
    expect((await service.rpc('consume_auto_assign', { p_user_id: USER_A, p_account_id: USER_A, p_limit: null })).data).toBe(1);
    expect((await asA({ action: 'getUsageLimit' })).body).toMatchObject({ count: 1 });
    // A new account is on its Pro trial: no monthly limit.
    expect((await asB({ action: 'getUsageLimit' })).body).toEqual({ count: 0, limit: null, canAutoAssign: true });

    expect((await asA({ action: 'uploadPosSales', rows: [{ date: '2026-10-01', revenue: 1200 }] })).status).toBe(200);
    expect((await asB({ action: 'listPosSales' })).body.total).toBe(0);

    const subA = (await asA({ action: 'getSubscription' })).body.subscription as { accountId: string; tier: string };
    const subB = (await asB({ action: 'getSubscription' })).body.subscription as { accountId: string; tier: string };
    expect(subA).toMatchObject({ accountId: USER_A, tier: 'gratis' });
    expect(subB).toMatchObject({ accountId: ORG_B, tier: 'gratis' });
  });

  it('offers no client action that changes a plan', async () => {
    for (const action of ['upsertSubscription', 'stripeWebhook', 'culqiWebhook', 'paddleWebhook', 'grantEntitlement', 'upsertEntitlement']) {
      const res = await asA({ action, subscription: { tier: 'pro' }, accountId: USER_A });
      expect(res.status).toBe(400);
    }
    const sub = (await asA({ action: 'getSubscription' })).body.subscription as { tier: string };
    expect(sub.tier).toBe('gratis');
  });

  it('keeps business locations per tenant and records who confirmed them', async () => {
    const berkeley = { name: 'Berkeley store', countryCode: 'US', regionCode: 'CA', cityCode: 'BERKELEY', jurisdictionCode: 'US-CA-BERKELEY', timeZone: 'America/Los_Angeles', industry: 'retail', employerHeadcount: 120 };
    const created = await asA({ action: 'upsertLocation', location: { ...berkeley, accountId: ORG_B, confirmedBy: 'someone-else' } });
    expect(created.status).toBe(200);
    const locA = created.body.location as { id: string; confirmedBy: string; jurisdictionCode: string; overrides: unknown[] };
    expect(locA).toMatchObject({ confirmedBy: USER_A, jurisdictionCode: 'US-CA-BERKELEY', overrides: [] });

    expect(((await asA({ action: 'listLocations' })).body.locations as { id: string }[]).map((l) => l.id)).toEqual([locA.id]);
    expect((await asB({ action: 'listLocations' })).body.locations).toEqual([]);

    // B cannot overwrite or delete A's location by id.
    expect((await asB({ action: 'upsertLocation', location: { ...berkeley, id: locA.id, name: 'Hijacked' } })).status).toBe(409);
    expect((await asB({ action: 'deleteLocation', id: locA.id })).status).toBe(404);
    const still = (await asA({ action: 'listLocations' })).body.locations as { name: string }[];
    expect(still.map((l) => l.name)).toEqual(['Berkeley store']);

    // A can switch the place; the pack must follow.
    expect((await asA({ action: 'upsertLocation', location: { ...berkeley, id: locA.id, cityCode: null } })).status).toBe(400);
    const moved = await asA({ action: 'upsertLocation', location: { ...berkeley, id: locA.id, cityCode: null, jurisdictionCode: 'US-CA' } });
    expect(moved.body.location).toMatchObject({ id: locA.id, cityCode: null, jurisdictionCode: 'US-CA' });

    const member = signToken(`user_m_${run}`, { claims: { o: { id: ORG_B, rol: 'org:member' } } });
    const locB = (await asB({ action: 'upsertLocation', location: { name: 'Lima', countryCode: 'PE', jurisdictionCode: 'PE', timeZone: 'America/Lima', industry: 'food_service' } })).body.location as { id: string };
    expect((await call(member, { action: 'deleteLocation', id: locB.id })).status).toBe(403);
    expect((await call(member, { action: 'upsertLocation', location: { id: locB.id, name: 'Lima', countryCode: 'PE', jurisdictionCode: 'PE', timeZone: 'America/Lima', industry: 'food_service', employerHeadcount: 1 } })).status).toBe(403);
    expect((await asB({ action: 'deleteLocation', id: locB.id })).status).toBe(200);
    expect((await asA({ action: 'deleteLocation', id: locA.id })).status).toBe(200);
  });

  // ── CHG-088: every scheduling record survives a reload and stays per tenant ──

  // ── CHG-109 F-5: several days of availability are one request, all or none ──

  it('saves several days of availability in one request, all or none, per tenant', async () => {
    const worker = (await asA({ action: 'upsertWorker', worker: { id: randomUUID(), name: 'Dora', role: 'Barista' } })).body.worker as { id: string };
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const slots = days.map((day) => ({ id: randomUUID(), workerId: worker.id, dayOfWeek: day, fromTime: '00:00', toTime: '23:59' }));
    const mine = async () =>
      ((await asA({ action: 'listWorkerAvailability' })).body.availabilities as { workerId: string; dayOfWeek: string }[])
        .filter((s) => s.workerId === worker.id)
        .map((s) => s.dayOfWeek)
        .sort();

    const saved = await asA({ action: 'addAvailabilitySlots', availability: slots });
    expect(saved.status).toBe(200);
    expect((saved.body.availability as unknown[]).length).toBe(7);
    expect(await mine()).toEqual([...days].sort());

    // A retry after a lost answer (same ids) is the same rows: 200, nothing doubled.
    expect((await asA({ action: 'addAvailabilitySlots', availability: slots })).status).toBe(200);
    expect(await mine()).toEqual([...days].sort());

    // A retry that made new ids, for days already stored with these hours: the same rows, 200, nothing doubled.
    const retried = await asA({ action: 'addAvailabilitySlots', availability: slots.slice(0, 2).map((s) => ({ ...s, id: randomUUID() })) });
    expect(retried.status).toBe(200);
    expect((retried.body.availability as { id: string }[]).map((a) => a.id).sort()).toEqual([slots[0].id, slots[1].id].sort());
    expect(await mine()).toEqual([...days].sort());

    // New ids for days that already start at 00:00 with other hours: refused whole, nothing added.
    const again = await asA({ action: 'addAvailabilitySlots', availability: slots.slice(0, 2).map((s) => ({ ...s, id: randomUUID(), toTime: '12:00' })) });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/Nothing was saved/);
    expect(await mine()).toEqual([...days].sort());

    // A batch with one stored id (other values) and one new slot: refused before writing, the new slot is not stored (red team).
    const other = (await asA({ action: 'upsertWorker', worker: { id: randomUUID(), name: 'Gus', role: 'Barista' } })).body.worker as { id: string };
    const first = { id: randomUUID(), workerId: other.id, dayOfWeek: 'Mon', fromTime: '09:00', toTime: '17:00' };
    expect((await asA({ action: 'addAvailabilitySlots', availability: [first] })).status).toBe(200);
    const mixed = await asA({
      action: 'addAvailabilitySlots',
      availability: [{ ...first, dayOfWeek: 'Tue', fromTime: '10:00' }, { id: randomUUID(), workerId: other.id, dayOfWeek: 'Wed', fromTime: '10:00', toTime: '18:00' }],
    });
    expect(mixed.status).toBe(409);
    const otherDays = ((await asA({ action: 'listWorkerAvailability' })).body.availabilities as { workerId: string; dayOfWeek: string }[])
      .filter((a) => a.workerId === other.id)
      .map((a) => a.dayOfWeek);
    expect(otherDays).toEqual(['Mon']);
    expect((await asA({ action: 'deleteWorker', id: other.id })).status).toBe(200);

    // Another tenant: not for A's worker, and A's slot ids are never taken over.
    expect((await asB({ action: 'addAvailabilitySlots', availability: [{ ...slots[0], id: randomUUID() }] })).status).toBe(404);
    const workerB = (await asB({ action: 'upsertWorker', worker: { id: randomUUID(), name: 'Eli', role: 'Barista' } })).body.worker as { id: string };
    const stolen = await asB({ action: 'addAvailabilitySlots', availability: [{ id: slots[0].id, workerId: workerB.id, dayOfWeek: 'Mon', fromTime: '09:00', toTime: '10:00' }] });
    expect(stolen.status).toBe(409);
    expect(await mine()).toEqual([...days].sort());

    // Malformed batches never reach the database.
    expect((await asA({ action: 'addAvailabilitySlots', availability: [slots[0], { ...slots[1], dayOfWeek: 'Mon' }] })).status).toBe(400);
    expect((await asA({ action: 'addAvailabilitySlots', availability: [] })).status).toBe(400);

    expect((await asB({ action: 'deleteWorker', id: workerB.id })).status).toBe(200);
    expect((await asA({ action: 'deleteWorker', id: worker.id })).status).toBe(200);
  });

  // ── CHG-110: red-team review of the batch writes and availability ──

  it("looks up a batch's slot ids in the caller's account only, and refuses overlapping slots in the database", async () => {
    const worker = (await asA({ action: 'upsertWorker', worker: { id: randomUUID(), name: 'Iris', role: 'Barista' } })).body.worker as { id: string };
    const workerB = (await asB({ action: 'upsertWorker', worker: { id: randomUUID(), name: 'Jon', role: 'Barista' } })).body.worker as { id: string };
    const slotsOf = async () =>
      ((await asA({ action: 'listWorkerAvailability' })).body.availabilities as { workerId: string; dayOfWeek: string; fromTime: string; toTime: string }[])
        .filter((s) => s.workerId === worker.id)
        .map((s) => `${s.dayOfWeek} ${s.fromTime}-${s.toTime}`)
        .sort();

    // B stores a slot; A sends a batch that reuses its id. A's pre-read does not see B's row,
    // so the insert fails on the primary key: 409, nothing of A's batch is stored.
    const bSlot = { id: randomUUID(), workerId: workerB.id, dayOfWeek: 'Fri', fromTime: '09:00', toTime: '17:00' };
    expect((await asB({ action: 'addAvailabilitySlots', availability: [bSlot] })).status).toBe(200);
    const reused = await asA({
      action: 'addAvailabilitySlots',
      availability: [{ ...bSlot, workerId: worker.id }, { id: randomUUID(), workerId: worker.id, dayOfWeek: 'Sat', fromTime: '09:00', toTime: '17:00' }],
    });
    expect(reused.status).toBe(409);
    expect(reused.body.error).not.toBe('Conflicting record');
    expect(await slotsOf()).toEqual([]);

    // Overlap on one weekday is refused by the database, for the single and the batch write.
    expect((await asA({ action: 'upsertAvailability', availability: { workerId: worker.id, dayOfWeek: 'Mon', fromTime: '08:00', toTime: '16:00' } })).status).toBe(200);
    const single = await asA({ action: 'upsertAvailability', availability: { workerId: worker.id, dayOfWeek: 'Mon', fromTime: '12:00', toTime: '20:00' } });
    // The trigger's own sentence, read back into params the app words in Spanish (CHG-110).
    expect(single).toEqual({
      status: 409,
      body: {
        error: 'This person is already available on Mon from 08:00 to 16:00. Nothing was saved. Change the hours, or remove that slot first',
        code: 'AVAILABILITY_OVERLAP',
        params: { day: 'Mon', from: '08:00', to: '16:00' },
      },
    });
    const batch = await asA({
      action: 'addAvailabilitySlots',
      availability: [
        { id: randomUUID(), workerId: worker.id, dayOfWeek: 'Tue', fromTime: '09:00', toTime: '17:00' },
        { id: randomUUID(), workerId: worker.id, dayOfWeek: 'Mon', fromTime: '15:00', toTime: '18:00' },
      ],
    });
    expect(batch.status).toBe(409);
    expect(batch.body.error).toMatch(/already available on Mon from 08:00 to 16:00\. Nothing was saved/);
    // A night slot on Monday runs into Tuesday, not Monday morning (the form's rule): saved.
    expect((await asA({ action: 'upsertAvailability', availability: { workerId: worker.id, dayOfWeek: 'Mon', fromTime: '21:00', toTime: '07:00' } })).status).toBe(200);
    expect(await slotsOf()).toEqual(['Mon 08:00-16:00', 'Mon 21:00-07:00']);

    expect((await asB({ action: 'deleteWorker', id: workerB.id })).status).toBe(200);
    expect((await asA({ action: 'deleteWorker', id: worker.id })).status).toBe(200);
  });

  it('saves days off under the client id, so a retry is the same row, and several in one request, all or none', async () => {
    const worker = (await asA({ action: 'upsertWorker', worker: { id: randomUUID(), name: 'Kai', role: 'Barista' } })).body.worker as { id: string };
    const id = randomUUID();
    const first = await asA({ action: 'upsertTimeOff', timeOff: { id, workerId: worker.id, date: '2027-01-04', reason: 'Exam' } });
    expect(first.status).toBe(200);
    expect((first.body.timeOff as { id: string }).id).toBe(id);
    // The retry after a lost answer: same id, same row.
    expect(((await asA({ action: 'upsertTimeOff', timeOff: { id, workerId: worker.id, date: '2027-01-04', reason: 'Exam' } })).body.timeOff as { id: string }).id).toBe(id);
    // A second device with its own id for the same day: the stored row, reason replaced.
    const other = await asA({ action: 'upsertTimeOff', timeOff: { id: randomUUID(), workerId: worker.id, date: '2027-01-04', reason: 'Exam day' } });
    expect(other.body.timeOff).toMatchObject({ id, reason: 'Exam day' });

    const batch = [
      { id: randomUUID(), workerId: worker.id, date: '2027-01-05', reason: '' },
      { id: randomUUID(), workerId: worker.id, date: '2027-01-06', reason: 'Trip' },
    ];
    expect((await asA({ action: 'importTimeOff', timeOff: batch })).status).toBe(200);
    expect((await asA({ action: 'importTimeOff', timeOff: batch })).status).toBe(200);
    const dates = async () =>
      ((await asA({ action: 'listTimeOff' })).body.timeOff as { workerId: string; date: string }[])
        .filter((t) => t.workerId === worker.id)
        .map((t) => t.date)
        .sort();
    expect(await dates()).toEqual(['2027-01-04', '2027-01-05', '2027-01-06']);

    // A batch that reuses another tenant's id saves nothing; one with another tenant's worker is 404.
    const workerB = (await asB({ action: 'upsertWorker', worker: { id: randomUUID(), name: 'Lu', role: 'Barista' } })).body.worker as { id: string };
    const bId = randomUUID();
    expect((await asB({ action: 'upsertTimeOff', timeOff: { id: bId, workerId: workerB.id, date: '2027-01-07' } })).status).toBe(200);
    const clash = await asA({
      action: 'importTimeOff',
      timeOff: [{ id: randomUUID(), workerId: worker.id, date: '2027-01-08' }, { id: bId, workerId: worker.id, date: '2027-01-09' }],
    });
    expect(clash.status).toBe(409);
    expect((await asA({ action: 'importTimeOff', timeOff: [{ id: randomUUID(), workerId: workerB.id, date: '2027-01-08' }] })).status).toBe(404);
    expect(await dates()).toEqual(['2027-01-04', '2027-01-05', '2027-01-06']);

    expect((await asB({ action: 'deleteWorker', id: workerB.id })).status).toBe(200);
    expect((await asA({ action: 'deleteWorker', id: worker.id })).status).toBe(200);
  });

  it('adds a playbook in one request: a double tap stores each template once, a retry is the same rows', async () => {
    const tag = randomUUID().slice(0, 6);
    const playbook = () => [
      { id: randomUUID(), name: `Prep ${tag}`, role: 'Kitchen', startTime: '06:00', endTime: '09:00', coverage: 2 },
      { id: randomUUID(), name: `Open ${tag}`, role: 'Server', startTime: '09:00', endTime: '14:00', coverage: 3 },
    ];
    const mine = async () =>
      ((await asA({ action: 'listShiftTemplates' })).body.templates as { name: string }[]).filter((t) => t.name.endsWith(tag)).map((t) => t.name).sort();

    // Two taps at once, each with its own ids: the server's lock makes the second see the first.
    const [a, b] = await Promise.all([asA({ action: 'addShiftTemplates', templates: playbook() }), asA({ action: 'addShiftTemplates', templates: playbook() })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const outcomes = [a, b].flatMap((r) => (r.body.results as { outcome: string }[]).map((x) => x.outcome)).sort();
    expect(outcomes).toEqual(['added', 'added', 'duplicate', 'duplicate']);
    expect(await mine()).toEqual([`Open ${tag}`, `Prep ${tag}`]);

    // The retry of a lost answer (same ids) is answered as already saved.
    const sent = (a.body.results as { outcome: string }[])[0].outcome === 'added' ? a : b;
    const sentIds = (sent.body.results as { id: string }[]).map((r) => r.id);
    const retry = await asA({ action: 'addShiftTemplates', templates: playbook().map((t, i) => ({ ...t, id: sentIds[i] })) });
    expect((retry.body.results as { outcome: string }[]).map((r) => r.outcome)).toEqual(['already_saved', 'already_saved']);

    // An id another tenant stored fails the whole batch: nothing of it is saved.
    const bTemplate = (await asB({ action: 'upsertShiftTemplate', template: { name: `B ${tag}`, role: 'Bar', startTime: '18:00', endTime: '23:00', coverage: 1 } })).body.template as { id: string };
    const refused = await asA({
      action: 'addShiftTemplates',
      templates: [
        { id: randomUUID(), name: `Close ${tag}`, role: 'Bar', startTime: '18:00', endTime: '23:00', coverage: 1 },
        { id: bTemplate.id, name: `Late ${tag}`, role: 'Bar', startTime: '20:00', endTime: '23:00', coverage: 1 },
      ],
    });
    expect(refused.status).toBe(409);
    expect(await mine()).toEqual([`Open ${tag}`, `Prep ${tag}`]);
  });

  // ── CHG-109 red team: a roster location is '' or one of the account's locations ──

  it("refuses a roster location that is not one of the account's, and keeps a stored one on edit", async () => {
    const lima = { name: 'Lima', countryCode: 'PE', jurisdictionCode: 'PE', timeZone: 'America/Lima', industry: 'food_service' };
    const locA = (await asA({ action: 'upsertLocation', location: lima })).body.location as { id: string };
    const locB = (await asB({ action: 'upsertLocation', location: lima })).body.location as { id: string };
    const shift = (location: string, date: string) => ({ id: randomUUID(), date, workerId: workerA, templateId: templateA, location, status: 'Draft' });

    const madeUp = await asA({ action: 'upsertRosterShift', shift: shift('Main Floor', '2099-04-01') });
    expect(madeUp.status).toBe(400);
    expect(madeUp.body.error).toMatch(/Unknown location/);
    expect((await asA({ action: 'upsertRosterShift', shift: shift(locB.id, '2099-04-01') })).status).toBe(400);
    expect((await asA({ action: 'addRosterShifts', shifts: [shift('', '2099-04-02'), shift('Patio', '2099-04-03')] })).status).toBe(400);
    expect((await asA({ action: 'listRoster', fromDate: '2099-04-01', toDate: '2099-04-03' })).body.shifts).toEqual([]);

    const mine = await asA({ action: 'upsertRosterShift', shift: shift(locA.id, '2099-04-01') });
    expect(mine.status).toBe(200);
    expect(mine.body.shift).toMatchObject({ location: locA.id });

    // A row stored before the check with free text stays editable while its location is unchanged.
    const db = createClient(SUPABASE_URL as string, SERVICE_KEY as string, { auth: { persistSession: false } });
    const old = shift('Bar', '2099-04-05');
    const inserted = await db.from('roster').insert({ id: old.id, account_id: USER_A, date: old.date, worker_id: workerA, template_id: templateA, location: 'Bar', status: 'Draft' });
    expect(inserted.error).toBeNull();
    expect((await asA({ action: 'upsertRosterShift', shift: { ...old, status: 'Published' } })).status).toBe(200);
    expect((await asA({ action: 'upsertRosterShift', shift: { ...old, location: 'Terrace' } })).status).toBe(400);

    for (const id of [old.id, (mine.body.shift as { id: string }).id]) expect((await asA({ action: 'deleteRosterShift', id })).status).toBe(200);
    expect((await asA({ action: 'deleteLocation', id: locA.id })).status).toBe(200);
    expect((await asB({ action: 'deleteLocation', id: locB.id })).status).toBe(200);
  });

  // ── CHG-109 F-11, CHG-110: removing a person with shifts keeps their past shifts ──

  it('removing a person who has worked keeps their past shifts and makes them former staff, only in their own account', async () => {
    const worker = (await asA({ action: 'upsertWorker', worker: { id: randomUUID(), name: 'Fede', role: 'Barista' } })).body.worker as { id: string };
    const upcoming = await asA({ action: 'upsertRosterShift', shift: { id: randomUUID(), date: '2099-03-02', workerId: worker.id, templateId: templateA, location: '', status: 'Draft' } });
    expect(upcoming.status).toBe(200);
    const upcomingId = (upcoming.body.shift as { id: string }).id;
    // A worked shift, years ago (no location: "today" is the account's oldest location's, else UTC).
    const db = createClient(SUPABASE_URL as string, SERVICE_KEY as string, { auth: { persistSession: false } });
    const pastId = randomUUID();
    expect((await db.from('roster').insert({ id: pastId, account_id: USER_A, date: '2020-03-02', worker_id: worker.id, template_id: templateA, status: 'Published' })).error).toBeNull();
    const rosterIds = async () => ((await asA({ action: 'listRoster' })).body.shifts as { id: string }[]).map((s) => s.id);

    const plain = await asA({ action: 'deleteWorker', id: worker.id });
    expect(plain).toEqual({ status: 409, body: { error: 'This person has shifts on the roster. Remove them again from the team list: their past shifts stay in the history and their upcoming shifts are removed', code: 'IN_USE_WORKER' } });

    expect((await asB({ action: 'deleteWorker', id: worker.id, withShifts: true })).status).toBe(404);
    expect(await rosterIds()).toEqual(expect.arrayContaining([pastId, upcomingId]));

    const removed = await asA({ action: 'deleteWorker', id: worker.id, withShifts: true });
    expect(removed).toEqual({ status: 200, body: { success: true, outcome: 'archived', removedShifts: 1, keptShifts: 1 } });
    const after = await rosterIds();
    expect(after).toContain(pastId);
    expect(after).not.toContain(upcomingId);

    // Not on the team; named with includeFormer (Analytics, the former-staff list).
    expect(((await asA({ action: 'listWorkers' })).body.workers as { id: string }[]).map((w) => w.id)).not.toContain(worker.id);
    const former = ((await asA({ action: 'listWorkers', includeFormer: true })).body.workers as { id: string; archivedAt: string | null }[]).find((w) => w.id === worker.id);
    expect(former?.archivedAt).toEqual(expect.any(String));

    // No shift for former staff, by any route.
    const refused = await asA({ action: 'upsertRosterShift', shift: { id: randomUUID(), date: '2099-03-09', workerId: worker.id, templateId: templateA, location: '', status: 'Draft' } });
    expect(refused).toEqual({ status: 409, body: { error: 'This person is former staff. Restore them on the team step before giving them shifts', code: 'WORKER_ARCHIVED' } });
    const batch = await asA({ action: 'addRosterShifts', shifts: [{ id: randomUUID(), date: '2099-03-10', workerId: worker.id, templateId: templateA, location: '', status: 'Draft' }] });
    expect(batch.status).toBe(409);

    // Restore: only in their own account.
    expect((await asB({ action: 'restoreWorker', id: worker.id })).status).toBe(404);
    const back = await asA({ action: 'restoreWorker', id: worker.id });
    expect(back.status).toBe(200);
    expect(back.body.worker).toMatchObject({ id: worker.id, archivedAt: null });
    expect(((await asA({ action: 'listWorkers' })).body.workers as { id: string }[]).map((w) => w.id)).toContain(worker.id);

    // Clean up: the past shift, then the person (no history left: deleted for real).
    expect((await asA({ action: 'deleteRosterShift', id: pastId })).status).toBe(200);
    expect(await asA({ action: 'deleteWorker', id: worker.id, withShifts: true })).toEqual({
      status: 200,
      body: { success: true, outcome: 'deleted', removedShifts: 0, keptShifts: 0 },
    });
    expect((await asA({ action: 'deleteWorker', id: worker.id, withShifts: true })).status).toBe(404);
  });

  it('a template that shifts use says what to do instead of "Record is still referenced"', async () => {
    const worker = (await asA({ action: 'upsertWorker', worker: { id: randomUUID(), name: 'Gil', role: 'Barista' } })).body.worker as { id: string };
    const template = (await asA({ action: 'upsertShiftTemplate', template: { name: `Used ${run}`, role: 'Barista', startTime: '09:00', endTime: '13:00', coverage: 1 } })).body.template as { id: string };
    expect((await asA({ action: 'upsertRosterShift', shift: { id: randomUUID(), date: '2099-03-03', workerId: worker.id, templateId: template.id, location: '', status: 'Draft' } })).status).toBe(200);
    const refused = await asA({ action: 'deleteShiftTemplate', id: template.id });
    expect(refused).toEqual({ status: 409, body: { error: 'Shifts on the roster use this template. Remove or change those shifts first, or keep the template', code: 'IN_USE_TEMPLATE' } });
    expect((await asA({ action: 'deleteWorker', id: worker.id, withShifts: true })).status).toBe(200);
    expect((await asA({ action: 'deleteShiftTemplate', id: template.id })).status).toBe(200);
  });

  it('persists worker and availability updates and deletes, per tenant', async () => {
    const worker = (await asA({ action: 'upsertWorker', worker: { id: randomUUID(), name: 'Iris', role: 'Barista', skills: ['Latte'] } })).body.worker as { id: string };
    expect((await asA({ action: 'upsertWorker', worker: { id: worker.id, name: 'Iris K.', role: 'Lead', skills: [] } })).status).toBe(200);
    const slotId = randomUUID();
    expect((await asA({ action: 'upsertAvailability', availability: { id: slotId, workerId: worker.id, dayOfWeek: 'Fri', fromTime: '18:00', toTime: '02:00' } })).status).toBe(200);
    expect((await asA({ action: 'upsertAvailability', availability: { id: slotId, workerId: worker.id, dayOfWeek: 'Fri', fromTime: '17:00', toTime: '01:00' } })).status).toBe(200);

    // "Reload": a fresh list returns the stored values.
    const workers = (await asA({ action: 'listWorkers' })).body.workers as { id: string; name: string; role: string; skills: string[] }[];
    expect(workers.find((w) => w.id === worker.id)).toMatchObject({ name: 'Iris K.', role: 'Lead', skills: [] });
    const slots = (await asA({ action: 'listWorkerAvailability' })).body.availabilities as { id: string; fromTime: string; toTime: string }[];
    expect(slots.filter((s) => s.id === slotId)).toEqual([expect.objectContaining({ fromTime: '17:00', toTime: '01:00' })]);

    // B can neither change nor delete them.
    expect((await asB({ action: 'upsertAvailability', availability: { id: slotId, workerId: worker.id, dayOfWeek: 'Fri', fromTime: '09:00', toTime: '10:00' } })).status).toBe(404);
    expect((await asB({ action: 'deleteAvailability', id: slotId })).status).toBe(404);
    expect((await asB({ action: 'deleteWorker', id: worker.id })).status).toBe(404);

    expect((await asA({ action: 'deleteAvailability', id: slotId })).status).toBe(200);
    expect((await asA({ action: 'deleteWorker', id: worker.id })).status).toBe(200);
    expect(((await asA({ action: 'listWorkers' })).body.workers as { id: string }[]).some((w) => w.id === worker.id)).toBe(false);
  });

  it('persists template updates, refuses deleting a template in use, and keeps B out', async () => {
    const id = randomUUID();
    expect((await asA({ action: 'upsertShiftTemplate', template: { id, name: 'Close', role: 'Barista', startTime: '16:00', endTime: '23:30', coverage: 2 } })).status).toBe(200);
    expect((await asA({ action: 'upsertShiftTemplate', template: { id, name: 'Late close', role: 'Barista', startTime: '17:00', endTime: '00:30', coverage: 3 } })).status).toBe(200);
    const templates = (await asA({ action: 'listShiftTemplates' })).body.templates as { id: string; name: string; endTime: string; coverage: number }[];
    expect(templates.find((t) => t.id === id)).toMatchObject({ name: 'Late close', endTime: '00:30', coverage: 3 });
    expect(((await asB({ action: 'listShiftTemplates' })).body.templates as { id: string }[]).some((t) => t.id === id)).toBe(false);

    const shift = (await asA({ action: 'upsertRosterShift', shift: { date: '2026-11-05', workerId: workerA, templateId: id } })).body.shift as { id: string };
    expect((await asA({ action: 'deleteShiftTemplate', id })).status).toBe(409);
    expect((await asA({ action: 'deleteRosterShift', id: shift.id })).status).toBe(200);
    expect((await asB({ action: 'deleteShiftTemplate', id })).status).toBe(404);
    expect((await asA({ action: 'deleteShiftTemplate', id })).status).toBe(200);
  });

  it('persists roster status and notified, with notify only after publish', async () => {
    const created = await asA({ action: 'upsertRosterShift', shift: { id: randomUUID(), date: '2026-11-06', workerId: workerA, templateId: templateA, location: '' } });
    expect(created.status).toBe(200);
    const id = (created.body.shift as { id: string }).id;
    expect(created.body.shift).toMatchObject({ status: 'Draft', notified: false, location: '' });

    expect((await asA({ action: 'markShiftNotified', id })).status).toBe(409);
    expect((await asA({ action: 'updateShiftStatus', id, status: 'Published' })).body.shift).toMatchObject({ status: 'Published', notified: false });
    expect((await asA({ action: 'markShiftNotified', id })).body.shift).toMatchObject({ status: 'Published', notified: true });
    // Publishing again changes nothing (a retry keeps the sent notification).
    expect((await asA({ action: 'updateShiftStatus', id, status: 'Published' })).body.shift).toMatchObject({ notified: true });

    const reloaded = (await asA({ action: 'listRoster', fromDate: '2026-11-06', toDate: '2026-11-06' })).body.shifts as { id: string; status: string; notified: boolean }[];
    expect(reloaded.find((s) => s.id === id)).toMatchObject({ status: 'Published', notified: true });

    // Unpublishing clears notified, so a re-publish must be sent again.
    expect((await asA({ action: 'updateShiftStatus', id, status: 'Draft' })).body.shift).toMatchObject({ status: 'Draft', notified: false });

    // B sees nothing and cannot touch it.
    expect((await asB({ action: 'listRoster', fromDate: '2026-11-06', toDate: '2026-11-06' })).body.shifts).toEqual([]);
    expect((await asB({ action: 'updateShiftStatus', id, status: 'Published' })).status).toBe(404);
    expect((await asA({ action: 'deleteRosterShift', id })).status).toBe(200);
  });

  it('publishes a week of shifts in one request, all or none, only for its own tenant (CHG-110)', async () => {
    const ids = [randomUUID(), randomUUID()];
    const added = await asA({
      action: 'addRosterShifts',
      shifts: [
        { id: ids[0], date: '2026-11-16', workerId: workerA, templateId: templateA, location: '', status: 'Draft' },
        { id: ids[1], date: '2026-11-18', workerId: workerA, templateId: templateA, location: '', status: 'Draft' },
      ],
    });
    expect(added.status).toBe(200);
    const statusOf = async () =>
      ((await asA({ action: 'listRoster', fromDate: '2026-11-16', toDate: '2026-11-18' })).body.shifts as { id: string; status: string; publishedAt: string | null }[])
        .filter((s) => ids.includes(s.id))
        .map((s) => s.status);

    // Another tenant cannot publish A's week, not even one shift of it.
    const fromB = await asB({ action: 'setShiftsStatus', ids, status: 'Published' });
    expect(fromB).toMatchObject({ status: 404 });
    // One id that is not A's (here: no row at all) refuses the whole request; the other stays a draft.
    const mixed = await asA({ action: 'setShiftsStatus', ids: [ids[0], randomUUID()], status: 'Published' });
    expect(mixed.status).toBe(404);
    expect(String(mixed.body.error)).toMatch(/Nothing was changed/);
    expect(await statusOf()).toEqual(['Draft', 'Draft']);

    const published = await asA({ action: 'setShiftsStatus', ids, status: 'Published' });
    expect(published.status).toBe(200);
    const shifts = published.body.shifts as { id: string; status: string; notified: boolean; publishedAt: string | null }[];
    expect(shifts.map((s) => [s.id, s.status, s.notified])).toEqual([
      [ids[0], 'Published', false],
      [ids[1], 'Published', false],
    ]);
    // roster_published_at stamped both (set by the database, not the client).
    expect(shifts.every((s) => typeof s.publishedAt === 'string')).toBe(true);
    expect(await statusOf()).toEqual(['Published', 'Published']);

    // Unpublish the week, then clean up.
    expect((await asA({ action: 'setShiftsStatus', ids, status: 'Draft' })).body.shifts).toMatchObject([{ status: 'Draft', publishedAt: null }, { status: 'Draft', publishedAt: null }]);
    for (const id of ids) expect((await asA({ action: 'deleteRosterShift', id })).status).toBe(200);
  });

  it('refuses a second roster row for the same worker, date and template (409)', async () => {
    const shift = { date: '2026-11-07', workerId: workerA, templateId: templateA };
    const first = await asA({ action: 'upsertRosterShift', shift: { ...shift, id: randomUUID() } });
    expect(first.status).toBe(200);
    const second = await asA({ action: 'upsertRosterShift', shift: { ...shift, id: randomUUID() } });
    expect(second.status).toBe(409);
    expect(JSON.stringify(second.body)).not.toMatch(/duplicate key|roster_account_slot_key/);
    expect((await asA({ action: 'deleteRosterShift', id: (first.body.shift as { id: string }).id })).status).toBe(200);
  });

  it('pages the roster 500 rows at a time without gaps or overlap', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- test-only direct insert
    const { createClient } = require('@supabase/supabase-js') as typeof import('@supabase/supabase-js');
    const db = createClient(SUPABASE_URL as string, SERVICE_KEY as string, { auth: { persistSession: false } });
    const pagingTenant = `user_p_${run}`;
    const asP = (body: Record<string, unknown>) => call(signToken(pagingTenant), body);
    const w = (await asP({ action: 'upsertWorker', worker: { name: 'Pat', role: 'Cook' } })).body.worker as { id: string };
    const t = (await asP({ action: 'upsertShiftTemplate', template: { name: 'Day', role: 'Cook', startTime: '08:00', endTime: '16:00', coverage: 1 } })).body.template as { id: string };
    const start = Date.UTC(2027, 0, 1);
    const rows = Array.from({ length: 503 }, (_, i) => ({
      account_id: pagingTenant,
      date: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
      worker_id: w.id,
      template_id: t.id,
    }));
    const { error } = await db.from('roster').insert(rows);
    expect(error).toBeNull();

    const page0 = await asP({ action: 'listRoster', page: 0 });
    const page1 = await asP({ action: 'listRoster', page: 1 });
    expect(page0.body).toMatchObject({ page: 0, pageSize: 500, hasMore: true });
    expect(page1.body).toMatchObject({ page: 1, hasMore: false });
    const ids = [...(page0.body.shifts as { id: string }[]), ...(page1.body.shifts as { id: string }[])].map((s) => s.id);
    expect(ids).toHaveLength(503);
    expect(new Set(ids).size).toBe(503);
    expect((await asA({ action: 'listRoster', page: 1 })).body.shifts).toEqual([]);

    await db.from('roster').delete().eq('account_id', pagingTenant);
  });

  it('lists and deletes manual demand overrides per tenant, never model rows', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- test-only direct insert
    const { createClient } = require('@supabase/supabase-js') as typeof import('@supabase/supabase-js');
    const db = createClient(SUPABASE_URL as string, SERVICE_KEY as string, { auth: { persistSession: false } });
    await db.from('demand_targets').insert({ account_id: USER_A, date: '2026-11-10', role: 'Barista', required: 6, source: 'model' });

    const saved = await asA({ action: 'upsertTargets', targets: [{ date: '2026-11-11', role: 'Barista', required: 4.4, notes: ' Launch ', source: 'model', accountId: ORG_B }] });
    expect(saved.status).toBe(200);
    expect(saved.body.targets).toEqual([{ date: '2026-11-11', role: 'Barista', required: 4, notes: 'Launch', source: 'override' }]);

    const listed = (await asA({ action: 'loadTargets', fromDate: '2026-11-10', toDate: '2026-11-11' })).body;
    expect(listed).toMatchObject({ page: 0, hasMore: false });
    expect(listed.targets).toEqual([expect.objectContaining({ date: '2026-11-11', required: 4, notes: 'Launch', source: 'override' })]);
    expect((await asB({ action: 'loadTargets', fromDate: '2026-11-10', toDate: '2026-11-11' })).body.targets).toEqual([]);

    expect((await asB({ action: 'deleteDemandTarget', target: { date: '2026-11-11', role: 'Barista' } })).status).toBe(404);
    expect((await asA({ action: 'deleteDemandTarget', target: { date: '2026-11-10', role: 'Barista' } })).status).toBe(404);
    expect((await asA({ action: 'deleteDemandTarget', target: { date: '2026-11-11', role: 'Barista' } })).status).toBe(200);
    expect((await asA({ action: 'loadTargets', fromDate: '2026-11-10', toDate: '2026-11-11' })).body.targets).toEqual([]);

    await db.from('demand_targets').delete().eq('account_id', USER_A).eq('date', '2026-11-10');
  });

  it('does not leak database error details', async () => {
    const res = await asB({ action: 'upsertWorker', worker: { id: workerA, name: 'X', role: 'Y' } });
    expect(JSON.stringify(res.body)).not.toMatch(/duplicate key|violates|constraint|pkey/i);
  });
});

describeIfDb('referrals API (local Supabase)', () => {
  let route: Route;
  let fetchSpy: jest.SpyInstance;

  const call = async (token: string, body: Record<string, unknown>) => {
    const res = await route.POST(
      new Request('http://localhost/api/referrals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  beforeAll(() => {
    process.env.CLERK_JWKS_URL = TEST_JWKS_URL;
    process.env.EXPO_PUBLIC_SUPABASE_URL = SUPABASE_URL;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    fetchSpy = installJwksFetch();
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- load after env is set
    route = require('../../app/api/referrals+api') as Route;
  });

  afterAll(() => fetchSpy.mockRestore());

  it('creates one reusable pending code, redeems it once per user, and keeps lists private', async () => {
    const first = await call(tokenA(), { action: 'create', channel: 'whatsapp' });
    const again = await call(tokenA(), { action: 'create' });
    expect(first.status).toBe(200);
    expect(again.body.referralCode).toBe(first.body.referralCode);

    const code = first.body.referralCode as string;
    expect((await call(tokenA(), { action: 'redeem', code })).status).toBe(400);
    const redeemed = await call(tokenB(), { action: 'redeem', code: code.toLowerCase() });
    expect(redeemed.body).toEqual({ success: true, referrerId: USER_A });
    expect((await call(tokenB(), { action: 'redeem', code })).status).toBe(400);

    expect((await call(tokenA(), { action: 'stats' })).body).toEqual({ sent: 1, accepted: 1, pending: 1 });
    expect((await call(tokenB(), { action: 'list' })).body.referrals).toEqual([]);
    expect((await call(tokenB(), { action: 'redeem', code: 'NOPE1234' })).body).toEqual({ error: 'This referral code is not valid' });
  });
});
