/**
 * The proxy's `logEvents` action (CHG-123): stores a batch of app events in `app_events`.
 *
 * The account comes from the verified session and the user is stored as a pseudonym; identity
 * fields the client puts in an event's props are dropped. Event ids are the primary key, so a
 * batch retried after a lost answer is stored once. Any signed-in member may send events about
 * their own use; the rate limiter counts it as a write.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

import { isUuid } from '@/utils/schedulingValidation';

import { currentRequest, pseudonym, serverLog } from './observability';

export const MAX_EVENTS_PER_BATCH = 50;
const MAX_PROPS = 30;
const MAX_TEXT = 200;
const EVENT_NAME = /^[a-z][a-z0-9_]{1,63}$/;
const PROP_NAME = /^[a-z][a-z0-9_]{0,39}$/;
const PLATFORMS = new Set(['ios', 'android', 'web', 'macos', 'windows']);
/** Who sent it is the session's business, not the client's. */
const IDENTITY_PROPS = new Set(['account_id', 'user_id']);
const DAY_MS = 86_400_000;

export type AppEventRow = {
  id: string;
  account_id: string;
  user_hash: string;
  event: string;
  props: Record<string, string | number | boolean>;
  platform: string | null;
  client_ts: string;
  request_id: string | null;
};

type Checked = { ok: true; rows: AppEventRow[] } | { ok: false; message: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function cleanProps(raw: unknown, at: string): { ok: true; props: AppEventRow['props'] } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true, props: {} };
  if (!isRecord(raw)) return { ok: false, message: `${at}.props must be an object` };
  const entries = Object.entries(raw).filter(([k]) => !IDENTITY_PROPS.has(k));
  if (entries.length > MAX_PROPS) return { ok: false, message: `${at}.props has more than ${MAX_PROPS} fields` };
  const props: AppEventRow['props'] = {};
  for (const [k, v] of entries) {
    if (!PROP_NAME.test(k)) return { ok: false, message: `${at}.props.${k.slice(0, 40)} is not a valid name` };
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) props[k] = v;
    else if (typeof v === 'string') props[k] = v.slice(0, MAX_TEXT);
    else return { ok: false, message: `${at}.props.${k} must be text, a finite number or true / false` };
  }
  return { ok: true, props };
}

type EventFields = Omit<AppEventRow, 'account_id' | 'user_hash'>;

function checkEvent(e: unknown, at: string, now: number): { ok: true; row: EventFields } | { ok: false; message: string } {
  if (!isRecord(e)) return { ok: false, message: `${at} must be an object` };
  if (!isUuid(e.id)) return { ok: false, message: `${at}.id must be a UUID` };
  if (typeof e.event !== 'string' || !EVENT_NAME.test(e.event)) return { ok: false, message: `${at}.event must be a lowercase name` };
  if (typeof e.ts !== 'number' || !Number.isFinite(e.ts) || e.ts < now - 30 * DAY_MS || e.ts > now + DAY_MS) {
    return { ok: false, message: `${at}.ts must be a time in the last 30 days` };
  }
  const props = cleanProps(e.props, at);
  if (!props.ok) return props;
  const platform = typeof props.props.platform === 'string' && PLATFORMS.has(props.props.platform) ? props.props.platform : null;
  return {
    ok: true,
    row: { id: e.id, event: e.event, props: props.props, platform, client_ts: new Date(e.ts).toISOString(), request_id: currentRequest()?.requestId ?? null },
  };
}

/** Validates a batch; `now` is the server clock in ms. Events dated more than 30 days back or 1 day ahead are refused. */
export function checkEvents(raw: unknown, accountId: string, userId: string, now: number): Checked {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_EVENTS_PER_BATCH) {
    return { ok: false, message: `events must be an array of 1 to ${MAX_EVENTS_PER_BATCH} events` };
  }
  const rows: AppEventRow[] = [];
  const userHash = pseudonym(userId);
  for (const [i, e] of raw.entries()) {
    const row = checkEvent(e, `events[${i}]`, now);
    if (!row.ok) return row;
    rows.push({ ...row.row, account_id: accountId, user_hash: userHash });
  }
  return { ok: true, rows };
}

export type EventsResult = { status: number; body: Record<string, unknown> };

export async function logEvents(
  client: SupabaseClient,
  ctx: { accountId: string; userId: string },
  events: unknown,
  now = Date.now(),
): Promise<EventsResult> {
  const checked = checkEvents(events, ctx.accountId, ctx.userId, now);
  if (!checked.ok) return { status: 400, body: { error: checked.message } };
  const { error } = await client.from('app_events').upsert(checked.rows, { onConflict: 'id', ignoreDuplicates: true });
  if (error) {
    serverLog('error', 'db.failure', { context: 'insert app_events', code: error.code ?? null, detail: error.message ?? null });
    return { status: 500, body: { error: 'Database request failed' } };
  }
  return { status: 200, body: { success: true, received: checked.rows.length } };
}
