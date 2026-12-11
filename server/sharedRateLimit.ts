/**
 * CHG-126: a request limit shared by every server instance, for the actions
 * that create shifts, send messages to staff or reach the payment provider.
 *
 * server/rateLimit.ts counts in one warm instance's memory, so a client spread
 * over N instances gets N times its allowance. This limit is counted in the
 * database (public.consume_rate_limit, migration 20261211000123), so it holds
 * across instances. Only the guarded actions pay its round trip; every other
 * action keeps the in-memory brake alone.
 *
 * It fails open: when the counter cannot answer (migration not applied, the
 * database refusing), the request goes on and the reason is logged. The
 * in-memory brake still applies then, and the action itself needs the same
 * database, so refusing here would only block real work when the counter alone
 * is broken. This follows the usual practice for API limiters (Stripe's
 * "Scaling your API with rate limiters": fail open when the store is down).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { pseudonym, serverLog } from '@/server/observability';

export type SharedLimitClass = 'shifts' | 'messages' | 'billing';
export type SharedLimitRule = { limit: number; windowSeconds: number };

/**
 * Per signed-in user and minute, across every instance. Each batch request
 * counts once (addRosterShifts saves up to 1000 shifts, setShiftsStatus
 * publishes a whole week), so these leave room for a busy manager editing by
 * hand and refuse a script.
 */
export const SHARED_LIMITS: Record<SharedLimitClass, SharedLimitRule> = {
  shifts: { limit: 120, windowSeconds: 60 },
  messages: { limit: 30, windowSeconds: 60 },
  billing: { limit: 10, windowSeconds: 60 },
};

/** The guarded actions. Anything not listed here is not counted in the database. */
export const SHARED_LIMIT_CLASS: Readonly<Record<string, SharedLimitClass>> = {
  upsertRosterShift: 'shifts',
  addRosterShifts: 'shifts',
  decideSwap: 'shifts', // an approved swap moves a shift to another person
  sendShiftMessage: 'messages',
  setShiftsStatus: 'messages', // publishing a week queues a message to each person on it
  createCheckoutSession: 'billing',
  changeSubscription: 'billing',
  cancelSubscription: 'billing',
  createBillingPortalSession: 'billing',
};

export type SharedVerdict =
  | { allowed: true; counted: boolean }
  | { allowed: false; retryAfterSeconds: number };

type RpcError = { code?: string; message?: string };
type Answer = { allowed?: unknown; retry_after_seconds?: unknown };

const isMissing = (code?: string) => code === 'PGRST202' || code === '42883';

/** Reads the function's one row; anything else is a malformed answer. */
const readAnswer = (data: unknown): Answer | null => {
  const row = Array.isArray(data) ? data[0] : data;
  return row && typeof row === 'object' ? (row as Answer) : null;
};

/**
 * Counts one request of `action` for `userId` when the action is guarded.
 * Returns the verdict; never throws.
 */
export async function hitSharedLimit(
  client: Pick<SupabaseClient, 'rpc'>,
  action: string,
  userId: string,
): Promise<SharedVerdict> {
  const cls = SHARED_LIMIT_CLASS[action];
  if (!cls) return { allowed: true, counted: false };
  const rule = SHARED_LIMITS[cls];
  let data: unknown;
  let error: RpcError | null;
  try {
    ({ data, error } = await client.rpc('consume_rate_limit', {
      // A pseudonym, not the user id: the table only needs to tell users apart.
      p_bucket: `${pseudonym(userId)}:${cls}`,
      p_limit: rule.limit,
      p_window_seconds: rule.windowSeconds,
    }));
  } catch (thrown) {
    error = { message: thrown instanceof Error ? thrown.message : String(thrown) };
  }
  if (error) {
    serverLog('error', isMissing(error.code) ? 'config.migration_missing' : 'ratelimit.shared_unavailable', {
      detail: isMissing(error.code)
        ? 'consume_rate_limit is missing; apply migration 20261211000123. Only the per-instance limit applies.'
        : `consume_rate_limit failed (${error.code ?? 'no code'}): ${error.message ?? 'no message'}. Request allowed.`,
      limitClass: cls,
    });
    return { allowed: true, counted: false };
  }
  const answer = readAnswer(data);
  if (!answer || typeof answer.allowed !== 'boolean') {
    serverLog('error', 'ratelimit.shared_unavailable', {
      detail: `consume_rate_limit answered ${JSON.stringify(data)?.slice(0, 120)}. Request allowed.`,
      limitClass: cls,
    });
    return { allowed: true, counted: false };
  }
  if (answer.allowed) return { allowed: true, counted: true };
  const seconds = Number(answer.retry_after_seconds);
  serverLog('warn', 'ratelimit.shared_refused', { limitClass: cls, retryAfterSeconds: seconds });
  return {
    allowed: false,
    retryAfterSeconds: Number.isFinite(seconds) && seconds >= 1 ? Math.ceil(seconds) : rule.windowSeconds,
  };
}
