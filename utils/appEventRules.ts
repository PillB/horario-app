/**
 * What the proxy's `logEvents` accepts for one app event, shared by the server check
 * (server/appEvents.ts) and the client that builds the events (services/analytics.ts).
 *
 * The server refuses a whole batch when one event breaks a rule, and the client then drops
 * that batch, so the client checks each event first and sends only what will be accepted.
 */
export const EVENT_NAME = /^[a-z][a-z0-9_]{1,63}$/;
export const PROP_NAME = /^[a-z][a-z0-9_]{0,39}$/;
export const MAX_PROPS = 30;
export const MAX_TEXT = 200;
/** Who sent an event is the session's business, not the client's; the server ignores these. */
export const IDENTITY_PROPS: ReadonlySet<string> = new Set(['account_id', 'user_id']);

export type EventPropValue = string | number | boolean;

/**
 * Props the server will take: identity props and props with a name or value it refuses are
 * left out and listed in `dropped`, and at most MAX_PROPS are kept.
 */
export function sendableProps(props: Record<string, unknown>): { props: Record<string, EventPropValue>; dropped: string[] } {
  const kept: Record<string, EventPropValue> = {};
  const dropped: string[] = [];
  let count = 0;
  for (const [k, v] of Object.entries(props)) {
    if (IDENTITY_PROPS.has(k)) continue;
    const goodValue = typeof v === 'boolean' || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
    if (!PROP_NAME.test(k) || !goodValue || count >= MAX_PROPS) {
      dropped.push(k);
      continue;
    }
    // Postgres refuses a NUL character in jsonb, and the proxy refuses the whole batch for one
    // (QA round 2026-12-30); an error message copied from pasted text can carry one.
    kept[k] = typeof v === 'string' ? v.replace(/\u0000/g, '') : v;
    count += 1;
  }
  return { props: kept, dropped };
}
