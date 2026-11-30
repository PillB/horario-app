# Message outbox (CHG-111)

Messages to staff about their shifts. A message is written to `message_outbox` in the same database transaction as the schedule change that caused it (transactional outbox). Today the manager sends each one through a prefilled WhatsApp link (`wa.me`) and confirms it was sent. An automatic provider (WhatsApp Business Cloud API, email) can take the same rows later with no schema change.

Migration: `supabase/migrations/20261130000119_message_outbox.sql`. Tests: `supabase/tests/database/message_outbox.test.sql` (pgTAP, 56 checks), `server/__tests__/messageOutbox.integration.test.ts` (two connections, needs `SUPABASE_TEST_DB_URL`), `server/__tests__/outboxActions.test.ts`, `server/__tests__/messageDispatcher.test.ts`, `utils/__tests__/messageText.test.ts`, `utils/__tests__/workerContactValidation.test.ts`, `components/__tests__/MessagesToSend.test.tsx`.

## What makes a message

| Event (any writer: proxy, SQL function, dashboard) | Message |
|---|---|
| Shifts become Published (one shift, a week publish, a shift added as Published) | One message per person per ISO week: `shift_published` (one shift) or `week_published` (several). It always lists exactly the person's Published, not yet told shifts of that week, from yesterday (UTC) on. |
| The same publish again, a retry, a no-op update | Nothing new: the message's `dedupe_key` (md5 of each shift's id, date, template, times, location and `published_at`) is unchanged, so the row is kept. |
| A shift joins or leaves a week whose message is still queued | The queued message is cancelled and the matching one is queued (one live message per person per week). |
| A shift the person was told about moves (date, template, location) | `shift_changed` with `from` (what they were told) and the new shift. Moved twice before sending: the change message is replaced, `from` stays the original. Moved back to what they were told: the change message is cancelled and the shift is marked told again. |
| A told shift is unpublished, removed, or given to someone else | `shift_cancelled` to the person who was told. |
| A shift not yet told is unpublished or removed | Its queued publish message is reconciled (cancelled or reduced); no cancellation is sent. |
| The person is archived (former staff) | Their queued and failed messages are cancelled. |
| The manager writes a note on a shift | `note` (`enqueue_note`), idempotent by the client id. |

Sending a message (`mark_outbox_sent`) sets `status = sent`, stores the exact text that was sent in `body`, and sets `roster.notified = true` on every shift of `roster_ids` that is still the shift the message described, in one transaction. "Told in person" does the same with `sent_via = in_person` and no text. This replaces "Mark as told" wherever the outbox exists.

## State machine

```mermaid
stateDiagram-v2
  [*] --> queued: roster trigger or enqueue_note (same transaction as the change)
  queued --> sent: mark_outbox_sent (wa.me confirmed, or told in person) / complete_outbox ok
  queued --> cancelled: shift changed again before sending, person archived, note dismissed
  queued --> sending: claim_outbox (automatic channels only, lease)
  sending --> sent: complete_outbox ok
  sending --> queued: complete_outbox retryable, attempts < max (backoff)
  sending --> failed: complete_outbox not retryable, or attempts = max
  sending --> sending: lease expired, claimed again (attempts + 1)
  failed --> queued: retried (allowed by the guard; nothing calls it yet)
  failed --> sent: mark_outbox_sent (the manager sent it by hand)
  failed --> cancelled: superseded or dismissed
  sent --> [*]
  cancelled --> [*]
```

The moves are enforced for every writer by the trigger `message_outbox_guard`. A sent or cancelled row never changes. `payload`, `kind`, `worker_id`, `roster_ids`, `week_start` and `dedupe_key` never change after insert. `CHECK ((status = 'sent') = (sent_at is not null))`. A `whatsapp_link` row is never claimed: `claim_outbox` accepts only `whatsapp_api` and `email`.

Backoff after a retryable failure: `30 s × 2^(attempts − 1)`, capped at 6 h, plus up to 20 % jitter. Default `max_attempts` is 8.

## Dependencies

```mermaid
flowchart LR
  subgraph DB[Postgres]
    W[(workers.phone / email)]
    R[(roster)]
    O[(message_outbox)]
    SM[(shift_messages, read-only)]
    T1[[roster_outbox_insert/update/delete]]
    T2[[workers_outbox_archive]]
    G[[message_outbox_guard]]
    F1[mark_outbox_sent]
    F2[dismiss_outbox_message]
    F3[enqueue_note]
    F4[claim_outbox]
    F5[complete_outbox]
    R --> T1 --> O
    W --> T2 --> O
    O --> G
    F1 --> O
    F1 --> R
    F2 --> O
    F3 --> O
    F4 --> O
    F5 --> O
    SM -. copied once .-> O
  end
  subgraph Server
    P[secure-proxy: listOutbox, confirmMessageSent, dismissMessage, sendShiftMessage, listShiftMessages]
    A[server/messaging/outboxActions.ts]
    D[server/messaging/dispatcher.ts]
    PR[server/messaging/providers.ts]
    P --> A --> F1 & F2 & F3
    A --> O
    D --> F4 & F5
    D --> PR
  end
  subgraph Client
    S[services/rosterService.ts: fetchPendingMessages, confirmMessageSent, dismissMessage, saveShiftMessage]
    H[hooks/useMessageOutbox.ts]
    MT[utils/messageText.ts]
    CV[utils/workerContactValidation.ts]
    C1[components/scheduler/MessagesToSend.tsx]
    C2[components/scheduler/RosterSection.tsx]
    C3[components/scheduler/WorkerContactFields.tsx]
    S --> P
    H --> S
    C1 --> H
    C1 --> MT
    C1 --> CV
    C2 --> C1
    C3 --> CV
  end
  D --> MT
  A --> CV
```

## Types of the new functions

### Database (all `SECURITY DEFINER`, `search_path = ''`, service role only)

| Function | Input | Output | Errors |
|---|---|---|---|
| `mark_outbox_sent` | `p_account_id text, p_id uuid, p_body text, p_via text` (`whatsapp_link` needs `p_body` 1–4096 chars; `in_person` stores none) | the `message_outbox` row; a row already sent is returned unchanged | `P0002` not this account's message; `55000` replaced (cancelled) meanwhile, or being sent by a dispatcher; `22023` bad via / body |
| `dismiss_outbox_message` | `p_account_id text, p_id uuid` | the cancelled row | `P0002`; `22023` not a note; `55000` already sent |
| `enqueue_note` | `p_account_id text, p_id uuid, p_roster_id uuid, p_text text` (1–1000 chars) | the row (the same row again for the same id and content) | `P0002` unknown shift; `23505` the id was used with other content |
| `claim_outbox` | `p_channels text[]` (⊆ `whatsapp_api`, `email`), `p_limit int` 1–100, `p_lease_seconds int` 10–3600 (default 120) | `setof message_outbox`, now `sending`, `attempts + 1` | `22023` |
| `complete_outbox` | `p_id uuid, p_ok bool, p_error text, p_body text, p_provider_message_id text, p_retryable bool, p_max_attempts int` | the row: `sent`, `queued` (backoff) or `failed` | `P0002`; `55000` not `sending` |

Private helpers: `outbox_shift_json(id, date, template_id, location) → jsonb`, `outbox_lock(account) → void`, `outbox_reconcile_week(account, worker, week) → void`, `outbox_told_version(account, roster) → jsonb`, `outbox_enqueue_told(...) → void`, `outbox_mark_told(message) → void`, `outbox_lock_message(account, id) → message_outbox`.

### Server

| Function | Input | Output |
|---|---|---|
| `listOutbox(client, ctx, p)` | `{ fromWeek: 'YYYY-MM-DD' }` (queued / sending / failed from that week) or `{ weekStart }` (every status except cancelled) | `{ status: 200, body: { available, messages: OutboxMessage[], hasMore } }`; `available: false` before the migration; 400 on bad input |
| `confirmMessageSent(client, ctx, p)` | `{ id: uuid, via: 'whatsapp_link' \| 'in_person', body?: string }` | 200 `{ success, message }`; 400 / 404 / 409 `MESSAGE_REPLACED` / 503 / 500 |
| `dismissMessage(client, ctx, id)` | uuid | 200 `{ success }`; 400 for a shift message |
| `sendShiftMessage(client, ctx, p)` | `{ id: shiftId, body, messageId? }` | 200 `{ success, message }` (old `shift_messages` shape) |
| `listShiftMessages(client, ctx, id)` | shift uuid | 200 `{ messages }` (the shift's notes, old shape) |
| `providerRegistry(env?, fetch?)` | server env | `Provider[]`: `whatsapp_link` always; `whatsapp_api` with `WHATSAPP_API_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE_NAME`; `email` with `EMAIL_API_KEY`, `EMAIL_FROM` |
| `Provider.send(request)` | `{ idempotencyKey, to: { name, phone, email }, text, subject, langCode }` | `{ ok: true, providerMessageId? } \| { ok: false, error, retryable }` (429 / 5xx / network retryable) |
| `dispatchOutbox(client, providers, options?)` | `{ limit?, leaseSeconds?, maxAttempts?, langCode? }` | `{ claimed, sent, retrying, failed, errors }` |
| `completeArgs(id, text, outcome, maxAttempts)` | | the `complete_outbox` arguments |
| `templateParameter(text)` | message text | one line (Cloud API template parameters allow no new line or tab) |

### Client

| Function | Input | Output |
|---|---|---|
| `normalizePhone(input, defaultCountry = 'PE')` | as typed (`987 654 321`, `0051…`, `+52 55…`, a spreadsheet number without `+`) | `{ ok: true, value: E.164 \| null } \| { ok: false, code: 'PHONE_INVALID' \| 'PHONE_LENGTH' }` |
| `normalizeEmail(input)` | as typed | `{ ok: true, value \| null } \| { ok: false, code: 'EMAIL_INVALID' }` |
| `validateWorkerContact(raw)` | `{ phone?, email? }` from a request | values or an English error (proxy) |
| `whatsAppChatLink(phoneE164, text)` | | `https://wa.me/<digits>?text=<encoded>` |
| `buildMessageText({ kind, payload, weekStart, workerName, t, langCode })` | | the message text, greeting by first name |
| `payloadShifts(payload)` / `translatorFor(locale)` | | shifts in date order, malformed entries dropped / a `t()` over a locale object |
| `fetchPendingMessages(fromWeek)` | `YYYY-MM-DD` | `{ ok: true, available, truncated, messages } \| { ok: false, error }` |
| `confirmMessageSent(id, via, text?)` / `dismissMessage(id)` | | `{ success, message? } \| { success: false, error }` |
| `useMessageOutbox(fromWeek, rosterSignature)` | the first week shown, a string that changes when the roster changes | `{ messages, available, loaded, error, truncated, reload, confirmSent, dismiss }`; optimistic removal, put back and reloaded on a refused save |
| `useOutboxSender(outbox, onSent?)` | | `{ opened, notice, open, confirm, dismiss, cancel }` |
| `useRosterMessages(shifts, workers, fromWeek, onSent?)` | | `{ outbox, sender, workersById, messageForShift }` |
| `messageInWeek(message, weekStart)` | | whether any of its shifts (or `from`) falls in that Sunday-to-Saturday week |
| `readWorkerExtras(form, today)` / `readTeamRow(cells, row, t)` | worker form / one CSV row | values, or a translated error |

## Effects on other modules

- **Publish paths.** `set_roster_status()` (week), `updateShiftStatus`, `upsertRosterShift`, `addRosterShifts` / `apply_auto_assign` and `remove_worker()` all write `roster`, so the triggers cover them with no change to their code. A publish and its message commit or roll back together. One statement of 40 shifts makes one message per person.
- **`roster.notified`.** It now means "a message about this shift was sent or the manager said they told the person". `mark_outbox_sent` sets it. The proxy's `markShiftNotified` stays for servers without the migration and for rows with no message. The row shows it only when the shift has no message. Moving a told shift clears it (as before, CHG-109) and now also queues a change message.
- **Roster step.** Each Published shift with a message gets "Send on WhatsApp", or "Add a phone" when the person has none. "Messages to send (N)" lists the week's messages, says they are written in the app language, and counts messages in other weeks. "Did you send it?" is asked after the link opens; nothing is recorded until "Yes, sent" or "Told in person".
- **Home.** Not changed. Its "this week" numbers do not read `notified`.
- **weekShare.** Not changed. "Share week" still shares the whole published week as one text (a group post). The outbox writes per-person messages and reuses `dayLabel` from it.
- **Team step and CSV.** Phone and email fields on the worker form. The CSV is `name,role,skills,phone,email`, and files with only three columns still import. A bad phone or email names the row. The export writes both columns.
- **Shift notes (`shift_messages`).** Notes are outbox rows of kind `note`. `sendShiftMessage` / `listShiftMessages` keep their request and answer shapes, so `ShiftMessagesPanel` works unchanged apart from the status names. Pending rows were copied once. The table is no longer written and is kept for a rollback. A later migration drops it.
- **Former staff.** Archiving cancels the person's open messages. Restoring does not bring them back.
- **Staff requests (CHG-111 fixes, migration `20261130000120`).** An approved swap moves `roster.worker_id`, so the triggers queue `shift_cancelled` for the person who was told and a publish message for the taker; a time off approved with "remove" deletes only shifts from today on without clock-ins, and a told one among them gets `shift_cancelled`; removing a person first closes their open swaps, claims and time-off requests (`private.close_worker_requests`), then deletes their upcoming shifts through the same triggers. No outbox code changed; covered by `supabase/tests/database/chg111_fixes.test.sql`.
- **Permissions.** `confirmMessageSent` and `dismissMessage` are manager-only scheduling writes, and `listOutbox` is a member read (`memberPermissions.test.ts`).

## Trade-offs

- **Language.** A wa.me message is written in the manager's app language at send time, and the UI says so. There is no per-person language yet. Automatic messages default to Spanish (`DispatchOptions.langCode`).
- **Rendering at send time.** The text is rendered when sent, from the payload snapshot, and the exact text is stored in `body`. Rejected: a text written by the database, which would put the translations in SQL.
- **wa.me cannot confirm delivery.** A person says "yes, sent". A wrong "yes" marks the shift told. A real confirmation needs the Cloud API and its webhooks.
- **Cloud API and duplicates.** The Cloud API has no idempotency key. The row id goes as `biz_opaque_callback_data` for correlation, so a retry after a lost answer can deliver twice. Resend takes the row id as `Idempotency-Key`. The provider request shapes were written from memory and not run against the real services.
- **No dispatcher caller yet.** No cron or route calls `dispatchOutbox`, and every row is queued as `whatsapp_link`. Turning on an automatic channel needs a per-account channel choice, a scheduled caller and the provider's keys. Without keys, `providerRegistry` leaves them off.
- **Phone validation.** A small validator checks E.164 shape plus national lengths for PE, MX, CO, CL, AR, BR, ES and US; other countries get the E.164 shape only. Rejected for now: libphonenumber-js (about 80 kB in the bundle), because a person sees the number in WhatsApp before sending. It is recommended on the server before an automatic provider is turned on.
- **Who can see contacts.** Phones and emails are visible to members, like the rest of `listWorkers`.
- **What does not queue a message.** A template time edit does not queue change messages; the shift's message keeps the old times until it changes again. Shifts before yesterday (UTC) are not messaged.
- **Cancel then republish.** A queued cancellation followed by republishing the same shift can send both (a cancellation, then a new shift). It is correct, but noisy.
- **Weeks in two calendars.** The database groups by ISO week (Monday). The roster step's week starts on Sunday, so the list filters by shift dates, not by `week_start`.
- **Locks.** The lock order is roster rows, then `pg_advisory_xact_lock('outbox:' || account)`, then outbox rows. It serialises message writes per account, which is cheap at this size and keeps one version of each message. Every staff-request function that writes the roster takes `roster:<account>` and `staff_requests:<account>` before any row (CHG-111 fix), so the outbox lock stays the last one taken; a deadlock that still happens (40P01) answers 409 `RETRY_CONFLICT`.
