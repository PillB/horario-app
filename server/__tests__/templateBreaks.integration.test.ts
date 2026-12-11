/**
 * @jest-environment node
 *
 * Template breaks (CHG-128) against a real local Supabase: the database check
 * shift_templates_break_inside agrees with utils/shiftBreak.ts (breakOffset) on
 * every case, the proxy stores and returns the break, an edit that sends no break
 * keeps the stored one, an edit of the hours that would leave the stored break
 * outside is refused with its own code, and a playbook saves each template's break.
 *
 * Skipped unless SUPABASE_TEST_URL and SUPABASE_TEST_SERVICE_KEY are set (see
 * proxyTenantIsolation.integration.test.ts).
 */
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';

import { breakOffset } from '@/utils/shiftBreak';
import { installJwksFetch, signToken, TEST_JWKS_URL } from '../testUtils/testTokens';

const SUPABASE_URL = process.env.SUPABASE_TEST_URL;
const SERVICE_KEY = process.env.SUPABASE_TEST_SERVICE_KEY;
const describeIfDb = SUPABASE_URL && SERVICE_KEY ? describe : describe.skip;

type Route = { POST: (req: Request) => Promise<Response> };
type StoredTemplate = { id: string; startTime: string; endTime: string; breakMinutes: number; breakStart: string | null; breakPaid: boolean; updatedAt: string };

const run = randomUUID().slice(0, 8);
const USER = `user_breaks_${run}`;

/** Deterministic pseudo-random numbers (mulberry32), so a failure can be replayed. */
const rng = (seed: number) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

describeIfDb('template breaks (local Supabase)', () => {
  let route: Route;
  let fetchSpy: jest.SpyInstance;

  const call = async (body: Record<string, unknown>) => {
    const res = await route.POST(
      new Request('http://localhost/api/secure-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${signToken(USER)}` },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  beforeAll(() => {
    process.env.CLERK_JWKS_URL = TEST_JWKS_URL;
    process.env.EXPO_PUBLIC_SUPABASE_URL = SUPABASE_URL;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    delete process.env.EXPO_PUBLIC_FORECAST_API_URL;
    fetchSpy = installJwksFetch();
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- load after env is set
    route = require('../../app/api/secure-proxy+api') as Route;
  });

  afterAll(() => fetchSpy.mockRestore());

  it('the database check accepts exactly the breaks utils/shiftBreak.ts accepts', async () => {
    const db = createClient(SUPABASE_URL as string, SERVICE_KEY as string, { auth: { persistSession: false } });
    const account = `acct_breaks_${run}`;
    const next = rng(128);
    const cases: [string, string, string, number][] = [
      ['09:00', '17:00', '13:00', 30],
      ['09:00', '17:00', '09:00', 30], // starts with the shift
      ['09:00', '17:00', '16:30', 30], // ends with the shift
      ['09:00', '17:00', '16:29', 30],
      ['09:00', '17:00', '08:59', 30], // before the start: next day, outside
      ['22:00', '06:00', '02:00', 45], // after midnight in a night shift
      ['22:00', '06:00', '23:00', 60],
      ['22:00', '06:00', '05:30', 30], // ends with the shift
      ['18:00', '00:00', '23:00', 59],
      ['00:00', '00:30', '00:01', 28],
      ['00:00', '00:30', '00:01', 29], // ends with the shift
    ];
    for (let i = 0; i < 60; i++) {
      const s = Math.floor(next() * 96) * 15;
      const length = 30 + Math.floor(next() * 46) * 15;
      const b = Math.floor(next() * 1440);
      cases.push([hhmm(s), hhmm((s + length) % 1440), hhmm(b), 1 + Math.floor(next() * 240)]);
    }
    const disagreements: string[] = [];
    for (const [start, end, breakStart, minutes] of cases) {
      const expected = breakOffset(start, end, breakStart, minutes) !== 'outside';
      const { error } = await db.from('shift_templates').insert({
        id: randomUUID(), account_id: account, name: `B ${start} ${breakStart} ${minutes}`, role: 'R',
        start_time: start, end_time: end, coverage: 1, break_minutes: minutes, break_start: breakStart,
      });
      if (error && error.code !== '23514') throw new Error(`unexpected database error ${error.code}: ${error.message}`);
      if (expected !== !error) disagreements.push(`${start}-${end} break ${breakStart} ${minutes} min: app ${expected}, database ${!error}`);
    }
    await db.from('shift_templates').delete().eq('account_id', account);
    expect(disagreements).toEqual([]);
  });

  it('refuses a break start without minutes and minutes without a start', async () => {
    const db = createClient(SUPABASE_URL as string, SERVICE_KEY as string, { auth: { persistSession: false } });
    const account = `acct_breaks2_${run}`;
    const base = { account_id: account, role: 'R', start_time: '09:00', end_time: '17:00', coverage: 1 };
    const a = await db.from('shift_templates').insert({ ...base, id: randomUUID(), name: 'A', break_minutes: 0, break_start: '13:00' });
    const b = await db.from('shift_templates').insert({ ...base, id: randomUUID(), name: 'B', break_minutes: 30, break_start: null });
    const c = await db.from('shift_templates').insert({ ...base, id: randomUUID(), name: 'C', break_minutes: 241, break_start: '10:00' });
    await db.from('shift_templates').delete().eq('account_id', account);
    expect([a.error?.code, b.error?.code, c.error?.code]).toEqual(['23514', '23514', '23514']);
  });

  it('stores, returns and keeps a template break through the proxy', async () => {
    const id = randomUUID();
    const saved = await call({
      action: 'upsertShiftTemplate',
      template: { id, name: 'Lunch', role: 'Cook', startTime: '08:00', endTime: '17:00', coverage: 1, breakMinutes: 45, breakStart: '13:00', breakPaid: false },
    });
    expect(saved.status).toBe(200);
    const stored = saved.body.template as StoredTemplate;
    expect([stored.breakMinutes, stored.breakStart, stored.breakPaid]).toEqual([45, '13:00', false]);

    // An older client edits the name and sends no break: the break stays.
    const renamed = await call({ action: 'upsertShiftTemplate', template: { id, name: 'Lunch shift', role: 'Cook', startTime: '08:00', endTime: '17:00', coverage: 2 }, ifUpdatedAt: stored.updatedAt });
    expect(renamed.status).toBe(200);
    const kept = renamed.body.template as StoredTemplate;
    expect([kept.breakMinutes, kept.breakStart]).toEqual([45, '13:00']);

    // Same older client moves the end before the break: refused with its own code, nothing changes.
    const moved = await call({ action: 'upsertShiftTemplate', template: { id, name: 'Lunch shift', role: 'Cook', startTime: '08:00', endTime: '12:00', coverage: 2 }, ifUpdatedAt: kept.updatedAt });
    expect(moved.status).toBe(409);
    expect(moved.body.code).toBe('TEMPLATE_BREAK_OUTSIDE');

    // The new form removes the break with 0 minutes.
    const cleared = await call({ action: 'upsertShiftTemplate', template: { id, name: 'Lunch shift', role: 'Cook', startTime: '08:00', endTime: '12:00', coverage: 2, breakMinutes: 0, breakStart: null }, ifUpdatedAt: kept.updatedAt });
    expect(cleared.status).toBe(200);
    expect((cleared.body.template as StoredTemplate).breakMinutes).toBe(0);
    expect((cleared.body.template as StoredTemplate).breakStart).toBeNull();

    const listed = await call({ action: 'listShiftTemplates' });
    const row = (listed.body.templates as StoredTemplate[]).find((t) => t.id === id);
    expect(row).toMatchObject({ endTime: '12:00', breakMinutes: 0, breakStart: null, breakPaid: false });
  });

  it('refuses a break outside its shift before the database is asked', async () => {
    const res = await call({ action: 'upsertShiftTemplate', template: { name: 'X', role: 'Cook', startTime: '22:00', endTime: '06:00', coverage: 1, breakMinutes: 30, breakStart: '21:30' } });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/must start after 22:00 and end before 06:00/);
  });

  it('saves each playbook template with its break, and a duplicate keeps the stored one', async () => {
    const night = { id: randomUUID(), name: `Night ${run}`, role: 'Guard', startTime: '22:00', endTime: '06:00', coverage: 1, breakMinutes: 30, breakStart: '02:00', breakPaid: true };
    const day = { id: randomUUID(), name: `Day ${run}`, role: 'Guard', startTime: '06:00', endTime: '14:00', coverage: 1 };
    const first = await call({ action: 'addShiftTemplates', templates: [night, day] });
    expect(first.status).toBe(200);
    const results = first.body.results as { outcome: string; template: StoredTemplate }[];
    expect(results.map((r) => r.outcome)).toEqual(['added', 'added']);
    expect([results[0].template.breakMinutes, results[0].template.breakStart, results[0].template.breakPaid]).toEqual([30, '02:00', true]);
    expect([results[1].template.breakMinutes, results[1].template.breakStart]).toEqual([0, null]);

    // The same night shift with another break is a duplicate: the stored break is answered.
    const again = await call({ action: 'addShiftTemplates', templates: [{ ...night, id: randomUUID(), breakMinutes: 60, breakStart: '01:00' }] });
    const dup = (again.body.results as { outcome: string; template: StoredTemplate }[])[0];
    expect(dup.outcome).toBe('duplicate');
    expect([dup.template.breakMinutes, dup.template.breakStart]).toEqual([30, '02:00']);
  });
});
