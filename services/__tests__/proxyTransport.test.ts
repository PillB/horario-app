/**
 * services/proxyTransport.ts (CHG-112): the web path keeps the old request
 * byte for byte; the artifact path goes through the `mcp` capability and maps
 * every runtime refusal to a coded sentence the person can act on.
 */
import { connectorEnvelope, proxyFetch } from '@/services/proxyTransport';
import { setTokenProvider } from '@/services/authToken';

type Use = (name: string) => Promise<unknown>;
const g = globalThis as { claude?: { use: Use }; fetch?: unknown };

const setRuntime = (value: string | undefined) => {
  if (value === undefined) delete process.env.EXPO_PUBLIC_RUNTIME;
  else process.env.EXPO_PUBLIC_RUNTIME = value;
};

const withMcp = (callTool: jest.Mock | null) => {
  g.claude = { use: jest.fn(async (name: string) => (name === 'mcp' && callTool ? { callTool } : null)) };
};

afterEach(() => {
  setRuntime(undefined);
  delete g.claude;
  jest.restoreAllMocks();
});

describe('web runtime', () => {
  it('POSTs the JSON body to the proxy URL, as every service did before', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    g.fetch = fetchMock;
    await proxyFetch({ action: 'listWorkers', limit: 5 });
    expect(fetchMock).toHaveBeenCalledWith('/api/secure-proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'listWorkers', limit: 5 }),
    });
  });

  it('never touches claude.use outside an artifact, even when a page defines it', async () => {
    g.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    const callTool = jest.fn();
    withMcp(callTool);
    await proxyFetch({ action: 'listWorkers' });
    expect(callTool).not.toHaveBeenCalled();
    expect(g.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('artifact runtime', () => {
  beforeEach(() => {
    setRuntime('artifact');
    setTokenProvider(async () => 'session-token-must-not-leave');
    g.fetch = jest.fn(() => {
      throw new Error('fetch must not be called inside an artifact');
    });
  });

  it('calls the Horario connector uncached and returns its status and body', async () => {
    const callTool = jest.fn().mockResolvedValue({ payload: { status: 409, body: { error: 'x', code: 'EDIT_CONFLICT' } } });
    withMcp(callTool);
    const response = await proxyFetch({ action: 'upsertWorker', worker: { name: 'Ana' } });
    expect(callTool).toHaveBeenCalledWith('Horario', 'horario_request', { request: { action: 'upsertWorker', worker: { name: 'Ana' } } }, { cache: false });
    expect(response.status).toBe(409);
    expect(response.ok).toBe(false);
    expect(await response.json()).toEqual({ error: 'x', code: 'EDIT_CONFLICT' });
    expect(g.fetch).not.toHaveBeenCalled();
  });

  it('passes a 200 answer through as ok', async () => {
    withMcp(jest.fn().mockResolvedValue({ payload: { status: 200, body: { workers: [] } } }));
    const response = await proxyFetch({ action: 'listWorkers' });
    expect(response.ok).toBe(true);
    expect(await response.json()).toEqual({ workers: [] });
  });

  it('turns a 204 answer into a Response without a body instead of throwing', async () => {
    withMcp(jest.fn().mockResolvedValue({ payload: { status: 204, body: null } }));
    const response = await proxyFetch({ action: 'deleteWorker', id: 'w1' });
    expect(response.status).toBe(204);
    expect(response.ok).toBe(true);
  });

  it.each([
    ['server_not_connected', 'CONNECTOR_MISSING', 503],
    ['selection_required', 'CONNECTOR_AMBIGUOUS', 503],
    ['needs_reauth', 'CONNECTOR_REAUTH', 401],
    ['not_in_manifest', 'CONNECTOR_DENIED', 403],
    ['approval_required', 'CONNECTOR_DENIED', 403],
    ['blocked_by_policy', 'CONNECTOR_BLOCKED', 403],
    ['server_unavailable', 'CONNECTOR_UNAVAILABLE', 503],
    ['tool_error', 'CONNECTOR_UNAVAILABLE', 503],
    ['a_code_from_a_newer_contract', 'CONNECTOR_UNAVAILABLE', 503],
  ])('maps a %s rejection to %s (%i)', async (runtimeCode, code, status) => {
    withMcp(jest.fn().mockRejectedValue({ code: runtimeCode, message: 'm' }));
    const response = await proxyFetch({ action: 'listWorkers' });
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code });
  });

  it('says the connector is unavailable when this view has no mcp capability', async () => {
    withMcp(null);
    const response = await proxyFetch({ action: 'listWorkers' });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'CONNECTOR_UNAVAILABLE' });
  });

  it('says the connector is unavailable when window.claude is missing (a preview, an old shell)', async () => {
    const response = await proxyFetch({ action: 'listWorkers' });
    expect(await response.json()).toMatchObject({ code: 'CONNECTOR_UNAVAILABLE' });
  });

  it('refuses an answer that is not a { status, body } envelope instead of treating it as success', async () => {
    withMcp(jest.fn().mockResolvedValue({ payload: { workers: [] } }));
    const response = await proxyFetch({ action: 'listWorkers' });
    expect(response.status).toBe(502);
  });
});

describe('connectorEnvelope', () => {
  it.each([
    [{ status: 200, body: { a: 1 } }, { status: 200, body: { a: 1 } }],
    [{ status: 204 }, { status: 204, body: null }],
    [{ status: 199, body: {} }, null],
    [{ status: 600, body: {} }, null],
    [{ status: '200', body: {} }, null],
    [{ status: 200.5, body: {} }, null],
    [null, null],
    [[200], null],
  ])('%j -> %j', (input, expected) => {
    expect(connectorEnvelope(input)).toEqual(expected);
  });
});
