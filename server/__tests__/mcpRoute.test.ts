/**
 * @jest-environment node
 *
 * The Horario MCP route and its authentication (CHG-112). No database: the
 * actions used here are refused (403) or reach the "not configured" answer
 * (503) before any query, which is enough to show the connector applies the
 * proxy's own rules.
 */
import { installJwksFetch, signToken, TEST_JWKS, TEST_JWKS_URL } from '../testUtils/testTokens';

const RESOURCE = 'https://horario.test/api/mcp';
const ENV_KEYS = [
  'CLERK_JWKS_URL', 'CLERK_ISSUER', 'CLERK_AUTHORIZED_PARTIES', 'CLERK_SECRET_KEY', 'HORARIO_MCP_RESOURCE_URL',
  'HORARIO_INSECURE_DEV_AUTH', 'EXPO_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SERVICE_KEY',
];
const saved: Record<string, string | undefined> = {};

type Route = { POST: (r: Request) => Promise<Response>; GET: () => Response };
type ProxyRoute = { POST: (r: Request) => Promise<Response> };
type Metadata = { GET: () => Response };

const load = <T,>(path: string): T => {
  let mod!: T;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- fresh module per test
    mod = require(path);
  });
  return mod;
};

/** A Clerk OAuth access token as the connector would hold it. */
const oauthToken = (sub: string, claims: Record<string, unknown> = {}) =>
  signToken(sub, { claims: { aud: [RESOURCE], client_id: 'client_claude', scope: 'profile email', ...claims } });

const rpc = (body: unknown, token?: string, origin?: string) =>
  new Request(RESOURCE, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(origin ? { Origin: origin } : {}),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const call = (request: Record<string, unknown>, id = 7) => ({
  jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'horario_request', arguments: { request } },
});

let fetchSpy: jest.SpyInstance;
let errorSpy: jest.SpyInstance;

beforeEach(() => {
  ENV_KEYS.forEach((k) => {
    saved[k] = process.env[k];
    delete process.env[k];
  });
  process.env.CLERK_JWKS_URL = TEST_JWKS_URL;
  process.env.HORARIO_MCP_RESOURCE_URL = RESOURCE;
  fetchSpy = installJwksFetch();
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  ENV_KEYS.forEach((k) => {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  });
  fetchSpy.mockRestore();
  errorSpy.mockRestore();
});

describe('starting OAuth', () => {
  it('answers a request without a token with 401 and the resource metadata URL Claude needs', async () => {
    const res = await load<Route>('../../app/api/mcp+api').POST(rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }));
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toBe('Bearer resource_metadata="https://horario.test/api/mcp-metadata"');
  });

  it('serves protected-resource metadata whose resource is exactly the pasted URL and whose server is Clerk', async () => {
    const res = load<Metadata>('../../app/api/mcp-metadata+api').GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      resource: RESOURCE,
      authorization_servers: ['https://clerk.horario.test'],
      scopes_supported: ['profile', 'email', 'user:org:read'],
      bearer_methods_supported: ['header'],
      resource_name: 'Horario',
    });
  });

  it('refuses to run (503) when the resource URL is not configured, instead of accepting any audience', async () => {
    delete process.env.HORARIO_MCP_RESOURCE_URL;
    const res = await load<Route>('../../app/api/mcp+api').POST(rpc(call({ action: 'listWorkers' }), oauthToken('user_1')));
    expect(res.status).toBe(503);
  });

  it.each([['http://horario.test/api/mcp'], ['not a url']])('treats %s as not configured (https only)', async (url) => {
    process.env.HORARIO_MCP_RESOURCE_URL = url;
    const res = await load<Route>('../../app/api/mcp+api').POST(rpc(call({ action: 'listWorkers' }), oauthToken('user_1')));
    expect(res.status).toBe(503);
  });
});

describe('which tokens open the door', () => {
  const run = async (token: string) => load<Route>('../../app/api/mcp+api').POST(rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, token));

  it('accepts an OAuth token for this resource', async () => {
    expect((await run(oauthToken('user_1'))).status).toBe(200);
  });

  it('accepts an aud given as a single string', async () => {
    expect((await run(oauthToken('user_1', { aud: RESOURCE }))).status).toBe(200);
  });

  it('refuses a session token (sid, no aud): the connector never sees one, and a leaked one must not work here', async () => {
    expect((await run(signToken('user_1', { claims: { sid: 'sess_1' } }))).status).toBe(401);
  });

  it('refuses a session token even when it carries this aud', async () => {
    expect((await run(oauthToken('user_1', { sid: 'sess_1' }))).status).toBe(401);
  });

  it('refuses an OAuth token minted for another resource', async () => {
    expect((await run(oauthToken('user_1', { aud: ['https://other.test/mcp'] }))).status).toBe(401);
  });

  it('refuses a token signed by a key outside the JWKS', async () => {
    expect((await run(signToken('user_1', { claims: { aud: [RESOURCE] }, foreignKey: true }))).status).toBe(401);
  });

  it('refuses an expired token', async () => {
    expect((await run(oauthToken('user_1', { exp: Math.floor(Date.now() / 1000) - 60 }))).status).toBe(401);
  });

  it('accepts claude.ai as an origin, in case the connector client sends one', async () => {
    const res = await load<Route>('../../app/api/mcp+api').POST(rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, oauthToken('user_1'), 'https://claude.ai'));
    expect(res.status).toBe(200);
  });

  it('refuses a request from a browser page of another origin (DNS rebinding guard)', async () => {
    const res = await load<Route>('../../app/api/mcp+api').POST(rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, oauthToken('user_1'), 'https://evil.test'));
    expect(res.status).toBe(403);
  });
});

describe('the secure proxy refuses connector tokens', () => {
  it('rejects an OAuth access token (it has aud) with 401', async () => {
    const res = await load<ProxyRoute>('../../app/api/secure-proxy+api').POST(
      new Request('http://localhost/api/secure-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${oauthToken('user_1')}` },
        body: JSON.stringify({ action: 'listWorkers' }),
      }),
    );
    expect(res.status).toBe(401);
  });
});

describe('MCP protocol', () => {
  const post = async (body: unknown, token = oauthToken('user_1')) => load<Route>('../../app/api/mcp+api').POST(rpc(body, token));

  it('initialize echoes a supported protocol version and offers tools', async () => {
    const res = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude', version: '1' } } });
    const body = await res.json();
    expect(body).toMatchObject({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'horario' } } });
  });

  it('initialize answers the newest version for one it does not know', async () => {
    const body = await (await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } })).json();
    expect(body.result.protocolVersion).toBe('2025-11-25');
  });

  it('accepts notifications with 202 and no body', async () => {
    const res = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe('');
  });

  it('lists exactly one tool, horario_request, that requires request.action', async () => {
    const body = await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
    expect(body.result.tools.map((t: { name: string }) => t.name)).toEqual(['horario_request']);
    expect(body.result.tools[0].inputSchema.required).toEqual(['request']);
  });

  it('rejects a batch (removed from MCP in 2025-06-18), a bad JSON body and an unknown method', async () => {
    expect((await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }])).status).toBe(400);
    expect((await post('{not json')).status).toBe(400);
    expect(await (await post({ jsonrpc: '2.0', id: 3, method: 'resources/list' })).json()).toMatchObject({ error: { code: -32601 } });
  });

  it('rejects a call without request.action (-32602) and an unknown tool name', async () => {
    expect(await (await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'horario_request', arguments: { request: {} } } })).json()).toMatchObject({ error: { code: -32602 } });
    expect(await (await post({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'other', arguments: {} } })).json()).toMatchObject({ error: { code: -32602 } });
  });

  it('answers GET with 405: there is no server-to-client stream', () => {
    expect(load<Route>('../../app/api/mcp+api').GET().status).toBe(405);
  });
});

describe('the proxy rules apply through the connector', () => {
  const toolCall = async (request: Record<string, unknown>, token: string) => {
    const body = await (await load<Route>('../../app/api/mcp+api').POST(rpc(call(request), token))).json();
    return body.result.structuredContent as { status: number; body: { error?: string } };
  };

  it('an organization member cannot write: 403 inside the envelope, as the web app gets', async () => {
    process.env.CLERK_SECRET_KEY = 'sk_test_x';
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === TEST_JWKS_URL) return new Response(JSON.stringify(TEST_JWKS));
      if (url.startsWith('https://api.clerk.com/v1/organizations/org_1/memberships')) {
        return new Response(JSON.stringify({ data: [{ role: 'org:member', public_user_data: { user_id: 'user_2' } }] }));
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    const envelope = await toolCall({ action: 'deleteWorker', id: '11111111-1111-4111-8111-111111111111' }, oauthToken('user_2', { org_id: 'org_1' }));
    expect(envelope.status).toBe(403);
    expect(envelope.body.error).toMatch(/Only an admin/);
  });

  it('without CLERK_SECRET_KEY an organization token is read-only (no role to check)', async () => {
    const envelope = await toolCall({ action: 'deleteWorker', id: '11111111-1111-4111-8111-111111111111' }, oauthToken('user_2', { org_id: 'org_1' }));
    expect(envelope.status).toBe(403);
  });

  it('a person no longer in the organization is refused outright (403 HTTP)', async () => {
    process.env.CLERK_SECRET_KEY = 'sk_test_x';
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === TEST_JWKS_URL) return new Response(JSON.stringify(TEST_JWKS));
      // Clerk ignored the filter and listed someone else: never read that as this person's role.
      return new Response(JSON.stringify({ data: [{ role: 'org:admin', public_user_data: { user_id: 'user_9' } }] }));
    });
    const res = await load<Route>('../../app/api/mcp+api').POST(rpc(call({ action: 'listWorkers' }), oauthToken('user_2', { org_id: 'org_1' })));
    expect(res.status).toBe(403);
  });

  it('an organization admin confirmed by Clerk passes the role check and reaches the database step', async () => {
    process.env.CLERK_SECRET_KEY = 'sk_test_x';
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === TEST_JWKS_URL) return new Response(JSON.stringify(TEST_JWKS));
      return new Response(JSON.stringify({ data: [{ role: 'org:admin', public_user_data: { user_id: 'user_3' } }] }));
    });
    const envelope = await toolCall({ action: 'deleteWorker', id: '11111111-1111-4111-8111-111111111111' }, oauthToken('user_3', { org_id: 'org_1' }));
    // No Supabase in this test: the next step after the role check answers 503.
    expect(envelope).toEqual({ status: 503, body: { error: 'Database is not configured' } });
  });

  it('a personal account manages its own data', async () => {
    const envelope = await toolCall({ action: 'listWorkers' }, oauthToken('user_1'));
    expect(envelope.status).toBe(503);
  });
});
