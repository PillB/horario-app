/**
 * @jest-environment node
 *
 * The secure proxy's message-outbox actions (CHG-111) against a recording fake
 * client: what each action sends to the database, and how each database answer
 * reaches the manager. The SQL itself is tested in
 * supabase/tests/database/message_outbox.test.sql.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

import { confirmMessageSent, dismissMessage, listOutbox, OUTBOX_LIST_LIMIT, sendShiftMessage } from '@/server/messaging/outboxActions';
import type { AuthContext } from '@/server/proxyAuth';
import { en } from '@/locales/en';

const CTX = { accountId: 'acct_1', userId: 'user_1', canManage: true } as AuthContext;
const M1 = '11111111-1111-4111-8111-111111111111';
const S1 = '22222222-2222-4222-8222-222222222222';

type Answer = { data: unknown; error: { code?: string; message?: string } | null };

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id, kind: 'shift_published', worker_id: 'w1', roster_id: S1, roster_ids: [S1], week_start: '2099-03-02', channel: 'whatsapp_link',
  payload: { shifts: [] }, body: null, status: 'queued', attempts: 0, last_error: null, sent_via: null, sent_at: null,
  created_at: '2099-03-01T00:00:00Z', ...extra,
});

/** Records every call; `rpc` and the query answer with what the test set. */
function fakeClient(answer: Answer) {
  const calls: { method: string; args: unknown[] }[] = [];
  const query: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'neq', 'gte', 'in', 'order']) {
    query[method] = (...args: unknown[]) => { calls.push({ method, args }); return query; };
  }
  query.limit = (...args: unknown[]) => { calls.push({ method: 'limit', args }); return Promise.resolve(answer); };
  const client = {
    from: (table: string) => { calls.push({ method: 'from', args: [table] }); return query; },
    rpc: (fn: string, args: unknown) => { calls.push({ method: 'rpc', args: [fn, args] }); return Promise.resolve(answer); },
  } as unknown as SupabaseClient;
  return { client, calls };
}

describe('confirmMessageSent', () => {
  it('sends the trimmed text for a WhatsApp link and the session account', async () => {
    const { client, calls } = fakeClient({ data: row(M1, { status: 'sent' }), error: null });
    const res = await confirmMessageSent(client, CTX, { id: M1, via: 'whatsapp_link', body: '  Hola Ana  ' });
    expect(res.status).toBe(200);
    expect(calls).toEqual([{ method: 'rpc', args: ['mark_outbox_sent', { p_account_id: 'acct_1', p_id: M1, p_body: 'Hola Ana', p_via: 'whatsapp_link' }] }]);
    expect((res.body as { message: { status: string } }).message.status).toBe('sent');
  });

  it('sends no text for "told in person"', async () => {
    const { client, calls } = fakeClient({ data: row(M1, { status: 'sent' }), error: null });
    await confirmMessageSent(client, CTX, { id: M1, via: 'in_person', body: 'ignored' });
    expect(calls[0].args[1]).toEqual({ p_account_id: 'acct_1', p_id: M1, p_body: null, p_via: 'in_person' });
  });

  it.each([
    ['an id that is not a UUID', { id: 'm1', via: 'in_person' }, 'id must be a UUID'],
    ['an unknown way of sending', { id: M1, via: 'sms' }, 'via must be whatsapp_link or in_person'],
    ['a link send without the text', { id: M1, via: 'whatsapp_link', body: '   ' }, 'body must be the text that was sent (1 to 4096 characters)'],
    ['a text over 4096 characters', { id: M1, via: 'whatsapp_link', body: 'x'.repeat(4097) }, 'body must be the text that was sent (1 to 4096 characters)'],
  ])('refuses %s with 400 before the database', async (_label, payload, error) => {
    const { client, calls } = fakeClient({ data: null, error: null });
    expect(await confirmMessageSent(client, CTX, payload)).toEqual({ status: 400, body: { error } });
    expect(calls).toEqual([]);
  });

  it.each([
    ['replaced meanwhile (55000)', '55000', 409, en.serverErrors.MESSAGE_REPLACED],
    ['another account or gone (P0002)', 'P0002', 404, 'Not found'],
    ['the migration not applied yet', 'PGRST202', 503, 'Messages are not available yet. Try again later'],
    ['anything else', 'XX000', 500, 'Database request failed'],
  ])('answers a message %s with %s', async (_label, code, status, error) => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { client } = fakeClient({ data: null, error: { code, message: 'internal detail' } });
    const res = await confirmMessageSent(client, CTX, { id: M1, via: 'in_person' });
    expect(res.status).toBe(status);
    expect((res.body as { error: string }).error).toBe(error);
    expect(JSON.stringify(res.body)).not.toContain('internal detail');
    spy.mockRestore();
  });
});

describe('dismissMessage', () => {
  it('refuses a shift message (22023 from the database) with 400', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { client, calls } = fakeClient({ data: null, error: { code: '22023' } });
    expect((await dismissMessage(client, CTX, M1)).status).toBe(400);
    expect(calls[0].args).toEqual(['dismiss_outbox_message', { p_account_id: 'acct_1', p_id: M1 }]);
    spy.mockRestore();
  });
});

describe('listOutbox', () => {
  it('reads what is still to send from a week on, scoped to the account', async () => {
    const { client, calls } = fakeClient({ data: [row(M1)], error: null });
    const res = await listOutbox(client, CTX, { fromWeek: '2099-02-23' });
    expect(res).toMatchObject({ status: 200, body: { available: true, hasMore: false } });
    const filters = calls.filter((c) => ['eq', 'gte', 'in', 'neq'].includes(c.method)).map((c) => [c.method, ...c.args]);
    expect(filters).toEqual([
      ['eq', 'account_id', 'acct_1'],
      ['gte', 'week_start', '2099-02-23'],
      ['in', 'status', ['queued', 'sending', 'failed']],
    ]);
  });

  it('a week: every message except cancelled ones', async () => {
    const { client, calls } = fakeClient({ data: [], error: null });
    await listOutbox(client, CTX, { weekStart: '2099-03-02' });
    expect(calls.filter((c) => ['eq', 'neq'].includes(c.method)).map((c) => [c.method, ...c.args])).toEqual([
      ['eq', 'account_id', 'acct_1'],
      ['eq', 'week_start', '2099-03-02'],
      ['neq', 'status', 'cancelled'],
    ]);
  });

  it('says when more rows are waiting than one answer holds', async () => {
    const rows = Array.from({ length: OUTBOX_LIST_LIMIT + 1 }, (_, i) => row(`m-${i}`));
    const { client } = fakeClient({ data: rows, error: null });
    const res = await listOutbox(client, CTX, { fromWeek: '2099-02-23' });
    expect((res.body as { messages: unknown[]; hasMore: boolean }).messages).toHaveLength(OUTBOX_LIST_LIMIT);
    expect((res.body as { hasMore: boolean }).hasMore).toBe(true);
  });

  it('answers "not available" (no error) before the migration is applied', async () => {
    const { client } = fakeClient({ data: null, error: { code: '42P01' } });
    expect(await listOutbox(client, CTX, { fromWeek: '2099-02-23' })).toEqual({ status: 200, body: { available: false, messages: [], hasMore: false } });
  });

  it.each([[{}], [{ fromWeek: '2099-02-30' }], [{ fromWeek: '2099-02-23', weekStart: '2099-03-02' }]])('refuses %j with 400', async (payload) => {
    const { client, calls } = fakeClient({ data: [], error: null });
    expect((await listOutbox(client, CTX, payload)).status).toBe(400);
    expect(calls).toEqual([]);
  });
});

describe('sendShiftMessage (a note)', () => {
  it('passes the client id, the shift and the trimmed text to enqueue_note', async () => {
    const { client, calls } = fakeClient({ data: row(M1, { kind: 'note', payload: { text: 'Keys' } }), error: null });
    const res = await sendShiftMessage(client, CTX, { id: S1, body: ' Keys ', messageId: M1 });
    expect(calls[0].args).toEqual(['enqueue_note', { p_account_id: 'acct_1', p_id: M1, p_roster_id: S1, p_text: 'Keys' }]);
    expect(res.body).toMatchObject({ success: true, message: { id: M1, shiftId: S1, body: 'Keys', status: 'queued' } });
  });

  it('gives an older client without an id a new one', async () => {
    const { client, calls } = fakeClient({ data: row(M1, { kind: 'note' }), error: null });
    await sendShiftMessage(client, CTX, { id: S1, body: 'Keys' });
    expect((calls[0].args[1] as { p_id: string }).p_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('refuses a bad message id and an empty note before the database', async () => {
    const { client, calls } = fakeClient({ data: null, error: null });
    expect((await sendShiftMessage(client, CTX, { id: S1, body: 'x', messageId: 'm1' })).status).toBe(400);
    expect((await sendShiftMessage(client, CTX, { id: S1, body: '  ' })).status).toBe(400);
    expect(calls).toEqual([]);
  });
});
