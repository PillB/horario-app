/**
 * Events reach the server (CHG-123): the transport's prepare hook, and the sink that posts to the
 * proxy's `logEvents` action with the session token.
 */
type Transport = typeof import('../analyticsTransport');
type Sink = typeof import('../eventSink');

const load = (token: string | null, authEnabled = true): { transport: Transport; sink: Sink } => {
  let transport!: Transport;
  let sink!: Sink;
  jest.isolateModules(() => {
    jest.doMock('../authToken', () => ({ AUTH_ENABLED: authEnabled, getSessionToken: jest.fn().mockResolvedValue(token) }));
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- fresh module state per test
    transport = require('../analyticsTransport');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    sink = require('../eventSink');
  });
  return { transport, sink };
};

const evt = (id: string) => ({ id, event: 'schedule_published', ts: 1_700_000_000_000, props: { platform: 'web', account_id: 'x' } });

describe('event sink', () => {
  let fetchMock: jest.Mock;
  beforeEach(() => {
    fetchMock = jest.fn().mockResolvedValue({ status: 200 });
    (global as { fetch: unknown }).fetch = fetchMock;
  });
  afterEach(() => jest.resetModules());

  it('posts a batch to logEvents with the session token, keeping only id, event, props and ts', async () => {
    const { transport, sink } = load('tok_123');
    const stop = sink.startEventSink();
    transport.enqueue({ ...evt('e1'), user_id: 'ignored' });
    await transport.flushNow();
    stop();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/secure-proxy');
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json', Authorization: 'Bearer tok_123' });
    expect(JSON.parse(init.body)).toEqual({ action: 'logEvents', events: [evt('e1')] });
  });

  it('while signed out the batch waits; once a token exists it is sent, once', async () => {
    const { transport, sink } = load(null);
    sink.startEventSink();
    transport.enqueue(evt('e1'));
    await transport.flushNow();
    expect(fetchMock).not.toHaveBeenCalled();

    // Signed in now: the same queued event goes out, and a re-enqueue of a delivered id is ignored.
    transport.configureTransport({ endpointUrl: '/api/secure-proxy', prepare: async (events) => ({ headers: { Authorization: 'Bearer later' }, body: { action: 'logEvents', events } }) });
    await transport.flushNow();
    transport.enqueue(evt('e1'));
    await transport.flushNow();
    transport.stopTransport();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).events.map((e: { id: string }) => e.id)).toEqual(['e1']);
  });

  it('in local dev without sign-in (auth off) it sends without a token', async () => {
    const { sink } = load(null, false);
    expect(await sink.prepareEvents([evt('e1')])).toEqual({ headers: {}, body: { action: 'logEvents', events: [evt('e1')] } });
  });

  it('a 500 keeps the batch for a retry; a 400 drops it (a bad batch would fail forever)', async () => {
    const { transport, sink } = load('tok');
    sink.startEventSink();
    fetchMock.mockResolvedValueOnce({ status: 500 }).mockResolvedValueOnce({ status: 200 });
    transport.enqueue(evt('e1'));
    await transport.flushNow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockResolvedValueOnce({ status: 400 });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    transport.enqueue(evt('e2'));
    await transport.flushNow();
    await transport.flushNow();
    transport.stopTransport();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });
});
