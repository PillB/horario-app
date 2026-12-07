/**
 * @jest-environment node
 *
 * Worker labor attributes in the secure proxy, checked before any database
 * call. No database needed (same harness as locationsProxy.test.ts).
 */
import { installJwksFetch, signToken, TEST_JWKS_URL } from '../testUtils/testTokens';
import { validateBirthDate, validateWorkerLabor } from '@/utils/workerLaborValidation';

type Route = { POST: (req: Request) => Promise<Response> };

describe('secure proxy worker labor attributes (no database)', () => {
  let route: Route;
  let fetchSpy: jest.SpyInstance;
  const saved = { ...process.env };

  beforeAll(() => {
    process.env.CLERK_JWKS_URL = TEST_JWKS_URL;
    // Never contacted: every request below is answered before a query runs.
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

  const upsert = async (worker: Record<string, unknown>) => {
    const res = await route.POST(
      new Request('http://localhost/api/secure-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${signToken('user_x')}` },
        body: JSON.stringify({ action: 'upsertWorker', worker }),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  const valid = { name: 'Ana', role: 'Clerk', skills: [] };

  it.each([
    ['a malformed birth date', { birthDate: '17/04/2001' }, /real date/],
    ['an impossible calendar day', { birthDate: '2001-02-30' }, /real date/],
    ['a birth date before 1900', { birthDate: '1899-12-31' }, /real date/],
    ['a non-string birth date', { birthDate: 20010417 }, /real date/],
    ['a future birth date', { birthDate: '2999-01-01' }, /in the past/],
    ['a worker under 13', { birthDate: `${new Date().getUTCFullYear() - 5}-01-01` }, /at least 13/],
    ['a string flag', { nightWorker: 'yes' }, /true or false/],
    ['a numeric flag', { weeklyLimitOptOut: 1 }, /true or false/],
    ['a null flag', { noFixedHours: null }, /true or false/],
  ])('rejects %s with 400', async (_label, labor, message) => {
    const res = await upsert({ ...valid, ...labor });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(message);
  });

  const post = async (body: Record<string, unknown>) => {
    const res = await route.POST(
      new Request('http://localhost/api/secure-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${signToken('user_x')}` },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  // CHG-111: contact details, checked before the database like the labor attributes.
  it.each([
    ['a phone of letters', { phone: 'abc' }, 'phone must be a number with its country code, such as +51 987 654 321'],
    ['a Peruvian number of five digits', { phone: '+51 98765' }, 'phone has the wrong number of digits for its country'],
    ['a phone that is not a string', { phone: 51987654321 }, 'phone must be a number with its country code, such as +51 987 654 321'],
    ['an email without a domain', { email: 'ana@' }, 'email must look like name@example.com'],
  ])('rejects %s with 400', async (_label, contact, message) => {
    expect(await upsert({ ...valid, ...contact })).toEqual({ status: 400, body: { error: message } });
  });

  // CHG-124: hourly pay, checked before the database.
  it.each([
    ['a rate sent as text', { hourlyRate: '7.50' }, 'hourly pay must be a number, such as 7.50'],
    ['a negative rate', { hourlyRate: -1 }, 'hourly pay must be between 0 and 1000000'],
    ['a rate above the maximum', { hourlyRate: 1_000_000.01 }, 'hourly pay must be between 0 and 1000000'],
    ['a rate with three decimals', { hourlyRate: 7.125 }, 'hourly pay takes at most 2 decimals'],
    ['a rate sent as an object', { hourlyRate: { amount: 7 } }, 'hourly pay must be a number, such as 7.50'],
  ])('rejects %s with 400', async (_label, pay, message) => {
    expect(await upsert({ ...valid, ...pay })).toEqual({ status: 400, body: { error: message } });
  });

  it('checks every imported row\'s phone before the database', async () => {
    const res = await post({ action: 'importWorkers', workers: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Ana', role: 'Cook', skills: [], phone: '12' }] });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toMatch(/phone/);
  });

  // CHG-110: former staff.
  it.each([
    ['a restore without a UUID', { action: 'restoreWorker', id: 'w-1' }, 'id must be a UUID'],
    ['a restore without an id', { action: 'restoreWorker' }, 'id must be a UUID'],
    ['a list with includeFormer that is not a boolean', { action: 'listWorkers', includeFormer: 'yes' }, 'includeFormer must be true or false'],
    ['a remove with its shifts without a UUID', { action: 'deleteWorker', id: 'w-1', withShifts: true }, 'id must be a UUID'],
  ])('rejects %s with 400 before the database', async (_label, body, message) => {
    expect(await post(body)).toEqual({ status: 400, body: { error: message } });
  });
});

describe('validateWorkerLabor', () => {
  const TODAY = '2026-10-20';

  it('accepts valid attributes and leaves absent ones out', () => {
    expect(validateWorkerLabor({ birthDate: '2001-04-17', nightWorker: true }, TODAY)).toEqual({
      ok: true,
      values: { birthDate: '2001-04-17', nightWorker: true },
    });
    expect(validateWorkerLabor({}, TODAY)).toEqual({ ok: true, values: {} });
  });

  it('clears the birth date with null or an empty string', () => {
    expect(validateWorkerLabor({ birthDate: null }, TODAY)).toEqual({ ok: true, values: { birthDate: null } });
    expect(validateWorkerLabor({ birthDate: '' }, TODAY)).toEqual({ ok: true, values: { birthDate: null } });
  });

  it('allows a worker who turns 13 today but not one who turns 13 tomorrow', () => {
    expect(validateBirthDate('2013-10-20', TODAY)).toBeNull();
    expect(validateBirthDate('2013-10-21', TODAY)).toBe('BIRTH_DATE_TOO_YOUNG');
  });

  it('treats a 29 February birthday as reached on 1 March in a non-leap year', () => {
    expect(validateBirthDate('2012-02-29', '2025-02-28')).toBe('BIRTH_DATE_TOO_YOUNG');
    expect(validateBirthDate('2012-02-29', '2025-03-01')).toBeNull();
  });

  it('rejects today as a birth date', () => {
    expect(validateBirthDate(TODAY, TODAY)).toBe('BIRTH_DATE_FUTURE');
  });
});
