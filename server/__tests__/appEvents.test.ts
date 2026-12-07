/**
 * @jest-environment node
 *
 * The `logEvents` proxy action (CHG-123): validation, identity from the session, idempotent store.
 */
import { checkEvents, logEvents, MAX_EVENTS_PER_BATCH } from '../appEvents';
import { pseudonym, runWithRequest } from '../observability';

const NOW = Date.parse('2026-12-07T12:00:00Z');
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const event = (over: Record<string, unknown> = {}) => ({ id: ID(1), event: 'schedule_published', ts: NOW - 1000, props: { platform: 'web', role: 'manager' }, ...over });

describe('checkEvents', () => {
  it('stores the account from the session and the user as a pseudonym, never the client-sent identity', () => {
    const r = checkEvents([event({ props: { account_id: 'someone_else', user_id: 'spoof', platform: 'ios', count: 3, ok: true } })], 'org_real', 'user_real', NOW);
    expect(r).toEqual({
      ok: true,
      rows: [{
        id: ID(1), account_id: 'org_real', user_hash: pseudonym('user_real'), event: 'schedule_published',
        props: { platform: 'ios', count: 3, ok: true }, platform: 'ios', client_ts: '2026-12-07T11:59:59.000Z', request_id: null,
      }],
    });
  });

  it('records the request id when it runs inside a request', () => {
    const r = runWithRequest({ requestId: 'req-abcdef12' }, () => checkEvents([event()], 'a', 'u', NOW));
    expect(r.ok && r.rows[0].request_id).toBe('req-abcdef12');
  });

  it('keeps an unknown platform out of the platform column, and cuts long text at 200 characters', () => {
    const r = checkEvents([event({ props: { platform: 'toaster', note: 'x'.repeat(500) } })], 'a', 'u', NOW);
    expect(r.ok && r.rows[0].platform).toBeNull();
    expect(r.ok && String(r.rows[0].props.note)).toHaveLength(200);
  });

  it.each([
    ['not an array', {}, /1 to 50/],
    ['empty', [], /1 to 50/],
    ['too many', Array.from({ length: MAX_EVENTS_PER_BATCH + 1 }, (_, i) => event({ id: ID(i) })), /1 to 50/],
    ['bad id', [event({ id: 'x' })], /events\[0\]\.id must be a UUID/],
    ['bad name', [event({ event: 'Drop Table' })], /events\[0\]\.event/],
    ['31 days old', [event({ ts: NOW - 31 * 86_400_000 })], /last 30 days/],
    ['2 days ahead', [event({ ts: NOW + 2 * 86_400_000 })], /last 30 days/],
    ['NaN time', [event({ ts: Number.NaN })], /last 30 days/],
    ['props not an object', [event({ props: [1] })], /props must be an object/],
    ['nested prop', [event({ props: { a: { b: 1 } } })], /props\.a must be text/],
    ['bad prop name', [event({ props: { 'Bad-Name': 1 } })], /not a valid name/],
    ['too many props', [event({ props: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`p${i}`, i])) })], /more than 30/],
    ['second event bad', [event(), event({ id: ID(2), event: '' })], /events\[1\]\.event/],
  ])('refuses %s', (_label, raw, message) => {
    const r = checkEvents(raw, 'a', 'u', NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(message);
  });

  it('accepts exactly 50 events, 30 props, and an event 30 days old', () => {
    expect(checkEvents(Array.from({ length: 50 }, (_, i) => event({ id: ID(i) })), 'a', 'u', NOW).ok).toBe(true);
    expect(checkEvents([event({ props: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`p${i}`, i])) })], 'a', 'u', NOW).ok).toBe(true);
    expect(checkEvents([event({ ts: NOW - 30 * 86_400_000 })], 'a', 'u', NOW).ok).toBe(true);
  });
});

describe('logEvents', () => {
  const client = (error: { code?: string; message?: string } | null = null) => {
    const upsert = jest.fn().mockResolvedValue({ error });
    return { from: jest.fn(() => ({ upsert })), upsert };
  };
  const ctx = { accountId: 'org_1', userId: 'user_1' };

  it('upserts on the event id and ignores duplicates, so a retried batch is stored once', async () => {
    const c = client();
    const r = await logEvents(c as never, ctx, [event(), event({ id: ID(2) })], NOW);
    expect(r).toEqual({ status: 200, body: { success: true, received: 2 } });
    expect(c.from).toHaveBeenCalledWith('app_events');
    expect(c.upsert).toHaveBeenCalledWith(expect.any(Array), { onConflict: 'id', ignoreDuplicates: true });
    expect(c.upsert.mock.calls[0][0].map((r: { id: string }) => r.id)).toEqual([ID(1), ID(2)]);
  });

  it('answers 400 without touching the database for a bad batch, and 500 with a log line for a database error', async () => {
    const bad = client();
    expect((await logEvents(bad as never, ctx, [], NOW)).status).toBe(400);
    expect(bad.from).not.toHaveBeenCalled();
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = client({ code: '42P01', message: 'relation "app_events" does not exist' });
    expect(await logEvents(failing as never, ctx, [event()], NOW)).toEqual({ status: 500, body: { error: 'Database request failed' } });
    expect(JSON.parse(String(error.mock.calls[0][0]))).toMatchObject({ event: 'db.failure', context: 'insert app_events', code: '42P01' });
    error.mockRestore();
  });
});
