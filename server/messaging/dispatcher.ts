/**
 * The automatic dispatcher of the message outbox (CHG-111): one run claims
 * due rows of the channels whose provider is switched on, sends each, and
 * records the answer. It is safe to run from several places at once: claim_outbox
 * takes rows FOR UPDATE SKIP LOCKED and leases them, complete_outbox records
 * the answer (sent, queued again with exponential backoff, or failed after
 * max attempts), and the row id is the provider's idempotency key.
 *
 * Nothing calls it yet: no automatic provider is switched on and every message
 * is queued as whatsapp_link, which a person sends. Switching one on needs a
 * scheduled caller (a cron route with its own secret) and a way to queue rows
 * on that channel (docs/architecture/features/message-outbox.md, "Next").
 */
import type { SupabaseClient } from '@supabase/supabase-js';

import { es } from '@/locales/es';
import { en } from '@/locales/en';
import type { OutboxRow } from '@/server/messaging/outboxActions';
import type { Provider, Recipient, SendOutcome } from '@/server/messaging/providers';
import { buildMessageText, translatorFor, type OutboxKind, type OutboxPayload, type Translate } from '@/utils/messageText';

export type DispatchSummary = { claimed: number; sent: number; retrying: number; failed: number; errors: string[] };

export type DispatchOptions = {
  limit?: number;
  leaseSeconds?: number;
  maxAttempts?: number;
  /** The language of automatic messages: the person's own language is not stored yet. */
  langCode?: 'es' | 'en';
};

type WorkerContactRow = { id: string; name: string; phone: string | null; email: string | null };

const empty = (): DispatchSummary => ({ claimed: 0, sent: 0, retrying: 0, failed: 0, errors: [] });

const subjectFor = (t: Translate, kind: OutboxKind): string => t(`outbox.kind.${kind}`) || 'Equipara';

async function recipients(client: SupabaseClient, rows: OutboxRow[]): Promise<Map<string, Recipient> | string> {
  const ids = Array.from(new Set(rows.map((r) => r.worker_id)));
  const { data, error } = await client.from('workers').select('id, name, phone, email').in('id', ids);
  if (error) return `read workers: ${error.message ?? error.code ?? 'failed'}`;
  return new Map(((data ?? []) as WorkerContactRow[]).map((w) => [w.id, { name: w.name, phone: w.phone, email: w.email }]));
}

/** Sends one claimed row with its channel's provider; a provider that throws counts as a retryable failure. */
export async function sendRow(
  row: OutboxRow,
  provider: Provider | undefined,
  to: Recipient,
  t: Translate,
  langCode: string,
): Promise<{ text: string; outcome: SendOutcome }> {
  const kind = row.kind as OutboxKind;
  const text = buildMessageText({ kind, payload: (row.payload ?? {}) as OutboxPayload, weekStart: row.week_start, workerName: to.name, t, langCode });
  if (!provider?.send) return { text, outcome: { ok: false, error: `no provider for ${row.channel}`, retryable: false } };
  try {
    return { text, outcome: await provider.send({ idempotencyKey: row.id, to, text, subject: subjectFor(t, kind), langCode }) };
  } catch (error) {
    return { text, outcome: { ok: false, error: error instanceof Error ? error.message.slice(0, 200) : 'send failed', retryable: true } };
  }
}

/** complete_outbox's arguments for a provider's answer. */
export const completeArgs = (id: string, text: string, outcome: SendOutcome, maxAttempts: number) => ({
  p_id: id,
  p_ok: outcome.ok,
  p_error: outcome.ok ? null : outcome.error,
  p_body: outcome.ok ? text : null,
  p_provider_message_id: outcome.ok ? outcome.providerMessageId ?? null : null,
  p_retryable: outcome.ok || outcome.retryable,
  p_max_attempts: maxAttempts,
});

const tally = (summary: DispatchSummary, status: string | undefined): void => {
  if (status === 'sent') summary.sent += 1;
  else if (status === 'failed') summary.failed += 1;
  else summary.retrying += 1;
};

/** The locale automatic messages are written in (Spanish falls back to English per key). */
const translatorForLang = (langCode: 'es' | 'en'): Translate => {
  const base = translatorFor(en as unknown as Record<string, unknown>);
  if (langCode === 'en') return base;
  const spanish = translatorFor(es as unknown as Record<string, unknown>);
  return (key, params) => spanish(key, params) || base(key, params);
};

/** Takes due rows of these channels (claim_outbox); the error text when the claim fails. */
async function claimRows(client: SupabaseClient, channels: string[], options: DispatchOptions): Promise<OutboxRow[] | string> {
  const claimed = await client.rpc('claim_outbox', {
    p_channels: channels,
    p_limit: options.limit ?? 20,
    p_lease_seconds: options.leaseSeconds ?? 120,
  });
  if (claimed.error) return `claim_outbox: ${claimed.error.message ?? claimed.error.code}`;
  return (claimed.data ?? []) as OutboxRow[];
}

export async function dispatchOutbox(client: SupabaseClient, providers: Provider[], options: DispatchOptions = {}): Promise<DispatchSummary> {
  const automatic = new Map(providers.filter((p) => p.automatic && p.send).map((p) => [p.channel, p]));
  if (automatic.size === 0) return empty();
  const langCode = options.langCode ?? 'es';
  const t = translatorForLang(langCode);

  const rows = await claimRows(client, Array.from(automatic.keys()), options);
  if (typeof rows === 'string') return { ...empty(), errors: [rows] };
  if (rows.length === 0) return empty();
  const people = await recipients(client, rows);
  // The rows stay leased; they are due again when the lease ends.
  if (typeof people === 'string') return { ...empty(), claimed: rows.length, errors: [people] };

  const summary: DispatchSummary = { ...empty(), claimed: rows.length };
  for (const row of rows) {
    const to = people.get(row.worker_id) ?? { name: '', phone: null, email: null };
    const { text, outcome } = await sendRow(row, automatic.get(row.channel as Provider['channel']), to, t, langCode);
    const done = await client.rpc('complete_outbox', completeArgs(row.id, text, outcome, options.maxAttempts ?? 8));
    if (done.error) summary.errors.push(`complete_outbox ${row.id}: ${done.error.message ?? done.error.code}`);
    else tally(summary, (done.data as { status?: string } | null)?.status);
  }
  return summary;
}
