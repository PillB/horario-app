-- =============================================================================
-- Staff requests: "This is me", time-off requests, shift swaps (CHG-111)
--
-- Until now only a manager could change anything; a person on the team could
-- read the schedule but not ask for anything. This migration lets a signed-in
-- member act for themselves, with the manager deciding:
--
-- 1. Link (worker_claims, workers.user_id). A member picks their own name once
--    ("This is me"); the manager confirms or rejects. A person on the team has
--    at most one linked user, and a user at most one person per account
--    (unique index). Former staff cannot be claimed.
-- 2. Time-off requests (time_off_requests). A linked member asks for a date
--    range with a reason. The manager approves (the days off are written by
--    public.upsert_time_off in the same transaction, all or none) or declines
--    with a note. The member can cancel while it is pending. When the person
--    has shifts on those days, approving answers "needs_choice" with the shifts
--    and changes nothing until the manager says keep or remove, naming the
--    shifts they saw (optimistic check: a shift added since is a new choice).
-- 3. Swaps (shift_swap_requests). A linked member offers one of their own
--    shifts that has not started, to one coworker (who accepts or refuses) or
--    to anyone with the shift's role (the first eligible person to accept takes
--    it). The manager approves before the roster changes, as 7shifts, When I
--    Work and Deputy offer as a setting and Homebase recommends; here it is
--    always on, because rest, weekly-hour and minors rules are checked in the
--    app, not in the database. Approval moves the roster row to the taker in
--    one transaction under the roster lock, after re-checking that the shift
--    is still the requester's and unchanged (date, template, location), has
--    not started, and that the taker is on the team, has the role, has no day
--    off that date and no overlapping shift. "Told" is cleared (the taker was
--    not told) and published_at restarts (trigger roster_published_at).
--    A request whose shift started is expired when it is next touched or
--    listed (expire_shift_swaps).
--
-- Every function runs as its owner (it reads schema private), is granted to
-- the service role only, and takes the account id from the proxy, which takes
-- it from the verified session. Errors the app can explain are raised as
-- 'staff_request:<CODE>' (P0001, or P0002 for "not found"); the proxy turns
-- the code into a coded refusal (utils/serverErrors.ts).
--
-- Locks: functions that read or change the roster take the roster lock
-- (roster:<account>, the one roster_no_overlap takes) first; the others take
-- staff_requests:<account> where a rule between rows needs it. No function
-- takes the roster lock after staff_requests, so the two cannot deadlock.
-- Idempotent: safe to re-run.
-- =============================================================================

-- ── Tables ───────────────────────────────────────────────────────────────────

alter table public.workers add column if not exists user_id text check (user_id is null or char_length(user_id) between 1 and 200);

comment on column public.workers.user_id is
  'The signed-in user (Clerk user id) who is this person, set when a manager confirms their claim (CHG-111).';

create unique index if not exists workers_account_user_key
  on public.workers (account_id, user_id) where user_id is not null;

create table if not exists public.worker_claims (
  id          uuid        primary key default gen_random_uuid(),
  account_id  text        not null,
  worker_id   uuid        not null references public.workers (id) on delete cascade,
  user_id     text        not null check (char_length(user_id) between 1 and 200),
  status      text        not null default 'pending'
                check (status in ('pending', 'confirmed', 'rejected', 'cancelled', 'revoked')),
  decided_by  text,
  decided_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- One open claim per user and account.
create unique index if not exists worker_claims_one_pending_per_user
  on public.worker_claims (account_id, user_id) where status = 'pending';
create index if not exists worker_claims_account_idx on public.worker_claims (account_id, status);

create table if not exists public.time_off_requests (
  id            uuid        primary key default gen_random_uuid(),
  account_id    text        not null,
  worker_id     uuid        not null references public.workers (id) on delete cascade,
  requested_by  text        not null,
  start_date    date        not null,
  end_date      date        not null,
  reason        text        not null default '' check (char_length(reason) <= 200),
  status        text        not null default 'pending'
                  check (status in ('pending', 'approved', 'declined', 'cancelled')),
  manager_note  text        not null default '' check (char_length(manager_note) <= 200),
  shift_action  text        check (shift_action in ('keep', 'remove')),
  decided_by    text,
  decided_at    timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint time_off_requests_range check (end_date >= start_date and end_date - start_date < 62)
);

create index if not exists time_off_requests_account_idx on public.time_off_requests (account_id, status, start_date);

create table if not exists public.shift_swap_requests (
  id                uuid        primary key default gen_random_uuid(),
  account_id        text        not null,
  roster_id         uuid        not null references public.roster (id) on delete cascade,
  from_worker_id    uuid        not null references public.workers (id) on delete cascade,
  requested_by      text        not null,
  -- null: offered to anyone with the shift's role.
  target_worker_id  uuid        references public.workers (id) on delete set null,
  taker_worker_id   uuid        references public.workers (id) on delete set null,
  taker_user_id     text,
  -- The shift as it was offered; approval refuses a shift that moved since.
  shift_date        date        not null,
  shift_template_id uuid        not null,
  shift_location    text        not null default '',
  note              text        not null default '' check (char_length(note) <= 200),
  manager_note      text        not null default '' check (char_length(manager_note) <= 200),
  status            text        not null default 'offered'
                      check (status in ('offered', 'accepted', 'approved', 'declined', 'refused', 'cancelled', 'expired')),
  -- Why it expired: the shift started, or it changed before approval.
  expired_reason    text        check (expired_reason in ('started', 'shift_changed')),
  decided_by        text,
  decided_at        timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint shift_swap_requests_taker check (status not in ('accepted', 'approved') or taker_worker_id is not null)
);

-- One open request per shift.
create unique index if not exists shift_swap_requests_one_open_per_shift
  on public.shift_swap_requests (roster_id) where status in ('offered', 'accepted');
create index if not exists shift_swap_requests_account_idx on public.shift_swap_requests (account_id, status, shift_date);

-- Tenant access as on every table (20261018000001): no anon, authenticated
-- reads its own tenant's rows, writes only through the proxy's functions.
do $$
declare t text;
begin
  foreach t in array array['worker_claims', 'time_off_requests', 'shift_swap_requests'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists "Tenant reads own rows" on public.%I', t);
    execute format(
      'create policy "Tenant reads own rows" on public.%I for select to authenticated using (account_id = (select private.current_account_id()))',
      t);
  end loop;
end $$;

-- ── Helpers ──────────────────────────────────────────────────────────────────

-- The local wall-clock time now at a roster location (roster.location holds a
-- location id), else at the account's oldest location, else UTC. The same
-- zone choice as private.business_today (20261130000115).
create or replace function private.local_now(p_account_id text, p_location text)
returns timestamp
language plpgsql
stable
set search_path = ''
as $$
declare
  zone text;
begin
  select l.time_zone into zone
  from public.locations l
  where l.account_id = p_account_id and l.id::text = p_location;
  if zone is null then
    select l.time_zone into zone
    from public.locations l
    where l.account_id = p_account_id
    order by l.created_at, l.id
    limit 1;
  end if;
  begin
    return now() at time zone coalesce(zone, 'UTC');
  exception when invalid_parameter_value then
    return now() at time zone 'UTC';
  end;
end $$;

revoke all on function private.local_now(text, text) from public, anon, authenticated;

-- Whether a roster shift has started (its template's start on its date, in its zone).
create or replace function private.shift_started(p_account_id text, p_date date, p_template_id uuid, p_location text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((select s.starts from private.roster_shift_span(p_date, p_template_id) s) <= private.local_now(p_account_id, p_location), true)
$$;

revoke all on function private.shift_started(text, date, uuid, text) from public, anon, authenticated;

-- The active person a user is in an account; raises when there is none.
create or replace function private.linked_worker(p_account_id text, p_user_id text)
returns public.workers
language plpgsql
stable
set search_path = ''
as $$
declare
  w public.workers;
begin
  select * into w from public.workers
  where account_id = p_account_id and user_id = p_user_id;
  if not found then
    raise exception 'staff_request:REQUEST_NOT_LINKED' using errcode = 'P0001';
  end if;
  if w.archived_at is not null then
    raise exception 'staff_request:REQUEST_WORKER_ARCHIVED' using errcode = 'P0001';
  end if;
  return w;
end $$;

revoke all on function private.linked_worker(text, text) from public, anon, authenticated;

-- Why a person cannot take a shift, or null. The same hard rules the roster
-- and auto-assign use: on the team, the template's role (exact match, as
-- services/shiftAssigner.ts), no stored day off on the shift's date, no shift
-- that overlaps it (the roster_no_overlap span, the same slot included).
create or replace function private.swap_taker_problem(p_shift public.roster, p_taker uuid)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  w public.workers;
  wanted_role text;
  span record;
begin
  select * into w from public.workers where id = p_taker and account_id = p_shift.account_id;
  if not found then
    return 'SWAP_TAKER_MISSING';
  end if;
  if w.archived_at is not null then
    return 'SWAP_TAKER_ARCHIVED';
  end if;
  if w.id = p_shift.worker_id then
    return 'SWAP_TAKER_SELF';
  end if;
  select t.role into wanted_role from public.shift_templates t where t.id = p_shift.template_id;
  if wanted_role is distinct from w.role then
    return 'SWAP_TAKER_ROLE';
  end if;
  if exists (select 1 from public.worker_time_off o where o.worker_id = w.id and o.date = p_shift.date) then
    return 'SWAP_TAKER_DAY_OFF';
  end if;
  select * into span from private.roster_shift_span(p_shift.date, p_shift.template_id);
  if exists (
    select 1
    from public.roster r
    cross join lateral private.roster_shift_span(r.date, r.template_id) other
    where r.account_id = p_shift.account_id
      and r.worker_id = w.id
      and r.id <> p_shift.id
      and r.date between p_shift.date - 1 and p_shift.date + 1
      and other.starts < span.ends
      and span.starts < other.ends
  ) then
    return 'SWAP_TAKER_OVERLAP';
  end if;
  return null;
end $$;

revoke all on function private.swap_taker_problem(public.roster, uuid) from public, anon, authenticated;

create or replace function private.staff_request_fail(p_code text)
returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  if p_code like '%NOT_FOUND' or p_code = 'SWAP_TAKER_MISSING' then
    raise exception 'staff_request:%', p_code using errcode = 'P0002';
  end if;
  raise exception 'staff_request:%', p_code using errcode = 'P0001';
end $$;

revoke all on function private.staff_request_fail(text) from public, anon, authenticated;

create or replace function private.require_account(p_account_id text, p_name text)
returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  if p_account_id is null or p_account_id = '' then
    raise exception '%: account is required', p_name using errcode = '22023';
  end if;
end $$;

revoke all on function private.require_account(text, text) from public, anon, authenticated;

-- ── 1. "This is me" ──────────────────────────────────────────────────────────

-- A member says which person on the team they are. A retry (same worker, still
-- pending) answers the stored claim. Returns the claim.
create or replace function public.claim_worker(p_account_id text, p_user_id text, p_id uuid, p_worker_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  w public.workers;
  open_claim public.worker_claims;
  created public.worker_claims;
begin
  perform private.require_account(p_account_id, 'claim_worker');
  if p_user_id is null or p_user_id = '' or p_id is null or p_worker_id is null then
    raise exception 'claim_worker: user, id and worker are required' using errcode = '22023';
  end if;

  -- One claim decision per account at a time.
  perform pg_advisory_xact_lock(hashtextextended('staff_requests:' || p_account_id, 0));

  if exists (select 1 from public.workers x where x.account_id = p_account_id and x.user_id = p_user_id) then
    perform private.staff_request_fail('CLAIM_ALREADY_LINKED');
  end if;

  select * into open_claim from public.worker_claims c
  where c.account_id = p_account_id and c.user_id = p_user_id and c.status = 'pending';
  if found then
    if open_claim.worker_id = p_worker_id then
      return to_jsonb(open_claim);
    end if;
    perform private.staff_request_fail('CLAIM_PENDING_OTHER');
  end if;

  select * into w from public.workers x where x.id = p_worker_id and x.account_id = p_account_id;
  if not found then
    perform private.staff_request_fail('REQUEST_NOT_FOUND');
  end if;
  if w.archived_at is not null then
    perform private.staff_request_fail('CLAIM_ARCHIVED');
  end if;
  if w.user_id is not null then
    perform private.staff_request_fail('CLAIM_TAKEN');
  end if;

  insert into public.worker_claims (id, account_id, worker_id, user_id)
  values (p_id, p_account_id, p_worker_id, p_user_id)
  returning * into created;
  return to_jsonb(created);
end $$;

-- The manager confirms (links the user to the person) or rejects a claim.
-- Confirming rejects the other pending claims on the same person.
create or replace function public.decide_worker_claim(p_account_id text, p_manager_id text, p_id uuid, p_confirm boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c public.worker_claims;
  w public.workers;
begin
  perform private.require_account(p_account_id, 'decide_worker_claim');
  if p_id is null or p_confirm is null then
    raise exception 'decide_worker_claim: id and decision are required' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('staff_requests:' || p_account_id, 0));

  select * into c from public.worker_claims x where x.id = p_id and x.account_id = p_account_id for update;
  if not found then
    perform private.staff_request_fail('REQUEST_NOT_FOUND');
  end if;
  if c.status <> 'pending' then
    -- A retry of the same decision answers the stored state.
    if (c.status = 'confirmed' and p_confirm) or (c.status = 'rejected' and not p_confirm) then
      return jsonb_build_object('claim', to_jsonb(c), 'replayed', true);
    end if;
    perform private.staff_request_fail('REQUEST_NOT_PENDING');
  end if;

  if p_confirm then
    select * into w from public.workers x where x.id = c.worker_id and x.account_id = p_account_id for update;
    if w.archived_at is not null then
      perform private.staff_request_fail('CLAIM_ARCHIVED');
    end if;
    if w.user_id is not null and w.user_id <> c.user_id then
      perform private.staff_request_fail('CLAIM_TAKEN');
    end if;
    if exists (select 1 from public.workers x where x.account_id = p_account_id and x.user_id = c.user_id and x.id <> w.id) then
      perform private.staff_request_fail('CLAIM_ALREADY_LINKED');
    end if;
    update public.workers x set user_id = c.user_id where x.id = w.id;
    update public.worker_claims x
       set status = 'rejected', decided_by = p_manager_id, decided_at = now(), updated_at = now()
     where x.account_id = p_account_id and x.worker_id = w.id and x.status = 'pending' and x.id <> c.id;
  end if;

  update public.worker_claims x
     set status = case when p_confirm then 'confirmed' else 'rejected' end,
         decided_by = p_manager_id, decided_at = now(), updated_at = now()
   where x.id = c.id
  returning * into c;
  return jsonb_build_object('claim', to_jsonb(c), 'replayed', false);
end $$;

-- The member withdraws their own pending claim.
create or replace function public.cancel_worker_claim(p_account_id text, p_user_id text, p_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c public.worker_claims;
begin
  perform private.require_account(p_account_id, 'cancel_worker_claim');
  select * into c from public.worker_claims x where x.id = p_id and x.account_id = p_account_id for update;
  if not found then
    perform private.staff_request_fail('REQUEST_NOT_FOUND');
  end if;
  if c.user_id <> p_user_id then
    perform private.staff_request_fail('REQUEST_NOT_YOURS');
  end if;
  if c.status = 'cancelled' then
    return to_jsonb(c);
  end if;
  if c.status <> 'pending' then
    perform private.staff_request_fail('REQUEST_NOT_PENDING');
  end if;
  update public.worker_claims x set status = 'cancelled', updated_at = now() where x.id = c.id returning * into c;
  return to_jsonb(c);
end $$;

-- The manager removes a link (a wrong confirmation, a shared phone). The
-- person stays on the team; their confirmed claim becomes "revoked".
create or replace function public.unlink_worker(p_account_id text, p_manager_id text, p_worker_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  w public.workers;
begin
  perform private.require_account(p_account_id, 'unlink_worker');
  perform pg_advisory_xact_lock(hashtextextended('staff_requests:' || p_account_id, 0));
  update public.workers x set user_id = null
   where x.id = p_worker_id and x.account_id = p_account_id
  returning * into w;
  if not found then
    perform private.staff_request_fail('REQUEST_NOT_FOUND');
  end if;
  update public.worker_claims x
     set status = 'revoked', decided_by = p_manager_id, decided_at = now(), updated_at = now()
   where x.account_id = p_account_id and x.worker_id = p_worker_id and x.status = 'confirmed';
  return to_jsonb(w);
end $$;

-- ── 2. Time-off requests ─────────────────────────────────────────────────────

-- A linked member asks for days off from p_start to p_end (inclusive, up to
-- 62 days, from the business's today on). A retry with the same id answers the
-- stored request. Refused when it overlaps another pending request of theirs.
create or replace function public.request_time_off(p_account_id text, p_user_id text, p_id uuid, p_start date, p_end date, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  w public.workers;
  existing public.time_off_requests;
  created public.time_off_requests;
begin
  perform private.require_account(p_account_id, 'request_time_off');
  if p_id is null or p_start is null or p_end is null then
    raise exception 'request_time_off: id, start and end are required' using errcode = '22023';
  end if;
  w := private.linked_worker(p_account_id, p_user_id);

  select * into existing from public.time_off_requests x where x.id = p_id;
  if found then
    if existing.account_id = p_account_id and existing.requested_by = p_user_id then
      return to_jsonb(existing);
    end if;
    perform private.staff_request_fail('REQUEST_NOT_FOUND');
  end if;

  if p_end < p_start or p_end - p_start >= 62 then
    perform private.staff_request_fail('TIME_OFF_RANGE');
  end if;
  if p_start < private.business_today(p_account_id, '') then
    perform private.staff_request_fail('TIME_OFF_PAST');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('staff_requests:' || p_account_id, 0));
  if exists (
    select 1 from public.time_off_requests x
    where x.account_id = p_account_id and x.worker_id = w.id and x.status = 'pending'
      and x.start_date <= p_end and p_start <= x.end_date
  ) then
    perform private.staff_request_fail('TIME_OFF_OVERLAP');
  end if;

  insert into public.time_off_requests (id, account_id, worker_id, requested_by, start_date, end_date, reason)
  values (p_id, p_account_id, w.id, p_user_id, p_start, p_end, coalesce(left(btrim(p_reason), 200), ''))
  returning * into created;
  return to_jsonb(created);
end $$;

create or replace function public.cancel_time_off_request(p_account_id text, p_user_id text, p_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r public.time_off_requests;
begin
  perform private.require_account(p_account_id, 'cancel_time_off_request');
  select * into r from public.time_off_requests x where x.id = p_id and x.account_id = p_account_id for update;
  if not found then
    perform private.staff_request_fail('REQUEST_NOT_FOUND');
  end if;
  if r.requested_by <> p_user_id then
    perform private.staff_request_fail('REQUEST_NOT_YOURS');
  end if;
  if r.status = 'cancelled' then
    return to_jsonb(r);
  end if;
  if r.status <> 'pending' then
    perform private.staff_request_fail('REQUEST_NOT_PENDING');
  end if;
  update public.time_off_requests x set status = 'cancelled', updated_at = now() where x.id = r.id returning * into r;
  return to_jsonb(r);
end $$;

-- The manager approves or declines. Approving when the person has shifts in
-- the range needs p_shift_action ('keep' | 'remove') and p_shift_ids = the
-- shifts the manager was shown; without them, or when the shifts changed
-- since, the answer is {"outcome": "needs_choice", "shifts": [...]} and
-- nothing changes. Approving writes one day off per date through
-- public.upsert_time_off (a day already off keeps its id and takes the
-- request's reason) and, on 'remove', deletes those shifts.
-- Returns {"outcome": "approved" | "declined" | "needs_choice", ...}.
create or replace function public.decide_time_off_request(
  p_account_id text, p_manager_id text, p_id uuid, p_approve boolean, p_note text,
  p_shift_action text, p_shift_ids uuid[]
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r public.time_off_requests;
  shifts jsonb;
  shift_ids uuid[];
  days integer := 0;
  removed integer := 0;
begin
  perform private.require_account(p_account_id, 'decide_time_off_request');
  if p_id is null or p_approve is null then
    raise exception 'decide_time_off_request: id and decision are required' using errcode = '22023';
  end if;
  if p_shift_action is not null and p_shift_action not in ('keep', 'remove') then
    raise exception 'decide_time_off_request: shift action must be keep or remove' using errcode = '22023';
  end if;

  -- The roster lock: no shift is added for this account while the shifts in
  -- the range are read and, on 'remove', deleted.
  perform pg_advisory_xact_lock(hashtextextended('roster:' || p_account_id, 0));

  select * into r from public.time_off_requests x where x.id = p_id and x.account_id = p_account_id for update;
  if not found then
    perform private.staff_request_fail('REQUEST_NOT_FOUND');
  end if;
  if r.status <> 'pending' then
    if (r.status = 'approved' and p_approve) or (r.status = 'declined' and not p_approve) then
      return jsonb_build_object('outcome', r.status, 'request', to_jsonb(r), 'replayed', true);
    end if;
    perform private.staff_request_fail('REQUEST_NOT_PENDING');
  end if;

  if not p_approve then
    update public.time_off_requests x
       set status = 'declined', manager_note = coalesce(left(btrim(p_note), 200), ''),
           decided_by = p_manager_id, decided_at = now(), updated_at = now()
     where x.id = r.id
    returning * into r;
    return jsonb_build_object('outcome', 'declined', 'request', to_jsonb(r), 'replayed', false);
  end if;

  select coalesce(array_agg(s.id order by s.date, s.id), '{}'),
         coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'date', s.date, 'templateId', s.template_id, 'status', s.status) order by s.date, s.id), '[]')
    into shift_ids, shifts
  from public.roster s
  where s.account_id = p_account_id and s.worker_id = r.worker_id
    and s.date between r.start_date and r.end_date;

  if cardinality(shift_ids) > 0 and (
       p_shift_action is null
       or p_shift_ids is null
       or not (shift_ids @> p_shift_ids and p_shift_ids @> shift_ids)
     ) then
    return jsonb_build_object('outcome', 'needs_choice', 'request', to_jsonb(r), 'shifts', shifts);
  end if;

  select count(*) into days from public.upsert_time_off(
    p_account_id,
    (select jsonb_agg(jsonb_build_object('worker_id', r.worker_id, 'date', d::date, 'reason', r.reason))
       from generate_series(r.start_date, r.end_date, interval '1 day') as d)
  );

  if cardinality(shift_ids) > 0 and p_shift_action = 'remove' then
    delete from public.roster s where s.account_id = p_account_id and s.id = any (shift_ids);
    get diagnostics removed = row_count;
  end if;

  update public.time_off_requests x
     set status = 'approved', manager_note = coalesce(left(btrim(p_note), 200), ''),
         shift_action = case when cardinality(shift_ids) > 0 then p_shift_action end,
         decided_by = p_manager_id, decided_at = now(), updated_at = now()
   where x.id = r.id
  returning * into r;
  return jsonb_build_object('outcome', 'approved', 'request', to_jsonb(r), 'daysOff', days, 'removedShifts', removed, 'replayed', false);
end $$;

-- ── 3. Swaps ─────────────────────────────────────────────────────────────────

-- Marks open requests whose shift has started as expired. Returns how many.
create or replace function public.expire_shift_swaps(p_account_id text)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  perform private.require_account(p_account_id, 'expire_shift_swaps');
  -- One expiry pass per account at a time (it updates many rows).
  perform pg_advisory_xact_lock(hashtextextended('staff_requests:expire:' || p_account_id, 0));
  update public.shift_swap_requests x
     set status = 'expired', expired_reason = 'started', updated_at = now()
   where x.account_id = p_account_id
     and x.status in ('offered', 'accepted')
     and x.shift_date <= (now() at time zone 'UTC')::date + 1
     and private.shift_started(p_account_id, x.shift_date, x.shift_template_id, x.shift_location);
  get diagnostics n = row_count;
  return n;
end $$;

-- A linked member offers their own shift that has not started: to one
-- coworker (p_target_worker_id), or to anyone with the shift's role (null).
-- A retry with the same id answers the stored request.
create or replace function public.offer_shift(p_account_id text, p_user_id text, p_id uuid, p_roster_id uuid, p_target_worker_id uuid, p_note text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  w public.workers;
  s public.roster;
  existing public.shift_swap_requests;
  created public.shift_swap_requests;
  problem text;
begin
  perform private.require_account(p_account_id, 'offer_shift');
  if p_id is null or p_roster_id is null then
    raise exception 'offer_shift: id and shift are required' using errcode = '22023';
  end if;
  w := private.linked_worker(p_account_id, p_user_id);

  select * into existing from public.shift_swap_requests x where x.id = p_id;
  if found then
    if existing.account_id = p_account_id and existing.requested_by = p_user_id then
      return to_jsonb(existing);
    end if;
    perform private.staff_request_fail('REQUEST_NOT_FOUND');
  end if;

  select * into s from public.roster r where r.id = p_roster_id and r.account_id = p_account_id for share;
  if not found then
    perform private.staff_request_fail('REQUEST_NOT_FOUND');
  end if;
  if s.worker_id <> w.id then
    perform private.staff_request_fail('SWAP_NOT_YOUR_SHIFT');
  end if;
  if private.shift_started(p_account_id, s.date, s.template_id, s.location) then
    perform private.staff_request_fail('SWAP_STARTED');
  end if;
  if exists (select 1 from public.shift_swap_requests x where x.roster_id = s.id and x.status in ('offered', 'accepted')) then
    perform private.staff_request_fail('SWAP_ACTIVE');
  end if;
  if p_target_worker_id is not null then
    problem := private.swap_taker_problem(s, p_target_worker_id);
    if problem is not null then
      perform private.staff_request_fail(problem);
    end if;
  end if;

  insert into public.shift_swap_requests (
    id, account_id, roster_id, from_worker_id, requested_by, target_worker_id,
    shift_date, shift_template_id, shift_location, note
  ) values (
    p_id, p_account_id, s.id, w.id, p_user_id, p_target_worker_id,
    s.date, s.template_id, s.location, coalesce(left(btrim(p_note), 200), '')
  )
  returning * into created;
  return to_jsonb(created);
end $$;

-- A coworker answers. Direct offer: only the named person, accept or refuse.
-- Open offer: anyone eligible may accept; the first one takes it (the row lock
-- makes a second taker wait and then see it taken).
-- Returns {"outcome": "accepted" | "refused" | "expired", "swap": {...}}.
create or replace function public.respond_to_swap(p_account_id text, p_user_id text, p_id uuid, p_accept boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  w public.workers;
  x public.shift_swap_requests;
  s public.roster;
  problem text;
begin
  perform private.require_account(p_account_id, 'respond_to_swap');
  if p_id is null or p_accept is null then
    raise exception 'respond_to_swap: id and answer are required' using errcode = '22023';
  end if;
  w := private.linked_worker(p_account_id, p_user_id);

  select * into x from public.shift_swap_requests q where q.id = p_id and q.account_id = p_account_id for update;
  if not found then
    perform private.staff_request_fail('REQUEST_NOT_FOUND');
  end if;
  if x.target_worker_id is not null and x.target_worker_id <> w.id then
    perform private.staff_request_fail('SWAP_NOT_FOR_YOU');
  end if;
  if x.status = 'accepted' and x.taker_worker_id = w.id and p_accept then
    return jsonb_build_object('outcome', 'accepted', 'swap', to_jsonb(x));
  end if;
  if x.status = 'refused' and x.target_worker_id = w.id and not p_accept then
    return jsonb_build_object('outcome', 'refused', 'swap', to_jsonb(x));
  end if;
  if x.status = 'accepted' then
    perform private.staff_request_fail('SWAP_TAKEN');
  end if;
  if x.status <> 'offered' then
    perform private.staff_request_fail('REQUEST_NOT_PENDING');
  end if;

  if private.shift_started(p_account_id, x.shift_date, x.shift_template_id, x.shift_location) then
    update public.shift_swap_requests q set status = 'expired', expired_reason = 'started', updated_at = now()
     where q.id = x.id returning * into x;
    return jsonb_build_object('outcome', 'expired', 'swap', to_jsonb(x));
  end if;

  if not p_accept then
    if x.target_worker_id is null then
      -- Nobody has to say no to an open offer: it stays open for the others.
      perform private.staff_request_fail('SWAP_NOT_FOR_YOU');
    end if;
    update public.shift_swap_requests q set status = 'refused', updated_at = now()
     where q.id = x.id returning * into x;
    return jsonb_build_object('outcome', 'refused', 'swap', to_jsonb(x));
  end if;

  select * into s from public.roster r where r.id = x.roster_id;
  problem := private.swap_taker_problem(s, w.id);
  if problem is not null then
    perform private.staff_request_fail(problem);
  end if;

  update public.shift_swap_requests q
     set status = 'accepted', taker_worker_id = w.id, taker_user_id = p_user_id, updated_at = now()
   where q.id = x.id
  returning * into x;
  return jsonb_build_object('outcome', 'accepted', 'swap', to_jsonb(x));
end $$;

-- The person who offered withdraws it while no manager has decided.
create or replace function public.cancel_swap(p_account_id text, p_user_id text, p_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  x public.shift_swap_requests;
begin
  perform private.require_account(p_account_id, 'cancel_swap');
  select * into x from public.shift_swap_requests q where q.id = p_id and q.account_id = p_account_id for update;
  if not found then
    perform private.staff_request_fail('REQUEST_NOT_FOUND');
  end if;
  if x.requested_by <> p_user_id then
    perform private.staff_request_fail('REQUEST_NOT_YOURS');
  end if;
  if x.status = 'cancelled' then
    return to_jsonb(x);
  end if;
  if x.status not in ('offered', 'accepted') then
    perform private.staff_request_fail('REQUEST_NOT_PENDING');
  end if;
  update public.shift_swap_requests q set status = 'cancelled', updated_at = now() where q.id = x.id returning * into x;
  return to_jsonb(x);
end $$;

-- The manager approves (the roster row moves to the taker) or declines.
-- Returns {"outcome": "approved" | "declined" | "expired", "swap": {...}, "shift": {...}}.
-- "expired" (expired_reason started | shift_changed) is stored: the request is
-- over. A taker who can no longer take it raises the reason and changes
-- nothing, so the manager can decline or wait.
create or replace function public.decide_swap(p_account_id text, p_manager_id text, p_id uuid, p_approve boolean, p_note text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  x public.shift_swap_requests;
  s public.roster;
  problem text;
begin
  perform private.require_account(p_account_id, 'decide_swap');
  if p_id is null or p_approve is null then
    raise exception 'decide_swap: id and decision are required' using errcode = '22023';
  end if;

  -- The roster lock first (as roster_no_overlap): the checks below see every
  -- shift committed before, and no shift is added for the account meanwhile.
  perform pg_advisory_xact_lock(hashtextextended('roster:' || p_account_id, 0));

  select * into x from public.shift_swap_requests q where q.id = p_id and q.account_id = p_account_id for update;
  if not found then
    perform private.staff_request_fail('REQUEST_NOT_FOUND');
  end if;
  if (x.status = 'approved' and p_approve) or (x.status = 'declined' and not p_approve) then
    return jsonb_build_object('outcome', x.status, 'swap', to_jsonb(x), 'replayed', true);
  end if;
  if x.status not in ('offered', 'accepted') then
    perform private.staff_request_fail('REQUEST_NOT_PENDING');
  end if;

  if not p_approve then
    update public.shift_swap_requests q
       set status = 'declined', manager_note = coalesce(left(btrim(p_note), 200), ''),
           decided_by = p_manager_id, decided_at = now(), updated_at = now()
     where q.id = x.id
    returning * into x;
    return jsonb_build_object('outcome', 'declined', 'swap', to_jsonb(x), 'replayed', false);
  end if;

  if x.status = 'offered' then
    perform private.staff_request_fail('SWAP_NO_TAKER');
  end if;

  select * into s from public.roster r where r.id = x.roster_id and r.account_id = p_account_id for update;
  if s.worker_id is distinct from x.from_worker_id
     or s.date is distinct from x.shift_date
     or s.template_id is distinct from x.shift_template_id
     or s.location is distinct from x.shift_location then
    update public.shift_swap_requests q set status = 'expired', expired_reason = 'shift_changed', updated_at = now()
     where q.id = x.id returning * into x;
    return jsonb_build_object('outcome', 'expired', 'swap', to_jsonb(x), 'replayed', false);
  end if;
  if private.shift_started(p_account_id, s.date, s.template_id, s.location) then
    update public.shift_swap_requests q set status = 'expired', expired_reason = 'started', updated_at = now()
     where q.id = x.id returning * into x;
    return jsonb_build_object('outcome', 'expired', 'swap', to_jsonb(x), 'replayed', false);
  end if;

  problem := private.swap_taker_problem(s, x.taker_worker_id);
  if problem is not null then
    perform private.staff_request_fail(problem);
  end if;

  -- roster_no_overlap and roster_worker_active fire here as for any move;
  -- roster_published_at restarts published_at on a Published shift.
  update public.roster r
     set worker_id = x.taker_worker_id, notified = false
   where r.id = s.id
  returning * into s;

  update public.shift_swap_requests q
     set status = 'approved', manager_note = coalesce(left(btrim(p_note), 200), ''),
         decided_by = p_manager_id, decided_at = now(), updated_at = now()
   where q.id = x.id
  returning * into x;
  return jsonb_build_object('outcome', 'approved', 'swap', to_jsonb(x), 'shift', to_jsonb(s), 'replayed', false);
end $$;

-- ── Grants: the proxy (service role) only ────────────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.claim_worker(text, text, uuid, uuid)',
    'public.decide_worker_claim(text, text, uuid, boolean)',
    'public.cancel_worker_claim(text, text, uuid)',
    'public.unlink_worker(text, text, uuid)',
    'public.request_time_off(text, text, uuid, date, date, text)',
    'public.cancel_time_off_request(text, text, uuid)',
    'public.decide_time_off_request(text, text, uuid, boolean, text, text, uuid[])',
    'public.expire_shift_swaps(text)',
    'public.offer_shift(text, text, uuid, uuid, uuid, text)',
    'public.respond_to_swap(text, text, uuid, boolean)',
    'public.cancel_swap(text, text, uuid)',
    'public.decide_swap(text, text, uuid, boolean, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
