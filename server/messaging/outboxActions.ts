/**
 * The secure proxy's message-outbox actions (CHG-111). The rows are written by
 * the database itself (roster triggers, 20261130000119_message_outbox.sql) in
 * the transaction of the schedule change; these actions only read them and
 * record what the manager did:
 *
 *   listOutbox          messages still to send (queued, sending, failed) from
 *                       a week on, or every message of one week; members may read.
 *   confirmMessageSent  the manager sent it with the wa.me link ('whatsapp_link',
 *                       with the text) or told the person another way
 *                       ('in_person'): sent, and the shifts told, in one call.
 *   dismissMessage      a note the manager will not send.
 *   sendShiftMessage    a note for the person of one shift (enqueue_note); it
 *                       replaced the insert into shift_messages.
 *   listShiftMessages   the notes of one shift, in the shape the notes panel reads.
 *
 * The account always comes from the session. Database errors are logged and
 * answered with a sentence the manager can act on, never the database text.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

import type { AuthContext } from '@/server/proxyAuth';
import { codedError, type ServerErrorCode } from '@/utils/serverErrors';
import { isUuid, newUuid } from '@/utils/schedulingValidation';
import { isDateKey } from '@/utils/dateKeys';
import { serverLog } from '../observability';

type Result = { status: number; body: unknown };
const ok = (body: unknown): Result => ({ status: 200, body });
const fail = (status: number, error: string): Result => ({ status, body: { error } });
const failCoded = (status: number, code: ServerErrorCode): Result => ({ status, body: codedError(code) });

/** Rows one listOutbox answer holds; `hasMore` says when more are waiting. */
export const OUTBOX_LIST_LIMIT = 500;
export const NOTE_MAX = 1000;
export const SENT_TEXT_MAX = 4096;
const NOTES_LIST_LIMIT = 100;

export const OUTBOX_COLUMNS =
  'id, kind, worker_id, roster_id, roster_ids, week_start, channel, payload, body, status, attempts, last_error, sent_via, sent_at, created_at';

export type OutboxRow = {
  id: string; kind: string; worker_id: string; roster_id: string | null; roster_ids: string[] | null; week_start: string;
  channel: string; payload: Record<string, unknown> | null; body: string | null; status: string; attempts: number;
  last_error: string | null; sent_via: string | null; sent_at: string | null; created_at: string;
};

export const rowToOutboxMessage = (row: OutboxRow) => ({
  id: row.id,
  kind: row.kind,
  workerId: row.worker_id,
  rosterId: row.roster_id,
  rosterIds: row.roster_ids ?? [],
  weekStart: row.week_start,
  channel: row.channel,
  payload: row.payload ?? {},
  body: row.body,
  status: row.status,
  attempts: row.attempts,
  lastError: row.last_error,
  sentVia: row.sent_via,
  sentAt: row.sent_at,
  createdAt: row.created_at,
});

/** The migration is not applied yet: PostgREST does not know the function or the table. */
const isMissing = (code?: string) => code === 'PGRST202' || code === '42883' || code === '42P01' || code === 'PGRST205';

const outboxFailure = (context: string, error: { code?: string; message?: string }): Result => {
  serverLog('error', 'db.failure', { context, code: error.code ?? null, detail: error.message ?? null });
  if (error.code === 'P0002') return fail(404, 'Not found');
  // The message was replaced (the shift changed) or is being sent by a dispatcher.
  if (error.code === '55000') return failCoded(409, 'MESSAGE_REPLACED');
  if (error.code === '23505') return failCoded(409, 'CONFLICT');
  if (error.code === '22023') return fail(400, 'Invalid message request');
  if (isMissing(error.code)) return fail(503, 'Messages are not available yet. Try again later');
  return fail(500, 'Database request failed');
};

/**
 * `weekStart`: every message of that week except cancelled ones. Otherwise
 * `fromWeek` (a Monday): the messages still to send of that week and later.
 * Before the migration is applied the answer is `available: false` and no
 * messages, so the app keeps the old "told" button.
 */
export async function listOutbox(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> {
  const week = p.weekStart ?? p.fromWeek;
  if (!isDateKey(String(week ?? '')) || (p.weekStart !== undefined && p.fromWeek !== undefined)) {
    return fail(400, 'Give weekStart or fromWeek as a YYYY-MM-DD date');
  }
  let query = client.from('message_outbox').select(OUTBOX_COLUMNS).eq('account_id', ctx.accountId);
  query = p.weekStart !== undefined
    ? query.eq('week_start', week as string).neq('status', 'cancelled')
    : query.gte('week_start', week as string).in('status', ['queued', 'sending', 'failed']);
  const { data, error } = await query
    .order('week_start', { ascending: true })
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(OUTBOX_LIST_LIMIT + 1);
  if (error && isMissing(error.code)) return ok({ available: false, messages: [], hasMore: false });
  if (error) return outboxFailure('list message_outbox', error);
  const rows = (data ?? []) as OutboxRow[];
  return ok({ available: true, messages: rows.slice(0, OUTBOX_LIST_LIMIT).map(rowToOutboxMessage), hasMore: rows.length > OUTBOX_LIST_LIMIT });
}

const SEND_VIAS = new Set(['whatsapp_link', 'in_person']);

export async function confirmMessageSent(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> {
  if (!isUuid(p.id)) return fail(400, 'id must be a UUID');
  if (typeof p.via !== 'string' || !SEND_VIAS.has(p.via)) return fail(400, 'via must be whatsapp_link or in_person');
  const body = typeof p.body === 'string' ? p.body.trim() : '';
  if (p.via === 'whatsapp_link' && (body.length === 0 || body.length > SENT_TEXT_MAX)) {
    return fail(400, `body must be the text that was sent (1 to ${SENT_TEXT_MAX} characters)`);
  }
  const { data, error } = await client.rpc('mark_outbox_sent', {
    p_account_id: ctx.accountId,
    p_id: p.id,
    p_body: p.via === 'whatsapp_link' ? body : null,
    p_via: p.via,
  });
  if (error) return outboxFailure('mark_outbox_sent', error);
  return ok({ success: true, message: rowToOutboxMessage(data as OutboxRow) });
}

export async function dismissMessage(client: SupabaseClient, ctx: AuthContext, id: unknown): Promise<Result> {
  if (!isUuid(id)) return fail(400, 'id must be a UUID');
  const { data, error } = await client.rpc('dismiss_outbox_message', { p_account_id: ctx.accountId, p_id: id });
  if (error) return outboxFailure('dismiss_outbox_message', error);
  return ok({ success: true, message: rowToOutboxMessage(data as OutboxRow) });
}

/** A note as the shift-notes panel reads it (the shape shift_messages had). */
const rowToNote = (row: OutboxRow) => ({
  id: row.id,
  shiftId: row.roster_id,
  workerId: row.worker_id,
  channel: row.channel,
  body: typeof row.payload?.text === 'string' ? row.payload.text : '',
  status: row.status,
  sentAt: row.sent_at,
  createdAt: row.created_at,
});

/**
 * A note for the person of one shift. `messageId` is the client's id for the
 * note, kept until the save succeeds, so a retry after a lost answer is the
 * same row; an older client without it gets a server id.
 */
export async function sendShiftMessage(client: SupabaseClient, ctx: AuthContext, p: Record<string, unknown>): Promise<Result> {
  if (!isUuid(p.id)) return fail(400, 'id must be a UUID');
  if (p.messageId !== undefined && !isUuid(p.messageId)) return fail(400, 'messageId must be a UUID');
  const text = typeof p.body === 'string' ? p.body.trim() : '';
  if (!text) return fail(400, 'body is required');
  if (text.length > NOTE_MAX) return fail(400, `body must be ${NOTE_MAX} characters or fewer`);
  const { data, error } = await client.rpc('enqueue_note', {
    p_account_id: ctx.accountId,
    p_id: (p.messageId as string | undefined) ?? newUuid(),
    p_roster_id: p.id,
    p_text: text,
  });
  if (error) return outboxFailure('enqueue_note', error);
  return ok({ success: true, message: rowToNote(data as OutboxRow) });
}

export async function listShiftMessages(client: SupabaseClient, ctx: AuthContext, id: unknown): Promise<Result> {
  if (!isUuid(id)) return fail(400, 'id must be a UUID');
  const { data, error } = await client
    .from('message_outbox')
    .select(OUTBOX_COLUMNS)
    .eq('account_id', ctx.accountId)
    .eq('roster_id', id)
    .eq('kind', 'note')
    .order('created_at', { ascending: false })
    .limit(NOTES_LIST_LIMIT);
  if (error) return outboxFailure('list notes', error);
  return ok({ messages: ((data ?? []) as OutboxRow[]).map(rowToNote) });
}
