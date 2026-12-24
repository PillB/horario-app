/**
 * @jest-environment node
 *
 * The automatic side of the message outbox (CHG-111): which providers switch
 * on, the requests they would send, and one dispatcher run (claim, send,
 * record). The claim's SKIP LOCKED and the backoff are the database's
 * (message_outbox.test.sql and messageOutbox.integration.test.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js';

import { completeArgs, dispatchOutbox } from '@/server/messaging/dispatcher';
import type { OutboxRow } from '@/server/messaging/outboxActions';
import { emailProvider, providerRegistry, templateParameter, whatsAppApiProvider, type Provider } from '@/server/messaging/providers';

const row = (id: string, channel: string, workerId = 'w1'): OutboxRow => ({
  id, kind: 'shift_published', worker_id: workerId, roster_id: null, roster_ids: [], week_start: '2099-03-02', channel,
  payload: { shifts: [{ id: 's1', date: '2099-03-02', templateName: 'AM', start: '08:00', end: '16:00' }] },
  body: null, status: 'sending', attempts: 1, last_error: null, sent_via: null, sent_at: null, created_at: '2099-03-01T00:00:00Z',
});

const okResponse = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

describe('providerRegistry', () => {
  it('has only the manual WhatsApp link without keys', () => {
    expect(providerRegistry({}).map((p) => [p.channel, p.automatic])).toEqual([['whatsapp_link', false]]);
  });

  it('switches a provider on only when every key it needs is set', () => {
    const partial = providerRegistry({ WHATSAPP_API_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '1', EMAIL_API_KEY: 'k' });
    expect(partial.map((p) => p.channel)).toEqual(['whatsapp_link']);
    const all = providerRegistry({ WHATSAPP_API_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '1', WHATSAPP_TEMPLATE_NAME: 'shift', EMAIL_API_KEY: 'k', EMAIL_FROM: 'a@b.co' });
    expect(all.map((p) => p.channel)).toEqual(['whatsapp_link', 'whatsapp_api', 'email']);
  });

  it('never reads an EXPO_PUBLIC_ key (those reach the browser)', () => {
    expect(providerRegistry({ EXPO_PUBLIC_WHATSAPP_API_TOKEN: 't', EXPO_PUBLIC_EMAIL_API_KEY: 'k' } as Record<string, string>).map((p) => p.channel)).toEqual(['whatsapp_link']);
  });
});

describe('providers', () => {
  const to = { name: 'Ana', phone: '+51987654321', email: 'ana@example.com' };

  it('WhatsApp API: a template message to the digits, with the text as one line and the row id for correlation', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(okResponse({ messages: [{ id: 'wamid.1' }] }));
    const provider = whatsAppApiProvider({ WHATSAPP_API_TOKEN: 'tok', WHATSAPP_PHONE_NUMBER_ID: '123', WHATSAPP_TEMPLATE_NAME: 'shift_update' }, fetchImpl);
    const outcome = await provider.send?.({ idempotencyKey: 'row-1', to, text: 'Hola, Ana.\n• lunes', subject: 's', langCode: 'es' });
    expect(outcome).toEqual({ ok: true, providerMessageId: 'wamid.1' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v21.0/123/messages');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: 'whatsapp',
      to: '51987654321',
      type: 'template',
      biz_opaque_callback_data: 'row-1',
      template: { name: 'shift_update', language: { code: 'es' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Hola, Ana. · • lunes' }] }] },
    });
  });

  it('email: the row id is the Idempotency-Key', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(okResponse({ id: 'em_1' }));
    const provider = emailProvider({ EMAIL_API_KEY: 'k', EMAIL_FROM: 'Horario <no-reply@equipara.app>' }, fetchImpl);
    expect(await provider.send?.({ idempotencyKey: 'row-2', to, text: 'Hi', subject: 'New shift', langCode: 'en' })).toEqual({ ok: true, providerMessageId: 'em_1' });
    expect(fetchImpl.mock.calls[0][1].headers['Idempotency-Key']).toBe('row-2');
  });

  it.each([
    [429, true],
    [500, true],
    [503, true],
    [400, false],
    [401, false],
  ])('HTTP %i is retryable: %s', async (status, retryable) => {
    const provider = emailProvider({ EMAIL_API_KEY: 'k', EMAIL_FROM: 'a@b.co' }, jest.fn().mockResolvedValue(okResponse({}, status)));
    expect(await provider.send?.({ idempotencyKey: 'r', to, text: 'x', subject: 's', langCode: 'en' })).toEqual({ ok: false, error: `HTTP ${status}`, retryable });
  });

  it('a network error is retryable; a person without a phone is not', async () => {
    const down = whatsAppApiProvider({ WHATSAPP_API_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '1', WHATSAPP_TEMPLATE_NAME: 'x' }, jest.fn().mockRejectedValue(new Error('ECONNRESET')));
    expect(await down.send?.({ idempotencyKey: 'r', to, text: 'x', subject: 's', langCode: 'es' })).toEqual({ ok: false, error: 'ECONNRESET', retryable: true });
    expect(await down.send?.({ idempotencyKey: 'r', to: { ...to, phone: null }, text: 'x', subject: 's', langCode: 'es' })).toEqual({ ok: false, error: 'no phone', retryable: false });
  });

  it('templateParameter has no new line, tab or run of more than 3 spaces', () => {
    expect(templateParameter('a\n\n\tb      c\n')).toBe('a · b   c');
  });
});

describe('completeArgs', () => {
  it('maps a provider answer to complete_outbox', () => {
    expect(completeArgs('r1', 'text', { ok: true, providerMessageId: 'p1' }, 8)).toEqual({
      p_id: 'r1', p_ok: true, p_error: null, p_body: 'text', p_provider_message_id: 'p1', p_retryable: true, p_max_attempts: 8,
    });
    expect(completeArgs('r1', 'text', { ok: false, error: 'HTTP 400', retryable: false }, 3)).toEqual({
      p_id: 'r1', p_ok: false, p_error: 'HTTP 400', p_body: null, p_provider_message_id: null, p_retryable: false, p_max_attempts: 3,
    });
  });
});

describe('dispatchOutbox', () => {
  const fakeClient = (claimed: OutboxRow[], workersError: unknown = null) => {
    const rpc = jest.fn(async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'claim_outbox') return { data: claimed, error: null };
      return { data: { status: args.p_ok ? 'sent' : args.p_retryable ? 'queued' : 'failed' }, error: null };
    });
    const client = {
      rpc,
      from: () => ({ select: () => ({ in: async () => ({ data: [{ id: 'w1', name: 'Ana Torres', phone: '+51987654321', email: null }], error: workersError }) }) }),
    } as unknown as SupabaseClient;
    return { client, rpc };
  };

  it('claims nothing when no automatic provider is on', async () => {
    const { client, rpc } = fakeClient([row('r1', 'email')]);
    expect(await dispatchOutbox(client, providerRegistry({}))).toEqual({ claimed: 0, sent: 0, retrying: 0, failed: 0, errors: [] });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('claims only the channels that are on, sends each row with its id as the key, records each answer', async () => {
    const send = jest.fn()
      .mockResolvedValueOnce({ ok: true, providerMessageId: 'p1' })
      .mockResolvedValueOnce({ ok: false, error: 'HTTP 503', retryable: true })
      .mockRejectedValueOnce(new Error('boom'));
    const providers: Provider[] = [{ channel: 'whatsapp_link', automatic: false }, { channel: 'email', automatic: true, send }];
    const { client, rpc } = fakeClient([row('r1', 'email'), row('r2', 'email'), row('r3', 'email')]);
    const summary = await dispatchOutbox(client, providers, { limit: 5, langCode: 'es' });
    expect(rpc.mock.calls[0]).toEqual(['claim_outbox', { p_channels: ['email'], p_limit: 5, p_lease_seconds: 120 }]);
    expect(send.mock.calls.map((c) => c[0].idempotencyKey)).toEqual(['r1', 'r2', 'r3']);
    expect(send.mock.calls[0][0].text).toBe('Hola, Ana. Tienes un turno nuevo:\n• lunes, 2 de marzo · 08:00–16:00 · AM');
    expect(rpc.mock.calls.slice(1).map((c) => [c[1].p_id, c[1].p_ok, c[1].p_retryable])).toEqual([
      ['r1', true, true],
      ['r2', false, true],
      ['r3', false, true],
    ]);
    expect(summary).toEqual({ claimed: 3, sent: 1, retrying: 2, failed: 0, errors: [] });
  });

  it('leaves the rows leased (no answer recorded) when the people cannot be read', async () => {
    const send = jest.fn();
    const { client, rpc } = fakeClient([row('r1', 'email')], { message: 'timeout' });
    const summary = await dispatchOutbox(client, [{ channel: 'email', automatic: true, send }]);
    expect(summary).toEqual({ claimed: 1, sent: 0, retrying: 0, failed: 0, errors: ['read workers: timeout'] });
    expect(send).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
