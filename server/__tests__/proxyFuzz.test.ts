/**
 * @jest-environment node
 *
 * Red-team fuzz of the secure proxy (CHG-146). Every action the dispatcher
 * handles gets hostile payloads: wrong types, huge numbers and strings, empty
 * and nested containers, prototype keys. The database is a fake that answers
 * every request with an empty list, so code past the first read runs too.
 *
 * The property: a malformed request is answered with a 4xx or a handled 5xx,
 * never the catch-all "Request failed" (an exception nobody planned for,
 * logged as proxy.unhandled). The oracle is the proxy's own catch-all, not a
 * recomputed value: any TypeError from unchecked input lands there.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

import { installJwksFetch, signToken, TEST_JWKS_URL } from '../testUtils/testTokens';

type Route = { POST: (req: Request) => Promise<Response> };
type Limiter = { rateLimiter: { reset: () => void } };

const SUPABASE = 'http://127.0.0.1:54399';
const source = readFileSync(join(__dirname, '../../app/api/secure-proxy+api.ts'), 'utf8');
const dispatchSource = source.slice(source.indexOf('async function dispatch('), source.indexOf('export async function POST('));
const ACTIONS = [...new Set([...dispatchSource.matchAll(/case '(\w+)':/g)].map((m) => m[1]))].sort();
const TOP_KEYS = [...new Set([...dispatchSource.matchAll(/\bp\.(\w+)/g)].map((m) => m[1]))].filter((k) => k !== 'action');

const deep = (n: number): unknown => (n === 0 ? 'x' : { a: deep(n - 1) });
const HOSTILE: [string, unknown][] = [
  ['null', null],
  ['zero', 0],
  ['negative', -1],
  ['huge number', 1e308],
  ['true', true],
  ['empty string', ''],
  ['long string', 'x'.repeat(20_000)],
  ['date-like junk', '2026-13-45'],
  ['empty list', []],
  ['list of null', [null]],
  ['list of junk', [1, 'a', {}, []]],
  ['empty object', {}],
  ['proto key', JSON.parse('{"__proto__":{"polluted":1},"constructor":{"prototype":{"x":1}}}')],
  ['deep object', deep(200)],
];
const INNER_KEYS = ['id', 'name', 'role', 'date', 'workerId', 'templateId', 'startTime', 'endTime', 'fromTime', 'toTime', 'dayOfWeek', 'status', 'coverage', 'ids', 'rows', 'kind', 'reason', 'from', 'to', 'limit', 'offset', 'location', 'locationId', 'jurisdictionCode', 'timeZone', 'overrides', 'plan', 'accountId', 'shiftId', 'requestId', 'decision', 'days', 'phone', 'email', 'hourlyRate', 'breakMinutes'];
const innerWith = (value: unknown) => Object.fromEntries(INNER_KEYS.map((k) => [k, value]));

describe('secure proxy under hostile payloads (no unhandled exceptions)', () => {
  let route: Route;
  let limiter: Limiter;
  let fetchSpy: jest.SpyInstance;
  const saved = { ...process.env };

  beforeAll(() => {
    process.env.CLERK_JWKS_URL = TEST_JWKS_URL;
    process.env.EXPO_PUBLIC_SUPABASE_URL = SUPABASE;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
    process.env.HORARIO_PLATFORM_ADMIN_USER_IDS = 'user_fuzz';
    delete process.env.CLERK_AUTHORIZED_PARTIES;
    const jwks = installJwksFetch();
    const passThrough = jwks.getMockImplementation()!;
    fetchSpy = jwks.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(SUPABASE)) {
        return Promise.resolve(new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
      return passThrough(input, init);
    });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- load after env is set
    route = require('../../app/api/secure-proxy+api') as Route;
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- the same module instance the route uses
    limiter = require('../rateLimit') as Limiter;
  });

  afterAll(() => {
    fetchSpy.mockRestore();
    jest.restoreAllMocks();
    process.env = saved;
  });

  const token = signToken('user_fuzz');
  const call = async (body: unknown) => {
    // Thousands of requests from one user: the per-user limit would answer most of them with 429.
    limiter.rateLimiter.reset();
    const res = await route.POST(
      new Request('http://localhost/api/secure-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  it('finds every dispatched action and the payload keys it reads', () => {
    expect(ACTIONS.length).toBeGreaterThan(40);
    expect(TOP_KEYS.length).toBeGreaterThan(10);
  });

  it('answers every action and hostile payload without an unplanned exception', async () => {
    const unhandled: string[] = [];
    for (const action of ACTIONS) {
      const cases: [string, unknown][] = [['no fields', { action }]];
      for (const [label, value] of HOSTILE) {
        cases.push([`every field ${label}`, { action, ...Object.fromEntries(TOP_KEYS.map((k) => [k, value])) }]);
        cases.push([`every inner field ${label}`, { action, ...Object.fromEntries(TOP_KEYS.map((k) => [k, innerWith(value)])) }]);
        cases.push([`list of records with ${label}`, { action, ...Object.fromEntries(TOP_KEYS.map((k) => [k, [innerWith(value)]])) }]);
      }
      for (const [label, body] of cases) {
        const res = await call(body);
        // A 429 would mean the case never reached the action: the harness failed, not the proxy.
        if (res.status === 429 || res.body.error === 'Request failed') {
          unhandled.push(`${action} / ${label}: ${res.status} ${JSON.stringify(res.body).slice(0, 160)}`);
        }
      }
    }
    expect(unhandled).toEqual([]);
  }, 120_000);

  // QA round 2026-12-30: a NUL character (U+0000) in any text reached Postgres, which cannot
  // store it in text or jsonb, and came back as a 500 "Database request failed" (seen on
  // upsertWorker, upsertShiftTemplate and logEvents against a real database; this fake one
  // accepts anything). A 5xx also makes the event queue retry a batch that can never succeed.
  it('refuses a NUL character anywhere in the body with a 400, before any database request', async () => {
    const before = fetchSpy.mock.calls.filter(([input]) => String(typeof input === 'string' ? input : (input as Request).url ?? input).startsWith(SUPABASE)).length;
    const cases: unknown[] = [
      { action: 'upsertWorker', worker: { name: 'Ana\u0000Bad', role: 'Cook' } },
      { action: 'upsertShiftTemplate', template: { name: 'Early', role: 'Cook\u0000', startTime: '09:00', endTime: '17:00', coverage: 1 } },
      { action: 'logEvents', events: [{ id: '9b2f6c1e-6a1f-4b7e-9a51-2f0d3c4b5a61', event: 'screen_viewed', props: { x: 'a\u0000b' }, ts: 1 }] },
      { action: 'importWorkers', workers: [{ name: 'Ok', role: 'Cook' }, { name: 'B', role: 'Cook', skills: ['\u0000'] }] },
      { action: 'upsertWorker', worker: { name: 'Ana', role: 'Cook', ['k\u0000']: 1 } },
    ];
    for (const body of cases) {
      const res = await call(body);
      expect({ status: res.status, error: res.body.error }).toEqual({ status: 400, error: expect.stringMatching(/null character/) });
    }
    const after = fetchSpy.mock.calls.filter(([input]) => String(typeof input === 'string' ? input : (input as Request).url ?? input).startsWith(SUPABASE)).length;
    expect(after).toBe(before);
  });
});
