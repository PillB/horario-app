/**
 * @jest-environment node
 *
 * CHG-126: the limit shared by every server instance for the actions that
 * create shifts, message staff or reach the payment provider. The database
 * function is tested on a real database in sharedRateLimit.integration.test.ts;
 * here the client is a stub, to pin what the server asks and how it answers.
 */
import { pseudonym } from '@/server/observability';
import { SHARED_LIMIT_CLASS, SHARED_LIMITS, hitSharedLimit } from '@/server/sharedRateLimit';

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };

const stub = (result: RpcResult | (() => Promise<RpcResult>)) => {
  const rpc = jest.fn(typeof result === 'function' ? result : async () => result);
  return { client: { rpc } as unknown as Parameters<typeof hitSharedLimit>[0], rpc };
};

let logs: string[];
beforeEach(() => {
  logs = [];
  const keep = (text: unknown) => logs.push(String(text));
  jest.spyOn(console, 'error').mockImplementation(keep);
  jest.spyOn(console, 'warn').mockImplementation(keep);
});
afterEach(() => jest.restoreAllMocks());

const events = () => logs.map((line) => (JSON.parse(line) as { event: string }).event);

describe('hitSharedLimit', () => {
  it('asks nothing of the database for an action that is not guarded', async () => {
    const { client, rpc } = stub({ data: [{ allowed: false, retry_after_seconds: 9 }], error: null });
    for (const action of ['listWorkers', 'upsertWorker', 'logEvents', 'clockIn', 'deleteRosterShift']) {
      await expect(hitSharedLimit(client, action, 'user_a')).resolves.toEqual({ allowed: true, counted: false });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(Object.entries(SHARED_LIMIT_CLASS))('counts %s in the %s bucket of the user, with that class rule', async (action, cls) => {
    const { client, rpc } = stub({ data: [{ allowed: true, retry_after_seconds: 0 }], error: null });
    await expect(hitSharedLimit(client, action, 'user_a')).resolves.toEqual({ allowed: true, counted: true });
    expect(rpc).toHaveBeenCalledWith('consume_rate_limit', {
      p_bucket: `${pseudonym('user_a')}:${cls}`,
      p_limit: SHARED_LIMITS[cls].limit,
      p_window_seconds: SHARED_LIMITS[cls].windowSeconds,
    });
  });

  it('stores a pseudonym, never the user id, and different users get different buckets', async () => {
    const { client, rpc } = stub({ data: [{ allowed: true, retry_after_seconds: 0 }], error: null });
    await hitSharedLimit(client, 'addRosterShifts', 'user_2abcDEF');
    await hitSharedLimit(client, 'addRosterShifts', 'user_2abcDEG');
    const [first, second] = rpc.mock.calls.map((c) => (c[1] as { p_bucket: string }).p_bucket);
    expect(first).not.toContain('user_2abcDEF');
    expect(first).toMatch(/^[0-9a-f]{12}:shifts$/);
    expect(second).not.toBe(first);
  });

  it('guards exactly the shift, message and billing writes the audit named', () => {
    // A new action that creates shifts, messages staff or charges must be added here on purpose.
    expect(Object.keys(SHARED_LIMIT_CLASS).sort()).toEqual([
      'addRosterShifts',
      'cancelSubscription',
      'changeSubscription',
      'createBillingPortalSession',
      'createCheckoutSession',
      'decideSwap',
      'sendShiftMessage',
      'setShiftsStatus',
      'upsertRosterShift',
    ]);
  });

  it('refuses with the seconds the database gives, and logs the refusal', async () => {
    const { client } = stub({ data: [{ allowed: false, retry_after_seconds: 17 }], error: null });
    await expect(hitSharedLimit(client, 'sendShiftMessage', 'user_a')).resolves.toEqual({ allowed: false, retryAfterSeconds: 17 });
    expect(events()).toEqual(['ratelimit.shared_refused']);
  });

  it('falls back to the whole window when a refusal carries no usable wait', async () => {
    const { client } = stub({ data: { allowed: false, retry_after_seconds: null }, error: null });
    await expect(hitSharedLimit(client, 'createCheckoutSession', 'user_a')).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: SHARED_LIMITS.billing.windowSeconds,
    });
  });

  it.each(['PGRST202', '42883'])('lets the request through and names the missing migration on %s', async (code) => {
    const { client } = stub({ data: null, error: { code, message: 'function does not exist' } });
    await expect(hitSharedLimit(client, 'addRosterShifts', 'user_a')).resolves.toEqual({ allowed: true, counted: false });
    expect(events()).toEqual(['config.migration_missing']);
    expect(logs[0]).toContain('20261211000123');
  });

  it('lets the request through and logs the code when the database refuses the call', async () => {
    const { client } = stub({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } });
    await expect(hitSharedLimit(client, 'upsertRosterShift', 'user_a')).resolves.toEqual({ allowed: true, counted: false });
    expect(events()).toEqual(['ratelimit.shared_unavailable']);
    expect(logs[0]).toContain('57014');
  });

  it('lets the request through when the client throws', async () => {
    const { client } = stub(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(hitSharedLimit(client, 'decideSwap', 'user_a')).resolves.toEqual({ allowed: true, counted: false });
    expect(logs[0]).toContain('fetch failed');
  });

  it.each([
    ['no row', []],
    ['a row without allowed', [{ retry_after_seconds: 3 }]],
    ['allowed as text', [{ allowed: 'false', retry_after_seconds: 3 }]],
  ])('treats %s as a broken counter, not as a refusal', async (_label, data) => {
    const { client } = stub({ data, error: null });
    await expect(hitSharedLimit(client, 'setShiftsStatus', 'user_a')).resolves.toEqual({ allowed: true, counted: false });
    expect(events()).toEqual(['ratelimit.shared_unavailable']);
  });
});
