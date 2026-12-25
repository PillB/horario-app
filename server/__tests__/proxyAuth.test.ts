/**
 * @jest-environment node
 *
 * Authentication matrix for the server API routes (no database needed).
 */
import { installJwksFetch, ROTATED_JWKS, signToken, TEST_ISSUER, TEST_JWKS, TEST_JWKS_URL } from '../testUtils/testTokens';

type AuthModule = typeof import('../proxyAuth');
type Route = { POST: (req: Request) => Promise<Response>; OPTIONS: (req: Request) => Response };

const ENV_KEYS = [
  'CLERK_JWKS_URL', 'CLERK_ISSUER', 'CLERK_AUTHORIZED_PARTIES', 'HORARIO_INSECURE_DEV_AUTH', 'HORARIO_DEV_ACCOUNT_ID', 'HORARIO_DEV_ROLE', 'HORARIO_DEV_USER_ID',
  'EXPO_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SERVICE_KEY', 'EXPO_PUBLIC_APP_ORIGIN',
  'EXPO_PUBLIC_APP_ENV',
];
const savedEnv: Record<string, string | undefined> = {};
const savedNodeEnv = process.env.NODE_ENV;

const setNodeEnv = (value: string | undefined) => {
  (process.env as Record<string, string | undefined>).NODE_ENV = value;
};

const loadAuth = (): AuthModule => {
  let mod!: AuthModule;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- fresh module per test
    mod = require('../proxyAuth');
  });
  return mod;
};

const loadRoute = (): Route => {
  let mod!: Route;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- fresh module per test
    mod = require('../../app/api/secure-proxy+api');
  });
  return mod;
};

const request = (token?: string, body: unknown = { action: 'listWorkers' }, origin?: string) =>
  new Request('http://localhost/api/secure-proxy', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(origin ? { Origin: origin } : {}),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

describe('proxy authentication', () => {
  let fetchSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    ENV_KEYS.forEach((k) => {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    });
    process.env.CLERK_JWKS_URL = TEST_JWKS_URL;
    fetchSpy = installJwksFetch();
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    ENV_KEYS.forEach((k) => {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    });
    setNodeEnv(savedNodeEnv);
    fetchSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it('accepts a valid personal-session token; tenant is the user', async () => {
    const result = await loadAuth().authenticate(request(signToken('user_1')));
    expect(result).toEqual({ ok: true, ctx: { userId: 'user_1', accountId: 'user_1', canManage: true, insecureDev: false } });
  });

  it('uses the active organization as tenant (v2 o.id and v1 org_id)', async () => {
    const auth = loadAuth();
    const v2 = await auth.authenticate(request(signToken('user_1', { claims: { o: { id: 'org_9' } } })));
    const v1 = await auth.authenticate(request(signToken('user_1', { claims: { org_id: 'org_8' } })));
    expect(v2.ok && v2.ctx.accountId).toBe('org_9');
    expect(v1.ok && v1.ctx.accountId).toBe('org_8');
  });

  it('never trusts the account id sent by the client when auth is configured', async () => {
    const result = await loadAuth().authenticate(request(signToken('user_1'), { action: 'listWorkers', accountId: 'victim' }));
    expect(result.ok && result.ctx.accountId).toBe('user_1');
  });

  it.each([
    ['no token', undefined],
    ['malformed token', 'not.a-jwt'],
    ['two-part token', 'abc.def'],
    ['expired token', signToken('u', { claims: { exp: Math.floor(Date.now() / 1000) - 60 } })],
    ['token without exp', signToken('u', { claims: { exp: undefined } })],
    ['not-yet-valid token', signToken('u', { claims: { nbf: Math.floor(Date.now() / 1000) + 600 } })],
    ['wrong issuer', signToken('u', { claims: { iss: 'https://evil.example' } })],
    ['missing issuer', signToken('u', { claims: { iss: undefined } })],
    ['alg none', signToken('u', { header: { alg: 'none' } })],
    ['alg HS256 (confusion)', signToken('u', { header: { alg: 'HS256' } })],
    ['unknown kid', signToken('u', { header: { kid: 'rotated-away' } })],
    ['signed by another key', signToken('u', { foreignKey: true })],
    ['no sub', signToken('', {})],
  ])('rejects %s with 401', async (_label, token) => {
    const result = await loadAuth().authenticate(request(token as string | undefined));
    expect(result).toEqual({ ok: false, status: 401, error: 'Unauthorized' });
  });

  it('rejects a tampered payload', async () => {
    const [h, , s] = signToken('user_1').split('.');
    const forged = Buffer.from(JSON.stringify({ sub: 'admin', iss: TEST_ISSUER, exp: Math.floor(Date.now() / 1000) + 300 })).toString('base64url');
    const result = await loadAuth().authenticate(request(`${h}.${forged}.${s}`));
    expect(result.ok).toBe(false);
  });

  it('enforces the azp allow-list when configured', async () => {
    process.env.CLERK_AUTHORIZED_PARTIES = 'https://equipara.app';
    const auth = loadAuth();
    expect((await auth.authenticate(request(signToken('u', { claims: { azp: 'https://evil.example' } })))).ok).toBe(false);
    expect((await auth.authenticate(request(signToken('u', { claims: { azp: 'https://equipara.app' } })))).ok).toBe(true);
  });

  it('rejects a browser token without azp once the allow-list is set; native may omit it', async () => {
    process.env.CLERK_AUTHORIZED_PARTIES = 'https://equipara.app';
    const auth = loadAuth();
    expect((await auth.authenticate(request(signToken('u'), undefined, 'https://equipara.app'))).ok).toBe(false);
    expect((await auth.authenticate(request(signToken('u')))).ok).toBe(true);
  });

  it('requires the azp allow-list in production (EXPO_PUBLIC_APP_ENV)', async () => {
    process.env.EXPO_PUBLIC_APP_ENV = 'production';
    const result = await loadAuth().authenticate(request(signToken('u', { claims: { azp: 'https://equipara.app' } })));
    expect(result).toEqual({ ok: false, status: 503, error: 'Authentication is not configured' });
  });

  it('lets personal accounts and org admins manage, not other org members', async () => {
    const auth = loadAuth();
    const roleOf = async (claims: Record<string, unknown>) => {
      const r = await auth.authenticate(request(signToken('u', { claims })));
      return r.ok && r.ctx.canManage;
    };
    expect(await roleOf({})).toBe(true);
    expect(await roleOf({ o: { id: 'org_1', rol: 'admin' } })).toBe(true);
    expect(await roleOf({ org_id: 'org_1', org_role: 'org:admin' })).toBe(true);
    expect(await roleOf({ o: { id: 'org_1', rol: 'member' } })).toBe(false);
    expect(await roleOf({ org_id: 'org_1', org_role: 'org:member' })).toBe(false);
    expect(await roleOf({ o: { id: 'org_1' } })).toBe(false);
  });

  it('fails closed with 503 when no verifier is configured', async () => {
    delete process.env.CLERK_JWKS_URL;
    const result = await loadAuth().authenticate(request());
    expect(result).toEqual({ ok: false, status: 503, error: 'Authentication is not configured' });
  });

  it('allows the insecure dev mode only outside production builds', async () => {
    delete process.env.CLERK_JWKS_URL;
    process.env.HORARIO_INSECURE_DEV_AUTH = '1';

    process.env.HORARIO_DEV_ACCOUNT_ID = 'acct_dev';

    setNodeEnv('development');
    const dev = await loadAuth().authenticate(request(undefined, { action: 'listWorkers', accountId: 'someone_else' }));
    expect(dev).toEqual({ ok: true, ctx: { userId: 'acct_dev', accountId: 'acct_dev', canManage: true, insecureDev: true } });

    setNodeEnv('production');
    const prod = await loadAuth().authenticate(request());
    expect(prod).toEqual({ ok: false, status: 503, error: 'Authentication is not configured' });
  });

  it('refuses the insecure dev mode in a production app environment even without NODE_ENV=production (a Worker without its var, CHG-165)', async () => {
    delete process.env.CLERK_JWKS_URL;
    process.env.HORARIO_INSECURE_DEV_AUTH = '1';
    process.env.HORARIO_DEV_ACCOUNT_ID = 'acct_dev';
    setNodeEnv('development');
    process.env.EXPO_PUBLIC_APP_ENV = 'production';
    const result = await loadAuth().authenticate(request(undefined, { action: 'listWorkers', accountId: 'someone_else' }));
    expect(result).toEqual({ ok: false, status: 503, error: 'Authentication is not configured' });
  });

  it('acts as a staff member of the dev tenant with HORARIO_DEV_ROLE=member, never in production (CHG-156)', async () => {
    delete process.env.CLERK_JWKS_URL;
    process.env.HORARIO_INSECURE_DEV_AUTH = '1';
    process.env.HORARIO_DEV_ACCOUNT_ID = 'acct_dev';
    process.env.HORARIO_DEV_ROLE = 'member';
    setNodeEnv('development');

    process.env.HORARIO_DEV_USER_ID = 'staff_1';
    expect(await loadAuth().authenticate(request())).toEqual({
      ok: true, ctx: { userId: 'staff_1', accountId: 'acct_dev', canManage: false, insecureDev: true },
    });
    // The member is never the account owner, and a malformed id falls back to a fixed one.
    process.env.HORARIO_DEV_USER_ID = 'acct_dev';
    expect(await loadAuth().authenticate(request())).toMatchObject({ ok: true, ctx: { userId: 'acct_dev-member', canManage: false } });
    process.env.HORARIO_DEV_USER_ID = 'bad id!';
    expect(await loadAuth().authenticate(request())).toMatchObject({ ok: true, ctx: { userId: 'acct_dev-member', canManage: false } });

    setNodeEnv('production');
    expect(await loadAuth().authenticate(request())).toEqual({ ok: false, status: 503, error: 'Authentication is not configured' });
  });

  it('caches the key set between requests', async () => {
    const auth = loadAuth();
    await auth.authenticate(request(signToken('a')));
    await auth.authenticate(request(signToken('b')));
    const jwksCalls = fetchSpy.mock.calls.filter(([url]) => url === TEST_JWKS_URL);
    expect(jwksCalls).toHaveLength(1);
  });

  describe('key rotation and a slow key server (CHG-146)', () => {
    let now = 1_800_000_000_000;
    let served: unknown = TEST_JWKS;
    let jwksFetches = 0;
    let nowSpy: jest.SpyInstance;

    beforeEach(() => {
      now = 1_800_000_000_000;
      served = TEST_JWKS;
      jwksFetches = 0;
      nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);
      fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url !== TEST_JWKS_URL) throw new Error(`unexpected fetch ${url}`);
        jwksFetches += 1;
        return new Response(JSON.stringify(served), { status: 200 });
      });
    });
    afterEach(() => nowSpy.mockRestore());

    // Tokens are signed with the real clock; Date.now is moved only for the cache.
    const rotated = () => signToken('u', { header: { kid: 'rotated-key' }, foreignKey: true });

    it('fetches the new key set for an unknown kid once the 30 s cooldown has passed', async () => {
      const auth = loadAuth();
      expect((await auth.authenticate(request(signToken('u')))).ok).toBe(true);
      served = ROTATED_JWKS;
      now += 29_000;
      expect((await auth.authenticate(request(rotated()))).ok).toBe(false);
      expect(jwksFetches).toBe(1);
      now += 2_000;
      expect((await auth.authenticate(request(rotated()))).ok).toBe(true);
      expect(jwksFetches).toBe(2);
    });

    it('does not refetch for a token signed with a key that is in the cache', async () => {
      const auth = loadAuth();
      await auth.authenticate(request(signToken('u')));
      now += 9 * 60_000;
      expect((await auth.authenticate(request(signToken('v')))).ok).toBe(true);
      expect(jwksFetches).toBe(1);
      now += 2 * 60_000;
      await auth.authenticate(request(signToken('w')));
      expect(jwksFetches).toBe(2);
    });

    it('shares one fetch between requests that arrive together', async () => {
      const auth = loadAuth();
      const results = await Promise.all(Array.from({ length: 20 }, (_, i) => auth.authenticate(request(signToken(`u${i}`)))));
      expect(results.every((r) => r.ok)).toBe(true);
      expect(jwksFetches).toBe(1);
    });

    it('gives up on a key server that does not answer, and asks again on the next request', async () => {
      nowSpy.mockRestore();
      jest.useFakeTimers({ doNotFake: ['Date'] });
      try {
        fetchSpy.mockImplementation((_input: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }));
        const auth = loadAuth();
        const pending = auth.authenticate(request(signToken('u')));
        await jest.advanceTimersByTimeAsync(auth.JWKS_TIMEOUT_MS);
        expect(await pending).toEqual({ ok: false, status: 401, error: 'Unauthorized' });
        fetchSpy.mockImplementation(async () => new Response(JSON.stringify(TEST_JWKS), { status: 200 }));
        expect((await auth.authenticate(request(signToken('u')))).ok).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });
  });
});

describe('secure proxy route', () => {
  let fetchSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    process.env.CLERK_JWKS_URL = TEST_JWKS_URL;
    delete process.env.EXPO_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_KEY;
    fetchSpy = installJwksFetch();
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    delete process.env.CLERK_JWKS_URL;
    fetchSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it('rejects invalid JSON and a missing action with 400', async () => {
    const route = loadRoute();
    expect((await route.POST(request(signToken('u'), '{nope'))).status).toBe(400);
    expect((await route.POST(request(signToken('u'), { foo: 1 }))).status).toBe(400);
  });

  it('rejects unauthenticated requests before touching the database', async () => {
    const res = await loadRoute().POST(request(undefined));
    expect(res.status).toBe(401);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('returns 503 without leaking details when the database is not configured', async () => {
    const res = await loadRoute().POST(request(signToken('u')));
    expect(res.status).toBe(503);
    // The 5xx body carries the request id (CHG-123) and nothing else beyond the message.
    const requestId = res.headers.get('X-Request-Id');
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await res.json()).toEqual({ error: 'Database is not configured', requestId });
  });

  it.each(['deleteWorker', 'deleteRosterShift', 'cancelSubscription'])(
    'forbids %s for an org member who is not an admin',
    async (action) => {
      const member = signToken('u', { claims: { o: { id: 'org_1', rol: 'member' } } });
      const res = await loadRoute().POST(request(member, { action, id: 'x' }));
      expect(res.status).toBe(403);
    },
  );

  it('answers CORS preflight only for allowed origins', () => {
    process.env.EXPO_PUBLIC_APP_ORIGIN = 'https://equipara.app';
    const route = loadRoute();
    const allowed = route.OPTIONS(new Request('http://localhost/api/secure-proxy', { method: 'OPTIONS', headers: { origin: 'https://equipara.app' } }));
    const denied = route.OPTIONS(new Request('http://localhost/api/secure-proxy', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }));
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe('https://equipara.app');
    // CHG-146: no Allow-Origin at all for a refused origin; "null" would admit a sandboxed iframe.
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull();
    const nullOrigin = route.OPTIONS(new Request('http://localhost/api/secure-proxy', { method: 'OPTIONS', headers: { origin: 'null' } }));
    expect(nullOrigin.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(nullOrigin.headers.get('Vary')).toBe('Origin');
    delete process.env.EXPO_PUBLIC_APP_ORIGIN;
  });

  // CHG-146 red team: the body was read and parsed before the session was checked, with no size limit.
  it('refuses an unauthenticated request without reading its body', async () => {
    const req = request(undefined, { action: 'listWorkers' });
    const res = await loadRoute().POST(req);
    expect(res.status).toBe(401);
    expect(req.bodyUsed).toBe(false);
  });

  it('refuses a body over 1 MiB with 413, declared or streamed without a length', async () => {
    const route = loadRoute();
    const big = JSON.stringify({ action: 'uploadPosSales', rows: [{ date: '2026-01-01', revenue: 1, notes: 'x'.repeat(1024 * 1024) }] });
    const declared = await route.POST(request(signToken('u'), big));
    expect(declared.status).toBe(413);
    expect(await declared.json()).toEqual({ error: 'Request body is larger than 1024 KB' });

    const chunk = new TextEncoder().encode('x'.repeat(64 * 1024));
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    const streamed = await route.POST(new Request('http://localhost/api/secure-proxy', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signToken('u')}` },
      body: endless,
      duplex: 'half',
    } as RequestInit));
    expect(streamed.status).toBe(413);
    // It stopped reading just past the limit instead of draining an endless stream.
    expect(sent).toBeLessThanOrEqual(18);
  });

  it('answers a body stream that fails mid-read with 400, not an exception', async () => {
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('connection reset'));
      },
    });
    const res = await loadRoute().POST(new Request('http://localhost/api/secure-proxy', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signToken('u')}` },
      body: broken,
      duplex: 'half',
    } as RequestInit));
    expect(res.status).toBe(400);
    expect(res.headers.get('X-Request-Id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('still reads a body just under the limit', async () => {
    const route = loadRoute();
    const padding = 'x'.repeat(1024 * 1024 - 200);
    const res = await route.POST(request(signToken('u'), { action: 'listWorkers', padding }));
    // Past the body check: the next refusal is the missing database (503), not 413.
    expect(res.status).toBe(503);
  });
});
