/**
 * @jest-environment node
 *
 * Structured logs and request ids (CHG-123).
 */
import { annotateRequest, pseudonym, requestIdFrom, runWithRequest, serverLog } from '../observability';

type Route = { POST: (req: Request) => Promise<Response> };

const lines = (spy: jest.SpyInstance) => spy.mock.calls.map(([text]) => JSON.parse(String(text)) as Record<string, unknown>);

describe('serverLog', () => {
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('writes one JSON line per call, to the stream of its level, dropping undefined fields', () => {
    serverLog('info', 'a.b', { n: 1, skip: undefined, flag: false, none: null });
    serverLog('warn', 'c');
    serverLog('error', 'd', { code: '23P01' });
    expect(lines(log)).toEqual([{ ts: expect.any(String), level: 'info', event: 'a.b', n: 1, flag: false, none: null }]);
    expect(lines(warn).map((l) => l.event)).toEqual(['c']);
    expect(lines(error)).toEqual([{ ts: expect.any(String), level: 'error', event: 'd', code: '23P01' }]);
    expect(Number.isNaN(Date.parse(String(lines(log)[0].ts)))).toBe(false);
  });

  it('inside a request, every line carries its id, action and pseudonyms, also after an await', async () => {
    await runWithRequest({ requestId: 'req-00000001' }, async () => {
      annotateRequest({ action: 'listWorkers', account: 'acc123', user: 'usr456' });
      await new Promise((r) => setTimeout(r, 1));
      serverLog('error', 'db.failure', { code: '42P01' });
    });
    serverLog('error', 'outside');
    expect(lines(error)).toEqual([
      { ts: expect.any(String), level: 'error', event: 'db.failure', requestId: 'req-00000001', action: 'listWorkers', account: 'acc123', user: 'usr456', code: '42P01' },
      { ts: expect.any(String), level: 'error', event: 'outside' },
    ]);
  });

  // Both requests are in flight before either logs, and they finish in the opposite order they
  // started. The order is set by hand: with 5 ms and 1 ms timers it depended on the runner, and
  // on a busy CI machine (drift job, PR 109, 2026-12-30) both timers were due in the same tick
  // and fired in creation order.
  it('two requests running at once keep their own ids', async () => {
    const gate = () => {
      let open = () => undefined as void;
      const opened = new Promise<void>((resolve) => {
        open = resolve;
      });
      return { opened, open };
    };
    const firstGate = gate();
    const secondGate = gate();
    const one = (id: string, wait: Promise<void>) =>
      runWithRequest({ requestId: id }, async () => {
        await wait;
        serverLog('info', 'done');
      });
    const first = one('first-000001', firstGate.opened);
    const second = one('second-00002', secondGate.opened);
    secondGate.open();
    await second;
    firstGate.open();
    await first;
    expect(lines(log).map((l) => l.requestId)).toEqual(['second-00002', 'first-000001']);
  });

  it('cuts long text at 300 characters so a stack or a message cannot flood the log', () => {
    serverLog('info', 'long', { detail: 'x'.repeat(1000) });
    expect(String(lines(log)[0].detail)).toHaveLength(301);
  });
});

describe('ids', () => {
  it('keeps a caller id that is 8–64 safe characters and replaces anything else with a UUID', () => {
    expect(requestIdFrom('retry-abc_123')).toBe('retry-abc_123');
    for (const bad of [null, '', 'short', '<script>alert(1)</script>', 'a'.repeat(65), 'has space 123']) {
      expect(requestIdFrom(bad)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    }
  });

  it('pseudonyms are stable, 12 hex characters, different per id and do not contain the id', () => {
    expect(pseudonym('org_abc')).toBe(pseudonym('org_abc'));
    expect(pseudonym('org_abc')).toMatch(/^[0-9a-f]{12}$/);
    expect(pseudonym('org_abc')).not.toBe(pseudonym('org_abd'));
    expect(pseudonym('user_2x')).not.toContain('user');
  });
});

describe('secure proxy route', () => {
  const saved = { jwks: process.env.CLERK_JWKS_URL, dev: process.env.HORARIO_INSECURE_DEV_AUTH };
  beforeEach(() => {
    delete process.env.CLERK_JWKS_URL;
    delete process.env.HORARIO_INSECURE_DEV_AUTH;
  });
  afterEach(() => {
    process.env.CLERK_JWKS_URL = saved.jwks;
    process.env.HORARIO_INSECURE_DEV_AUTH = saved.dev;
    jest.restoreAllMocks();
  });
  const loadRoute = (): Route => {
    let mod!: Route;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- fresh module per test
      mod = require('../../app/api/secure-proxy+api');
    });
    return mod;
  };
  const post = (headers: Record<string, string> = {}) =>
    new Request('http://localhost/api/secure-proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ action: 'listWorkers' }),
    });

  it('answers with X-Request-Id and logs one proxy.request line with the action, status and duration', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const res = await loadRoute().POST(post());
    const id = res.headers.get('X-Request-Id');
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    // Without auth configured the route fails closed (503), which is logged as an error line. The body
    // is read only after authentication (CHG-146), so a refused request's line carries no action.
    const summary = [...lines(log), ...lines(error)].filter((l) => l.event === 'proxy.request');
    expect(summary).toEqual([{ ts: expect.any(String), level: res.status >= 500 ? 'error' : 'info', event: 'proxy.request', requestId: id, status: res.status, durationMs: expect.any(Number) }]);
  });

  it('names the action on the line of a signed-in request', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    process.env.HORARIO_INSECURE_DEV_AUTH = '1';
    try {
      await loadRoute().POST(post());
    } finally {
      delete process.env.HORARIO_INSECURE_DEV_AUTH;
    }
    const summary = [...lines(log), ...lines(error)].filter((l) => l.event === 'proxy.request');
    expect(summary).toEqual([expect.objectContaining({ action: 'listWorkers' })]);
  });

  it('keeps a valid caller id, so a retried request can be followed across attempts', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const res = await loadRoute().POST(post({ 'X-Request-Id': 'client-retry-0001' }));
    expect(res.headers.get('X-Request-Id')).toBe('client-retry-0001');
  });
});
