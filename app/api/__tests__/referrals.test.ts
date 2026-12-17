/**
 * @jest-environment node
 *
 * The referrals route's request handling without a database (CHG-146 red team): the session is
 * checked before the body is read, and the body is capped at 16 KB. Database behaviour is in
 * server/__tests__/proxyTenantIsolation.integration.test.ts.
 */
import { installJwksFetch, signToken, TEST_JWKS_URL } from '@/server/testUtils/testTokens';

type Route = { POST: (req: Request) => Promise<Response> };

describe('referrals route', () => {
  let route: Route;
  let fetchSpy: jest.SpyInstance;
  const saved = { ...process.env };

  beforeAll(() => {
    process.env.CLERK_JWKS_URL = TEST_JWKS_URL;
    delete process.env.CLERK_AUTHORIZED_PARTIES;
    delete process.env.EXPO_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_KEY;
    fetchSpy = installJwksFetch();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- load after env is set
    route = require('../referrals+api') as Route;
  });

  afterAll(() => {
    fetchSpy.mockRestore();
    jest.restoreAllMocks();
    process.env = saved;
  });

  const post = (body: string, token?: string) =>
    new Request('http://localhost/api/referrals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body,
    });

  it('refuses a request without a session before reading its body', async () => {
    const req = post('{"action":"create"}');
    const res = await route.POST(req);
    expect(res.status).toBe(401);
    expect(req.bodyUsed).toBe(false);
  });

  it('refuses a body over 16 KB with 413', async () => {
    const res = await route.POST(post(JSON.stringify({ action: 'redeem', code: 'x'.repeat(17 * 1024) }), signToken('user_a')));
    expect(res.status).toBe(413);
  });

  it('answers bad JSON and a missing action with 400 once signed in', async () => {
    expect((await route.POST(post('{nope', signToken('user_a')))).status).toBe(400);
    expect((await route.POST(post('{"foo":1}', signToken('user_a')))).status).toBe(400);
  });
});
