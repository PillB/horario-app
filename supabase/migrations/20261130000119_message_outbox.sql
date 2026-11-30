-- =============================================================================
-- Message outbox: messages to staff, written in the same transaction as the
-- schedule change (CHG-111)
--
-- Before: "Mark as told" set roster.notified and nothing was sent; notes went
-- to shift_messages as `pending` and nothing ever delivered them. Now every
-- message a person should get is a row of message_outbox, written by triggers
-- on roster in the transaction that changes the shift (the transactional
-- outbox pattern), so a publish can never be saved without its message, nor a
-- message without its publish.
--
-- 1. workers.phone (E.164, '+' and 7 to 15 digits) and workers.email, both
--    optional; the proxy and the client check them with the same rules
--    (utils/workerContactValidation.ts).
--
-- 2. message_outbox. One row per message to one person:
--      kind     shift_published (one shift) | week_published (several shifts
--               of one ISO week) | shift_changed (a shift the person was told
--               about moved) | shift_cancelled (a shift the person was told
--               about was unpublished, removed or given to someone else) | note
--      channel  whatsapp_link (the manager opens a wa.me link and confirms)
--               | whatsapp_api | email (automatic providers, server/messaging/)
--      status   queued → sending → sent | failed, or cancelled; see the
--               guard below for the allowed moves.
--    `payload` is the snapshot of the event (the shifts as they were when the
--    row was written: date, template name and times, location name; `from`
--    for a change; `text` for a note). The text is rendered from it when the
--    message is sent, in the sender's language, and `body` keeps the exact text
--    that was sent. `roster_ids` lists every shift the message covers; sending
--    it marks those shifts as told (roster.notified) if they are still the
--    same shift. `dedupe_key` is unique among rows that are not cancelled.
--
-- 3. Triggers on roster (statement level, with transition tables, so one week
--    publish of 40 shifts makes one message per person, not 40):
--    * reconcile: for every (person, ISO week) a statement touched, the queued
--      "published" message is exactly the person's Published, not yet told
--      shifts of that week (today in UTC minus one day onwards, people on the
--      team only, shifts with a pending "changed" message left out). A
--      message that no longer matches is cancelled and the matching one is
--      inserted, or kept when it is already there (same key), so a retry or a
--      no-op update queues nothing twice. The key includes published_at, so a
--      shift unpublished and published again is a new message.
--    * told shifts: when a shift the person was told about (notified, or with
--      a pending "changed" message) moves, a shift_changed message is queued
--      with what they were told (`from`) and the new shift; when it is
--      unpublished, deleted or moved to another person, a shift_cancelled
--      message goes to the person who was told.
--    The triggers take the account's outbox lock after the row locks, the
--    order every function below keeps (roster rows, then the outbox lock, then
--    outbox rows), so two writers cannot queue two versions of one message.
--
-- 4. Functions (service role only):
--    mark_outbox_sent(account, id, body, via)   the manager sent it (wa.me) or
--        told the person another way: sent + roster.notified in one transaction.
--    dismiss_outbox_message(account, id)        a note the manager will not send.
--    enqueue_note(account, id, roster_id, text) a note for the person of a shift.
--    claim_outbox(channels, limit, lease)       an automatic dispatcher takes
--        due rows (FOR UPDATE SKIP LOCKED; an expired lease is taken again).
--    complete_outbox(id, ok, error, body, provider id, retryable, max attempts)
--        sent, or queued again with exponential backoff, or failed.
--
-- 5. shift_messages: its pending notes are copied into the outbox as notes
--    (queued when the shift is today or later, cancelled otherwise). The table
--    stays for a rollback and is no longer written; a later migration drops it.
--
-- Idempotent: safe to re-run.
-- =============================================================================

-- ── 1. Contact on workers ────────────────────────────────────────────────────

alter table public.workers add column if not exists phone text;
alter table public.workers add column if not exists email text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'workers_phone_e164') then
    alter table public.workers add constraint workers_phone_e164
      check (phone is null or phone ~ '^\+[1-9][0-9]{6,14}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'workers_email_shape') then
    alter table public.workers add constraint workers_email_shape
      check (email is null or (char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'));
  end if;
end $$;

-- ── 2. The outbox ────────────────────────────────────────────────────────────

create table if not exists public.message_outbox (
  id                  uuid        primary key default gen_random_uuid(),
  account_id          text        not null check (account_id <> ''),
  kind                text        not null
                                    check (kind in ('shift_published', 'week_published', 'shift_changed', 'shift_cancelled', 'note')),
  worker_id           uuid        not null references public.workers (id) on delete cascade,
  roster_id           uuid        references public.roster (id) on delete set null,
  roster_ids          uuid[]      not null default '{}',
  week_start          date        not null check (extract(isodow from week_start) = 1),
  channel             text        not null default 'whatsapp_link'
                                    check (channel in ('whatsapp_link', 'whatsapp_api', 'email')),
  payload             jsonb       not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  body                text        check (body is null or char_length(body) between 1 and 4096),
  status              text        not null default 'queued'
                                    check (status in ('queued', 'sending', 'sent', 'failed', 'cancelled')),
  attempts            integer     not null default 0 check (attempts >= 0),
  last_error          text        check (last_error is null or char_length(last_error) <= 500),
  next_attempt_at     timestamptz not null default now(),
  sent_via            text        check (sent_via is null or sent_via in ('whatsapp_link', 'whatsapp_api', 'email', 'in_person')),
  provider_message_id text        check (provider_message_id is null or char_length(provider_message_id) <= 200),
  dedupe_key          text        not null check (char_length(dedupe_key) between 1 and 300),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  sent_at             timestamptz,
  constraint message_outbox_sent_at check ((status = 'sent') = (sent_at is not null))
);

-- "Do not queue it twice": one live row per key; a cancelled row frees its key.
create unique index if not exists message_outbox_dedupe_key
  on public.message_outbox (account_id, dedupe_key) where status <> 'cancelled';
create index if not exists message_outbox_due_idx
  on public.message_outbox (channel, next_attempt_at) where status in ('queued', 'sending');
create index if not exists message_outbox_account_week_idx
  on public.message_outbox (account_id, week_start);
create index if not exists message_outbox_worker_week_idx
  on public.message_outbox (worker_id, week_start) where status in ('queued', 'sending', 'failed');
create index if not exists message_outbox_roster_ids_idx
  on public.message_outbox using gin (roster_ids);
create index if not exists message_outbox_roster_id_idx
  on public.message_outbox (roster_id);

alter table public.message_outbox enable row level security;
revoke all on public.message_outbox from anon;
revoke insert, update, delete, truncate on public.message_outbox from authenticated;
grant select on public.message_outbox to authenticated;
grant select, insert, update, delete on public.message_outbox to service_role;

drop policy if exists "Tenant reads own rows" on public.message_outbox;
create policy "Tenant reads own rows" on public.message_outbox
  for select to authenticated
  using (account_id = (select private.current_account_id()));

drop trigger if exists message_outbox_updated_at on public.message_outbox;
create trigger message_outbox_updated_at
  before update on public.message_outbox
  for each row execute function public.set_updated_at();

comment on table public.message_outbox is
  'Messages to staff (CHG-111). Written in the transaction of the roster change by triggers, '
  'sent by the manager (whatsapp_link) or a dispatcher (server/messaging/). See docs/architecture/features/message-outbox.md.';

-- The state machine: which status may follow which. What a message is about never changes.
create or replace function private.message_outbox_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.account_id is distinct from old.account_id or new.kind is distinct from old.kind
     or new.worker_id is distinct from old.worker_id or new.dedupe_key is distinct from old.dedupe_key
     or new.payload is distinct from old.payload or new.roster_ids is distinct from old.roster_ids
     or new.week_start is distinct from old.week_start or new.channel is distinct from old.channel then
    raise exception 'message_outbox: what a message is about cannot change' using errcode = '23514';
  end if;
  if new.status <> old.status and not (
       (old.status = 'queued' and new.status in ('sending', 'sent', 'cancelled'))
    or (old.status = 'sending' and new.status in ('queued', 'sent', 'failed'))
    or (old.status = 'failed' and new.status in ('queued', 'sent', 'cancelled'))
  ) then
    raise exception 'message_outbox: status cannot go from % to %', old.status, new.status using errcode = '23514';
  end if;
  return new;
end $$;

revoke all on function private.message_outbox_guard() from public;
drop trigger if exists message_outbox_guard on public.message_outbox;
create trigger message_outbox_guard
  before update on public.message_outbox
  for each row execute function private.message_outbox_guard();

-- ── 3. Snapshots, reconcile and the roster triggers ──────────────────────────

-- One shift as the message names it. Reads the template and the location now.
create or replace function private.outbox_shift_json(p_id uuid, p_date date, p_template_id uuid, p_location text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_id,
    'date', to_char(p_date, 'YYYY-MM-DD'),
    'templateId', p_template_id,
    'templateName', coalesce(t.name, ''),
    'start', coalesce(t.start_time, ''),
    'end', coalesce(t.end_time, ''),
    'locationName', coalesce(l.name, case when coalesce(p_location, '') ~* '^[0-9a-f-]{36}$' then '' else coalesce(p_location, '') end)
  )
  from (select 1) one
  left join public.shift_templates t on t.id = p_template_id
  left join public.locations l on l.id::text = p_location
$$;

revoke all on function private.outbox_shift_json(uuid, date, uuid, text) from public;

create or replace function private.outbox_lock(p_account_id text)
returns void
language sql
set search_path = ''
as $$ select pg_advisory_xact_lock(hashtextextended('outbox:' || p_account_id, 0)) $$;

revoke all on function private.outbox_lock(text) from public;

/*
 * The queued "published" message of one person and ISO week is made to match
 * the roster: the person's Published shifts of that week not yet told. Kept when
 * it already matches (same key), else cancelled and replaced.
 */
create or replace function private.outbox_reconcile_week(p_account_id text, p_worker_id uuid, p_week date)
returns void
language plpgsql
set search_path = ''
as $$
declare
  items jsonb;
  ids uuid[];
  fingerprint text;
  wanted_key text;
begin
  select coalesce(jsonb_agg(private.outbox_shift_json(r.id, r.date, r.template_id, r.location) order by r.date, t.start_time, r.id), '[]'::jsonb),
         coalesce(array_agg(r.id order by r.date, t.start_time, r.id), '{}'),
         md5(string_agg(concat_ws('|', r.id, r.date, r.template_id, t.start_time, t.end_time, r.location, r.published_at), ',' order by r.id))
    into items, ids, fingerprint
    from public.roster r
    join public.shift_templates t on t.id = r.template_id
    join public.workers w on w.id = r.worker_id
   where r.account_id = p_account_id
     and r.worker_id = p_worker_id
     and r.status = 'Published'
     and not r.notified
     and r.date between p_week and p_week + 6
     and r.date >= (now() at time zone 'utc')::date - 1
     and w.archived_at is null
     and not exists (
       select 1 from public.message_outbox c
        where c.account_id = p_account_id and c.kind = 'shift_changed'
          and c.status in ('queued', 'sending', 'failed') and r.id = any (c.roster_ids));

  wanted_key := case when cardinality(ids) > 0 then concat('publish:', p_worker_id, ':', p_week, ':', fingerprint) end;

  update public.message_outbox m
     set status = 'cancelled'
   where m.account_id = p_account_id and m.worker_id = p_worker_id and m.week_start = p_week
     and m.kind in ('shift_published', 'week_published')
     and m.status in ('queued', 'failed')
     and m.dedupe_key is distinct from wanted_key;

  if wanted_key is null then
    return;
  end if;

  insert into public.message_outbox (account_id, kind, worker_id, roster_id, roster_ids, week_start, payload, dedupe_key)
  values (
    p_account_id,
    case when cardinality(ids) = 1 then 'shift_published' else 'week_published' end,
    p_worker_id,
    case when cardinality(ids) = 1 then ids[1] end,
    ids,
    p_week,
    jsonb_build_object('shifts', items),
    wanted_key)
  on conflict (account_id, dedupe_key) where status <> 'cancelled' do nothing;
end $$;

revoke all on function private.outbox_reconcile_week(text, uuid, date) from public;

/*
 * What the person was told about this shift, or null when they were told
 * nothing: the `from` of a pending "changed" message (which is cancelled here,
 * a newer one replaces it), else the shift as it was when it was told.
 */
create or replace function private.outbox_told_version(p_account_id text, p_old public.roster)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  pending jsonb;
begin
  -- The oldest pending change holds what was told first.
  with gone as (
    update public.message_outbox c
       set status = 'cancelled'
     where c.account_id = p_account_id and c.kind = 'shift_changed'
       and c.status in ('queued', 'failed') and p_old.id = any (c.roster_ids)
    returning c.payload -> 'from' as told, c.created_at)
  select g.told into pending from gone g order by g.created_at limit 1;
  if pending is not null then
    return pending;
  end if;
  if p_old.status = 'Published' and p_old.notified then
    return private.outbox_shift_json(p_old.id, p_old.date, p_old.template_id, p_old.location);
  end if;
  return null;
end $$;

revoke all on function private.outbox_told_version(text, public.roster) from public;

create or replace function private.outbox_enqueue_told(
  p_kind text, p_account_id text, p_worker_id uuid, p_roster_id uuid, p_told jsonb, p_now jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  shift_date date := ((coalesce(p_now, p_told)) ->> 'date')::date;
begin
  -- A person who left gets no message about the shifts removed with them.
  if exists (select 1 from public.workers w where w.id = p_worker_id and w.archived_at is not null) then
    return;
  end if;
  insert into public.message_outbox (account_id, kind, worker_id, roster_id, roster_ids, week_start, payload, dedupe_key)
  values (
    p_account_id, p_kind, p_worker_id,
    case when p_kind = 'shift_changed' then p_roster_id end,
    case when p_kind = 'shift_changed' then array[p_roster_id] else '{}'::uuid[] end,
    date_trunc('week', shift_date)::date,
    case when p_kind = 'shift_changed'
      then jsonb_build_object('from', p_told, 'shifts', jsonb_build_array(p_now))
      else jsonb_build_object('shifts', jsonb_build_array(p_told)) end,
    concat(p_kind, ':', p_roster_id, ':', p_worker_id, ':', md5(concat(p_told::text, '>', coalesce(p_now::text, '')))))
  on conflict (account_id, dedupe_key) where status <> 'cancelled' do nothing;
end $$;

revoke all on function private.outbox_enqueue_told(text, text, uuid, uuid, jsonb, jsonb) from public;

-- Runs as its owner: the roles that write the roster have no access to schema private.
create or replace function private.roster_outbox_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  pair record;
begin
  for pair in select distinct n.account_id from new_rows n where n.status = 'Published' order by 1 loop
    perform private.outbox_lock(pair.account_id);
  end loop;
  for pair in
    select distinct n.account_id, n.worker_id, date_trunc('week', n.date)::date as week
      from new_rows n where n.status = 'Published' order by 1, 2, 3
  loop
    perform private.outbox_reconcile_week(pair.account_id, pair.worker_id, pair.week);
  end loop;
  return null;
end $$;

create or replace function private.roster_outbox_after_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  pair record;
  old_row public.roster;
  new_row public.roster;
  told jsonb;
  now_shift jsonb;
  restored uuid[] := '{}';
begin
  for pair in
    select distinct account_id from (
      select o.account_id from old_rows o where o.status = 'Published'
      union select n.account_id from new_rows n where n.status = 'Published') a order by 1
  loop
    perform private.outbox_lock(pair.account_id);
  end loop;

  -- Shifts that moved, changed person or were unpublished: tell whoever was told.
  for old_row in
    select o.* from old_rows o join new_rows n on n.id = o.id
     where o.status = 'Published'
       and (n.status <> 'Published' or n.date <> o.date or n.worker_id <> o.worker_id
            or n.template_id <> o.template_id or n.location <> o.location)
     order by o.id
  loop
    select n.* into new_row from new_rows n where n.id = old_row.id;
    told := private.outbox_told_version(old_row.account_id, old_row);
    continue when told is null;
    now_shift := private.outbox_shift_json(new_row.id, new_row.date, new_row.template_id, new_row.location);
    if new_row.status = 'Published' and new_row.worker_id = old_row.worker_id then
      if (now_shift - 'id') = (told - 'id') then
        -- Moved back to what the person was told: nothing to send, and it is told again.
        restored := restored || new_row.id;
        continue;
      end if;
      perform private.outbox_enqueue_told('shift_changed', old_row.account_id, new_row.worker_id, new_row.id, told, now_shift);
    else
      perform private.outbox_enqueue_told('shift_cancelled', old_row.account_id, old_row.worker_id, old_row.id, told, null);
    end if;
  end loop;

  if cardinality(restored) > 0 then
    update public.roster r set notified = true where r.id = any (restored) and r.status = 'Published' and not r.notified;
  end if;

  for pair in
    select distinct account_id, worker_id, week from (
      select o.account_id, o.worker_id, date_trunc('week', o.date)::date as week from old_rows o where o.status = 'Published'
      union
      select n.account_id, n.worker_id, date_trunc('week', n.date)::date from new_rows n where n.status = 'Published') a
     order by 1, 2, 3
  loop
    perform private.outbox_reconcile_week(pair.account_id, pair.worker_id, pair.week);
  end loop;
  return null;
end $$;

create or replace function private.roster_outbox_after_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  pair record;
  old_row public.roster;
  told jsonb;
begin
  for pair in select distinct o.account_id from old_rows o where o.status = 'Published' order by 1 loop
    perform private.outbox_lock(pair.account_id);
  end loop;
  for old_row in select o.* from old_rows o where o.status = 'Published' order by o.id loop
    told := private.outbox_told_version(old_row.account_id, old_row);
    continue when told is null;
    perform private.outbox_enqueue_told('shift_cancelled', old_row.account_id, old_row.worker_id, old_row.id, told, null);
  end loop;
  for pair in
    select distinct o.account_id, o.worker_id, date_trunc('week', o.date)::date as week
      from old_rows o where o.status = 'Published' order by 1, 2, 3
  loop
    perform private.outbox_reconcile_week(pair.account_id, pair.worker_id, pair.week);
  end loop;
  return null;
end $$;

revoke all on function private.roster_outbox_after_insert() from public, anon, authenticated;
revoke all on function private.roster_outbox_after_update() from public, anon, authenticated;
revoke all on function private.roster_outbox_after_delete() from public, anon, authenticated;

-- Transition tables need one event per trigger.
drop trigger if exists roster_outbox_insert on public.roster;
create trigger roster_outbox_insert
  after insert on public.roster
  referencing new table as new_rows
  for each statement execute function private.roster_outbox_after_insert();

drop trigger if exists roster_outbox_update on public.roster;
create trigger roster_outbox_update
  after update on public.roster
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.roster_outbox_after_update();

drop trigger if exists roster_outbox_delete on public.roster;
create trigger roster_outbox_delete
  after delete on public.roster
  referencing old table as old_rows
  for each statement execute function private.roster_outbox_after_delete();

-- Removing a person who worked (former staff, CHG-110) ends what was waiting to be sent to them.
create or replace function private.workers_outbox_archive()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.outbox_lock(new.account_id);
  update public.message_outbox m
     set status = 'cancelled'
   where m.worker_id = new.id and m.status in ('queued', 'failed');
  return null;
end $$;

revoke all on function private.workers_outbox_archive() from public, anon, authenticated;

drop trigger if exists workers_outbox_archive on public.workers;
create trigger workers_outbox_archive
  after update of archived_at on public.workers
  for each row when (old.archived_at is null and new.archived_at is not null)
  execute function private.workers_outbox_archive();

-- ── 4. Sending ───────────────────────────────────────────────────────────────

/* Marks the shifts a sent message names as told, when they are still those shifts. */
create or replace function private.outbox_mark_told(p_message public.message_outbox)
returns void
language sql
set search_path = ''
as $$
  update public.roster r
     set notified = true
    from jsonb_array_elements(coalesce(p_message.payload -> 'shifts', '[]'::jsonb)) s
   where p_message.kind in ('shift_published', 'week_published', 'shift_changed')
     and r.account_id = p_message.account_id
     and r.id = (s ->> 'id')::uuid
     and r.id = any (p_message.roster_ids)
     and r.worker_id = p_message.worker_id
     and r.status = 'Published'
     and r.date = (s ->> 'date')::date
     and r.template_id = (s ->> 'templateId')::uuid
     and not r.notified
$$;

revoke all on function private.outbox_mark_told(public.message_outbox) from public;

/* Locks, in the order every writer keeps: roster rows, the outbox lock, the message row. */
create or replace function private.outbox_lock_message(p_account_id text, p_id uuid)
returns public.message_outbox
language plpgsql
set search_path = ''
as $$
declare
  ids uuid[];
  m public.message_outbox;
begin
  select o.roster_ids into ids from public.message_outbox o where o.id = p_id and o.account_id = p_account_id;
  if not found then
    raise exception 'message_outbox: no such message' using errcode = 'P0002';
  end if;
  perform 1 from public.roster r where r.account_id = p_account_id and r.id = any (ids) order by r.id for update;
  perform private.outbox_lock(p_account_id);
  select * into m from public.message_outbox o where o.id = p_id and o.account_id = p_account_id for update;
  return m;
end $$;

revoke all on function private.outbox_lock_message(text, uuid) from public;

/*
 * The manager sent the message (wa.me link, via 'whatsapp_link') or told the
 * person another way ('in_person'). Sent, with the text, and the shifts marked
 * as told, in one transaction. A retry of a sent message returns it unchanged.
 * A message replaced meanwhile (cancelled: the shift changed) is refused
 * (55000) so the manager sends the new one.
 */
create or replace function public.mark_outbox_sent(p_account_id text, p_id uuid, p_body text, p_via text)
returns public.message_outbox
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.message_outbox;
begin
  if p_via is null or p_via not in ('whatsapp_link', 'in_person') then
    raise exception 'mark_outbox_sent: via must be whatsapp_link or in_person' using errcode = '22023';
  end if;
  if p_via = 'whatsapp_link' and (p_body is null or char_length(p_body) not between 1 and 4096) then
    raise exception 'mark_outbox_sent: the text that was sent is required' using errcode = '22023';
  end if;
  m := private.outbox_lock_message(p_account_id, p_id);
  if m.status = 'sent' then
    return m;
  end if;
  if m.status not in ('queued', 'failed') then
    raise exception 'mark_outbox_sent: this message was replaced or is being sent' using errcode = '55000';
  end if;
  update public.message_outbox o
     set status = 'sent', sent_at = now(), sent_via = p_via, last_error = null,
         body = case when p_via = 'whatsapp_link' then p_body else o.body end
   where o.id = p_id
  returning * into m;
  perform private.outbox_mark_told(m);
  return m;
end $$;

/* A note the manager decided not to send. Other kinds are sent or told in person instead. */
create or replace function public.dismiss_outbox_message(p_account_id text, p_id uuid)
returns public.message_outbox
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.message_outbox;
begin
  m := private.outbox_lock_message(p_account_id, p_id);
  if m.status = 'cancelled' then
    return m;
  end if;
  if m.kind <> 'note' then
    raise exception 'dismiss_outbox_message: only a note can be dismissed' using errcode = '22023';
  end if;
  if m.status not in ('queued', 'failed') then
    raise exception 'dismiss_outbox_message: this message was already sent' using errcode = '55000';
  end if;
  update public.message_outbox o set status = 'cancelled' where o.id = p_id returning * into m;
  return m;
end $$;

/*
 * A note for the person of one shift, with the client's id: a retry with the
 * same id and text returns the stored row; the same id with another text or
 * shift is refused (23505).
 */
create or replace function public.enqueue_note(p_account_id text, p_id uuid, p_roster_id uuid, p_text text)
returns public.message_outbox
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.roster;
  m public.message_outbox;
begin
  if p_id is null or p_text is null or char_length(btrim(p_text)) not between 1 and 1000 then
    raise exception 'enqueue_note: an id and a text of 1 to 1000 characters are required' using errcode = '22023';
  end if;
  select * into m from public.message_outbox o where o.id = p_id;
  if found then
    if m.account_id = p_account_id and m.kind = 'note' and m.roster_id is not distinct from p_roster_id
       and m.payload ->> 'text' = btrim(p_text) then
      return m;
    end if;
    raise exception 'enqueue_note: this id is already used' using errcode = '23505';
  end if;
  select * into r from public.roster x where x.id = p_roster_id and x.account_id = p_account_id;
  if not found then
    raise exception 'enqueue_note: no such shift' using errcode = 'P0002';
  end if;
  insert into public.message_outbox (id, account_id, kind, worker_id, roster_id, roster_ids, week_start, payload, dedupe_key)
  values (p_id, p_account_id, 'note', r.worker_id, r.id, '{}', date_trunc('week', r.date)::date,
          jsonb_build_object('text', btrim(p_text), 'shifts', jsonb_build_array(private.outbox_shift_json(r.id, r.date, r.template_id, r.location))),
          concat('note:', p_id))
  returning * into m;
  return m;
end $$;

/*
 * An automatic dispatcher takes up to p_limit due messages of its channels.
 * FOR UPDATE SKIP LOCKED: two dispatchers never take the same row. A taken row
 * is `sending` with a lease (next_attempt_at); if the dispatcher dies, the row
 * is due again when the lease ends. `attempts` counts every take.
 */
create or replace function public.claim_outbox(p_channels text[], p_limit integer, p_lease_seconds integer default 120)
returns setof public.message_outbox
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'claim_outbox: limit must be 1 to 100' using errcode = '22023';
  end if;
  if p_lease_seconds is null or p_lease_seconds not between 10 and 3600 then
    raise exception 'claim_outbox: lease must be 10 to 3600 seconds' using errcode = '22023';
  end if;
  if p_channels is null or not (p_channels <@ array['whatsapp_api', 'email']) then
    raise exception 'claim_outbox: only automatic channels can be claimed' using errcode = '22023';
  end if;
  return query
    with due as (
      select o.id from public.message_outbox o
       where o.channel = any (p_channels)
         and o.status in ('queued', 'sending')
         and o.next_attempt_at <= now()
       order by o.next_attempt_at, o.id
       limit p_limit
       for update skip locked)
    update public.message_outbox m
       set status = 'sending', attempts = m.attempts + 1,
           next_attempt_at = now() + make_interval(secs => p_lease_seconds)
      from due
     where m.id = due.id
    returning m.*;
end $$;

/*
 * The dispatcher's answer for one claimed message. ok → sent (and the shifts
 * told). Not ok → failed when not retryable or after p_max_attempts takes,
 * else queued again after 30 s × 2^(attempts − 1), at most 6 h, plus up to 20 %
 * jitter. A message that is not `sending` any more: sent is returned as it is
 * (another take finished it), anything else is refused (55000).
 */
create or replace function public.complete_outbox(
  p_id uuid, p_ok boolean, p_error text default null, p_body text default null,
  p_provider_message_id text default null, p_retryable boolean default true, p_max_attempts integer default 8)
returns public.message_outbox
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.message_outbox;
  account text;
  wait_seconds double precision;
begin
  select o.account_id into account from public.message_outbox o where o.id = p_id;
  if not found then
    raise exception 'complete_outbox: no such message' using errcode = 'P0002';
  end if;
  m := private.outbox_lock_message(account, p_id);
  if m.status = 'sent' then
    return m;
  end if;
  if m.status <> 'sending' then
    raise exception 'complete_outbox: the message is %, not sending', m.status using errcode = '55000';
  end if;
  if p_ok then
    update public.message_outbox o
       set status = 'sent', sent_at = now(), sent_via = o.channel, last_error = null,
           body = left(coalesce(p_body, o.body), 4096), provider_message_id = left(p_provider_message_id, 200)
     where o.id = p_id
    returning * into m;
    perform private.outbox_mark_told(m);
    return m;
  end if;
  if not coalesce(p_retryable, true) or m.attempts >= greatest(1, coalesce(p_max_attempts, 8)) then
    update public.message_outbox o
       set status = 'failed', last_error = left(coalesce(p_error, 'failed'), 500)
     where o.id = p_id
    returning * into m;
    return m;
  end if;
  wait_seconds := least(30 * power(2, greatest(m.attempts - 1, 0)), 21600) * (1 + random() * 0.2);
  update public.message_outbox o
     set status = 'queued', last_error = left(coalesce(p_error, 'failed'), 500),
         next_attempt_at = now() + make_interval(secs => wait_seconds)
   where o.id = p_id
  returning * into m;
  return m;
end $$;

revoke all on function public.mark_outbox_sent(text, uuid, text, text) from public, anon, authenticated;
revoke all on function public.dismiss_outbox_message(text, uuid) from public, anon, authenticated;
revoke all on function public.enqueue_note(text, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.claim_outbox(text[], integer, integer) from public, anon, authenticated;
revoke all on function public.complete_outbox(uuid, boolean, text, text, text, boolean, integer) from public, anon, authenticated;
grant execute on function public.mark_outbox_sent(text, uuid, text, text) to service_role;
grant execute on function public.dismiss_outbox_message(text, uuid) to service_role;
grant execute on function public.enqueue_note(text, uuid, uuid, text) to service_role;
grant execute on function public.claim_outbox(text[], integer, integer) to service_role;
grant execute on function public.complete_outbox(uuid, boolean, text, text, text, boolean, integer) to service_role;

-- ── 5. Notes stored in shift_messages move to the outbox ─────────────────────

insert into public.message_outbox (id, account_id, kind, worker_id, roster_id, roster_ids, week_start, payload, status, dedupe_key, created_at)
select sm.id, sm.account_id, 'note', sm.worker_id, sm.roster_id, '{}', date_trunc('week', r.date)::date,
       jsonb_build_object('text', sm.body, 'shifts', jsonb_build_array(private.outbox_shift_json(r.id, r.date, r.template_id, r.location))),
       case when r.date >= (now() at time zone 'utc')::date then 'queued' else 'cancelled' end,
       concat('note:', sm.id), sm.created_at
  from public.shift_messages sm
  join public.roster r on r.id = sm.roster_id and r.account_id = sm.account_id
 where sm.status = 'pending'
on conflict do nothing;

comment on table public.shift_messages is
  'Superseded by message_outbox (CHG-111): pending notes were copied there as kind note. '
  'No longer written; kept for a rollback, to be dropped by a later migration.';
