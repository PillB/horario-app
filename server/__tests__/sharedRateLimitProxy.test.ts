/**
 * @jest-environment node
 *
 * CHG-126: the secure proxy asks the shared counter before a guarded action
 * runs, and a refusal is a 429 with Retry-After that reaches nothing else in
 * the database. The service client is a fake that records every call.
 */
import { installJwksFetch, signToken, TEST_JWKS_URL } from '../testUtils/testTokens';

type Route = { POST: (req: Request) => Promise<Response> };
type Answer = { data: unknown; error: { code?: string; message?: string } | null };

const W1 = '11111111-1111-4111-8111-111111111111';
const T1 = '33333333-3333-4333-8333-333333333333';

const mockCalls: string[] = [];
let mockLimiterAnswer: Answer = { data: [{ allowed: true, retry_after_seconds: 0 }], error: null };

/** Any table request: recorded, answers an empty list. */
const mockTable = (name: string) => {
  mockCalls.push(`from:${name}`);
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  for (const key of ['select', 'eq', 'neq', 'or', 'in', 'is', 'gte', 'lte', 'lt', 'gt', 'order', 'range', 'limit', 'insert', 'upsert', 'update', 'delete', 'maybeSingle', 'single']) chain[key] = self;
  chain.then = (resolve: (v: Answer) => unknown, reject: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve, reject);
  return chain;
};

jest.mock('@/server/serviceClient', () => ({
  getServiceClient: () => ({
    rpc: async (name: string) => {
      mockCalls.push(`rpc:${name}`);
      return name === 'consume_rate_limit' ? mockLimiterAnswer : { data: null, error: null };
    },
    from: (name: string) => mockTable(name),
  }),
}));
jest.mock('@/server/plans', () => ({ ...jest.requireActual('@/server/plans'), gatedClient: (client: unknown) => client }));

describe('secure proxy shared limit', () => {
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
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- load after env is set
    route = require('../../app/api/secure-proxy+api') as Route;
  });

  afterAll(() => {
    fetchSpy.mockRestore();
    jest.restoreAllMocks();
    process.env = saved;
  });

  beforeEach(() => {
    mockCalls.length = 0;
    mockLimiterAnswer = { data: [{ allowed: true, retry_after_seconds: 0 }], error: null };
  });

  const call = (body: Record<string, unknown>, user = 'user_mgr') =>
    route.POST(
      new Request('http://localhost/api/secure-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${signToken(user)}` },
        body: JSON.stringify(body),
      }),
    );

  const shift = { action: 'upsertRosterShift', shift: { id: W1, date: '2026-12-14', workerId: W1, templateId: T1 } };

  it('answers 429 with Retry-After and runs nothing else when the shared counter refuses', async () => {
    mockLimiterAnswer = { data: [{ allowed: false, retry_after_seconds: 42 }], error: null };
    const res = await call(shift);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('42');
    expect(await res.json()).toMatchObject({ code: 'RATE_LIMITED' });
    expect(mockCalls).toEqual(['rpc:consume_rate_limit']);
  });

  it('asks the counter first, then runs the action, when it allows', async () => {
    await call(shift);
    expect(mockCalls[0]).toBe('rpc:consume_rate_limit');
    expect(mockCalls.length).toBeGreaterThan(1);
  });

  it('does not ask the counter for a read or an unguarded write', async () => {
    await call({ action: 'listWorkers' });
    await call({ action: 'deleteRosterShift', id: W1 });
    expect(mockCalls).not.toContain('rpc:consume_rate_limit');
    expect(mockCalls.length).toBeGreaterThan(0);
  });

  it('still runs the action when the counter is missing (fails open, logged)', async () => {
    mockLimiterAnswer = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
    const res = await call(shift);
    expect(res.status).not.toBe(429);
    expect(mockCalls[0]).toBe('rpc:consume_rate_limit');
    expect(mockCalls.length).toBeGreaterThan(1);
  });

  it('refuses a member before the counter is asked, so a refused role costs no database write', async () => {
    // A member (no canManage) of an organization may not upsert shifts: 403 comes first.
    const res = await route.POST(
      new Request('http://localhost/api/secure-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${signToken('user_member', { claims: { o: { id: 'org_1', rol: 'org:member' } } })}` },
        body: JSON.stringify(shift),
      }),
    );
    expect(res.status).toBe(403);
    expect(mockCalls).not.toContain('rpc:consume_rate_limit');
  });
});
