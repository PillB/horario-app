/**
 * Delivery providers of the message outbox (CHG-111), one per channel:
 *
 *   whatsapp_link  manual: the manager opens a wa.me link and confirms
 *                  (confirmMessageSent). Always on; never claimed by a dispatcher.
 *   whatsapp_api   WhatsApp Business Cloud API, an approved template with the
 *                  message as its one body parameter. On only when
 *                  WHATSAPP_API_TOKEN, WHATSAPP_PHONE_NUMBER_ID and
 *                  WHATSAPP_TEMPLATE_NAME are set (server env, never EXPO_PUBLIC_*).
 *   email          Resend's HTTP API. On only when EMAIL_API_KEY and EMAIL_FROM are set.
 *
 * The automatic two are written to the providers' published request shapes
 * (from memory, not re-checked against their docs in this session) and have
 * not been run against the real services: nothing turns them on today, and no
 * row is queued on their channels yet (every message is queued as
 * whatsapp_link). The outbox row id is the idempotency key: Resend takes it as
 * the Idempotency-Key header; the Cloud API has no idempotency key, so it is
 * sent as biz_opaque_callback_data and a retry after a lost answer can deliver
 * twice (stated in docs/architecture/features/message-outbox.md).
 */

export type OutboxChannel = 'whatsapp_link' | 'whatsapp_api' | 'email';

export type Recipient = { name: string; phone: string | null; email: string | null };

export type SendRequest = { idempotencyKey: string; to: Recipient; text: string; subject: string; langCode: string };

export type SendOutcome = { ok: true; providerMessageId?: string } | { ok: false; error: string; retryable: boolean };

export type Provider = {
  channel: OutboxChannel;
  /** False: a person sends it (wa.me); a dispatcher never claims its rows. */
  automatic: boolean;
  send?: (request: SendRequest) => Promise<SendOutcome>;
};

export type ProviderEnv = Record<string, string | undefined>;
type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

const WHATSAPP_GRAPH_VERSION = 'v21.0';

/** 429 and 5xx are worth retrying; any other refusal will be refused again. */
const httpOutcome = async (response: Awaited<ReturnType<Fetch>>, idOf: (body: unknown) => string | undefined): Promise<SendOutcome> => {
  const body = await response.json().catch(() => null);
  if (response.ok) return { ok: true, providerMessageId: idOf(body) };
  return { ok: false, error: `HTTP ${response.status}`, retryable: response.status === 429 || response.status >= 500 };
};

const networkFailure = (error: unknown): SendOutcome => ({ ok: false, error: error instanceof Error ? error.message.slice(0, 200) : 'network error', retryable: true });

/** Template parameters may not hold new lines or tabs (Cloud API rule): lines are joined with " · ". */
export const templateParameter = (text: string): string => text.trim().replace(/[\t ]*\n+[\t ]*/g, ' · ').replace(/\t/g, ' ').replace(/ {4,}/g, '   ');

export function whatsAppApiProvider(env: ProviderEnv, fetchImpl: Fetch): Provider {
  const token = env.WHATSAPP_API_TOKEN as string;
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID as string;
  const template = env.WHATSAPP_TEMPLATE_NAME as string;
  return {
    channel: 'whatsapp_api',
    automatic: true,
    send: async ({ idempotencyKey, to, text, langCode }) => {
      if (!to.phone) return { ok: false, error: 'no phone', retryable: false };
      try {
        const response = await fetchImpl(`https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}/${phoneNumberId}/messages`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: to.phone.replace(/\D/g, ''),
            type: 'template',
            biz_opaque_callback_data: idempotencyKey,
            template: {
              name: template,
              language: { code: langCode },
              components: [{ type: 'body', parameters: [{ type: 'text', text: templateParameter(text) }] }],
            },
          }),
        });
        return await httpOutcome(response, (b) => (b as { messages?: { id?: string }[] } | null)?.messages?.[0]?.id);
      } catch (error) {
        return networkFailure(error);
      }
    },
  };
}

export function emailProvider(env: ProviderEnv, fetchImpl: Fetch): Provider {
  const apiKey = env.EMAIL_API_KEY as string;
  const from = env.EMAIL_FROM as string;
  return {
    channel: 'email',
    automatic: true,
    send: async ({ idempotencyKey, to, text, subject }) => {
      if (!to.email) return { ok: false, error: 'no email', retryable: false };
      try {
        const response = await fetchImpl('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify({ from, to: [to.email], subject, text }),
        });
        return await httpOutcome(response, (b) => (b as { id?: string } | null)?.id);
      } catch (error) {
        return networkFailure(error);
      }
    },
  };
}

const WHATSAPP_LINK: Provider = { channel: 'whatsapp_link', automatic: false };

const isSet = (value: string | undefined): boolean => typeof value === 'string' && value.trim() !== '';

/** The providers this server can use: the manual link always, an automatic one only with all its keys. */
export function providerRegistry(env: ProviderEnv = process.env, fetchImpl: Fetch = fetch as unknown as Fetch): Provider[] {
  const providers: Provider[] = [WHATSAPP_LINK];
  if (isSet(env.WHATSAPP_API_TOKEN) && isSet(env.WHATSAPP_PHONE_NUMBER_ID) && isSet(env.WHATSAPP_TEMPLATE_NAME)) {
    providers.push(whatsAppApiProvider(env, fetchImpl));
  }
  if (isSet(env.EMAIL_API_KEY) && isSet(env.EMAIL_FROM)) providers.push(emailProvider(env, fetchImpl));
  return providers;
}
