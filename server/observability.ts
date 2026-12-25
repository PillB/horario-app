/**
 * Structured server logs with a request id (CHG-123).
 *
 * Every proxy request runs inside `runWithRequest`, so any `serverLog` call during it, however
 * deep, carries the request's id and action without passing them around (AsyncLocalStorage,
 * Node's standard request context). Each line is one JSON object on stdout or stderr, which the
 * host's logs (Cloudflare Workers Logs) indexes as fields: filter by `requestId`, `action`, `event` or
 * `status`. The response carries the same id in `X-Request-Id`, and a 5xx body carries it too,
 * so a manager's error report leads to the exact log lines.
 *
 * What a line may hold: ids, codes, numbers, short strings. Never a request body, a name, a
 * phone number or a token. The account and user are logged as pseudonyms (a hash, stable per
 * id, not reversible), enough to group one business's requests.
 */
import { AsyncLocalStorage } from 'async_hooks';
import { createHash, randomUUID } from 'crypto';

export type RequestContext = { requestId: string; action?: string; account?: string; user?: string };
export type LogLevel = 'info' | 'warn' | 'error';
export type LogField = string | number | boolean | null | undefined;

const store = new AsyncLocalStorage<RequestContext>();

/** A caller may pass its own id (a retry keeps it); anything else gets a new UUID. */
const CALLER_ID = /^[A-Za-z0-9_-]{8,64}$/;
export const requestIdFrom = (header: string | null): string => (header && CALLER_ID.test(header) ? header : randomUUID());

export const runWithRequest = <T>(ctx: RequestContext, fn: () => T): T => store.run(ctx, fn);

export const currentRequest = (): RequestContext | undefined => store.getStore();

/** Adds what becomes known during the request (the action, after the body is read; the account, after sign-in). */
export const annotateRequest = (fields: Partial<Omit<RequestContext, 'requestId'>>): void => {
  const ctx = store.getStore();
  if (ctx) Object.assign(ctx, fields);
};

/** A stable, non-reversible 12-character label for an account or user id. */
export const pseudonym = (id: string): string => createHash('sha256').update(`horario:${id}`).digest('hex').slice(0, 12);

const MAX_TEXT = 300;
const clean = (v: LogField): LogField => (typeof v === 'string' && v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT)}…` : v);

/** Writes one JSON line. `event` is a dotted name (`proxy.request`, `db.failure`). */
export function serverLog(level: LogLevel, event: string, fields: Record<string, LogField> = {}): void {
  const ctx = store.getStore();
  const line: Record<string, LogField> = { ts: new Date().toISOString(), level, event };
  if (ctx) {
    line.requestId = ctx.requestId;
    if (ctx.action) line.action = ctx.action;
    if (ctx.account) line.account = ctx.account;
    if (ctx.user) line.user = ctx.user;
  }
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) line[k] = clean(v);
  const text = JSON.stringify(line);
  if (level === 'error') console.error(text);
  else if (level === 'warn') console.warn(text);
  else console.log(text);
}
