-- =============================================================================
-- Attendance: clock in / clock out, kept as the record (CHG-111)
--
-- Peru, DS 004-2006-TR (text as amended by DS 011-2006-TR; read 2026-11-30 at
-- https://www.contadoresyempresas.com.pe/laley/DECRETO%20SUPREMO%20N%C2%BA004-2006-TR_LALEY.pdf):
--   Art. 1: the employer keeps a permanent attendance record ("registro
--           permanente de control de asistencia"); workers record their own time.
--   Art. 2: the record holds the date, hour and minutes of entry and exit.
--   Art. 3: physical or digital, with security measures that prevent it from
--           being altered, damaged or lost ("que no permitan su adulteración,
--           deterioro o pérdida").
--   Art. 6: records are kept for five years after they are made.
--
-- What that means here:
-- 1. public.attendance: one row per stint at work (clock in, then clock out).
--    The id is the client's, so a retry after a lost answer is the same row.
-- 2. The time is the database's: clock_in / clock_out are now() inside the
--    functions below. No writer can send a time for a clock in or out.
-- 3. One open entry per person (partial unique index), clock_out > clock_in.
-- 4. Former staff (workers.archived_at) cannot clock in. Clocking out an
--    entry that was open when they were archived stays possible.
-- 5. Nothing deletes a row: a trigger refuses DELETE, the service role has
--    SELECT only, and the worker and shift foreign keys RESTRICT. A shift
--    with entries cannot be deleted or moved to another date, person or
--    template (trigger on roster): it is what the entries were planned as.
-- 6. A manager's correction is a new edit with who, when and why, sent with
--    the updated_at it was read with (optimistic lock, compared in the
--    function). Every change (clock in, clock out, correction) writes a row of
--    public.attendance_history in the same transaction (trigger), with the
--    old and new times. The history has no writer except that trigger.
-- 7. remove_worker (CHG-110) counts entries as history: a person with entries
--    is archived, never deleted, and their shifts with entries are kept.
--
-- Who records it: today the manager (source 'manager'). Art. 1 says workers
-- record their own time; members are not linked to worker rows yet, so the
-- source column says who pressed the button. A self clock is a later
-- source value.
--
-- Writes go through these SECURITY DEFINER functions, executable by the
-- service role only (the proxy). Idempotent: safe to re-run.
-- =============================================================================

create table if not exists public.attendance (
  id          uuid        primary key,
  account_id  text        not null check (account_id <> ''),
  worker_id   uuid        not null references public.workers (id) on delete restrict,
  roster_id   uuid        references public.roster (id) on delete restrict,
  clock_in    timestamptz not null,
  clock_out   timestamptz,
  source      text        not null default 'manager',
  -- When a manager last corrected the times (attendance_correct); null = as clocked.
  corrected_at timestamptz,
  created_by  text        not null,
  created_at  timestamptz not null default now(),
  updated_by  text        not null,
  updated_at  timestamptz not null default now(),
  constraint attendance_out_after_in check (clock_out is null or clock_out > clock_in),
  constraint attendance_source_known check (source in ('manager'))
);

comment on table public.attendance is
  'Clock in / clock out per person (DS 004-2006-TR registro de asistencia). Times are the database clock; rows are never deleted; corrections are recorded in attendance_history.';

-- One open entry per person: a second clock in waits for a clock out.
create unique index if not exists attendance_one_open_per_worker
  on public.attendance (worker_id) where clock_out is null;
create index if not exists attendance_account_clock_in_idx
  on public.attendance (account_id, clock_in, id);
create index if not exists attendance_roster_idx
  on public.attendance (roster_id) where roster_id is not null;

create table if not exists public.attendance_history (
  id             bigint      generated always as identity primary key,
  account_id     text        not null,
  -- No foreign key: the history is the record of the record.
  attendance_id  uuid        not null,
  worker_id      uuid        not null,
  roster_id      uuid,
  action         text        not null check (action in ('clock_in', 'clock_out', 'correct')),
  changed_by     text,
  changed_at     timestamptz not null default now(),
  reason         text,
  old_clock_in   timestamptz,
  new_clock_in   timestamptz,
  old_clock_out  timestamptz,
  new_clock_out  timestamptz
);

create index if not exists attendance_history_entry_idx
  on public.attendance_history (attendance_id, changed_at, id);
create index if not exists attendance_history_account_idx
  on public.attendance_history (account_id, changed_at desc, id desc);

-- ── Access: tenant reads; nobody writes except the functions below ──────────
alter table public.attendance enable row level security;
alter table public.attendance_history enable row level security;

revoke all on public.attendance from anon, authenticated, service_role;
revoke all on public.attendance_history from anon, authenticated, service_role;
grant select on public.attendance to authenticated, service_role;
grant select on public.attendance_history to authenticated, service_role;

drop policy if exists "Tenant reads own rows" on public.attendance;
create policy "Tenant reads own rows" on public.attendance
  for select to authenticated
  using (account_id = (select private.current_account_id()));
drop policy if exists "Tenant reads own rows" on public.attendance_history;
create policy "Tenant reads own rows" on public.attendance_history
  for select to authenticated
  using (account_id = (select private.current_account_id()));

-- ── Guard: no delete; who, whose and which shift never change ────────────────
create or replace function private.attendance_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Attendance records are kept for five years and cannot be deleted'
      using errcode = '42501';
  end if;
  if new.corrected_at is distinct from old.corrected_at and new.corrected_at is null then
    raise exception 'attendance: a correction stays marked' using errcode = '42501';
  end if;
  if new.id <> old.id or new.account_id <> old.account_id or new.worker_id <> old.worker_id
     or new.roster_id is distinct from old.roster_id or new.source <> old.source
     or new.created_by <> old.created_by or new.created_at <> old.created_at then
    raise exception 'attendance: only the times of an entry can change' using errcode = '42501';
  end if;
  if old.clock_out is not null and new.clock_out is null then
    raise exception 'attendance: a closed entry keeps its exit time' using errcode = '22023';
  end if;
  return new;
end $$;

revoke all on function private.attendance_guard() from public, anon, authenticated;

drop trigger if exists attendance_guard on public.attendance;
create trigger attendance_guard
  before update or delete on public.attendance
  for each row execute function private.attendance_guard();

-- ── History: one row per clock in, clock out and correction ─────────────────
create or replace function private.record_attendance_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor text := nullif(current_setting('horario.actor', true), '');
  why text := nullif(current_setting('horario.reason', true), '');
  what text;
begin
  if tg_op = 'INSERT' then
    insert into public.attendance_history (account_id, attendance_id, worker_id, roster_id, action, changed_by, new_clock_in, new_clock_out)
    values (new.account_id, new.id, new.worker_id, new.roster_id, 'clock_in', coalesce(actor, new.created_by), new.clock_in, new.clock_out);
    return new;
  end if;
  if new.clock_in = old.clock_in and new.clock_out is not distinct from old.clock_out then
    return new;
  end if;
  what := case
    when why is null and old.clock_out is null and new.clock_out is not null and new.clock_in = old.clock_in then 'clock_out'
    else 'correct'
  end;
  insert into public.attendance_history (
    account_id, attendance_id, worker_id, roster_id, action, changed_by, reason,
    old_clock_in, new_clock_in, old_clock_out, new_clock_out
  ) values (
    new.account_id, new.id, new.worker_id, new.roster_id, what, coalesce(actor, new.updated_by), why,
    old.clock_in, new.clock_in, old.clock_out, new.clock_out
  );
  return new;
end $$;

revoke all on function private.record_attendance_history() from public, anon, authenticated;

drop trigger if exists attendance_history on public.attendance;
create trigger attendance_history
  after insert or update on public.attendance
  for each row execute function private.record_attendance_history();

-- History rows are never edited or deleted (the owner included, outside a purge that does not exist yet).
create or replace function private.attendance_history_frozen()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Attendance history cannot be changed' using errcode = '42501';
end $$;

revoke all on function private.attendance_history_frozen() from public, anon, authenticated;

drop trigger if exists attendance_history_frozen on public.attendance_history;
create trigger attendance_history_frozen
  before update or delete on public.attendance_history
  for each row execute function private.attendance_history_frozen();

-- ── A shift with entries stays as it was planned ─────────────────────────────
create or replace function private.roster_attended_fixed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.date = old.date and new.worker_id = old.worker_id and new.template_id = old.template_id then
    return new;
  end if;
  if exists (select 1 from public.attendance a where a.roster_id = old.id) then
    raise exception 'This shift has clock-in records. Its date, person and template stay as they were'
      using errcode = '23514';
  end if;
  return new;
end $$;

revoke all on function private.roster_attended_fixed() from public, anon, authenticated;

drop trigger if exists roster_attended_fixed on public.roster;
create trigger roster_attended_fixed
  before update of date, worker_id, template_id on public.roster
  for each row execute function private.roster_attended_fixed();

-- ── Clock in ─────────────────────────────────────────────────────────────────
create or replace function public.attendance_clock_in(
  p_account_id text, p_id uuid, p_worker_id uuid, p_roster_id uuid, p_actor text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  stored public.attendance;
  archived timestamptz;
  shift_worker uuid;
begin
  if p_account_id is null or p_account_id = '' then
    raise exception 'attendance: account is required' using errcode = '22023';
  end if;
  if p_id is null or p_worker_id is null or p_actor is null or p_actor = '' then
    raise exception 'attendance: id, worker and actor are required' using errcode = '22023';
  end if;

  -- The roster lock (roster_no_overlap, remove_worker): a clock in and an archive run one after the other.
  perform pg_advisory_xact_lock(hashtextextended('roster:' || p_account_id, 0));

  -- A retry after a lost answer: the same id is the same entry.
  select * into stored from public.attendance a where a.id = p_id;
  if found then
    if stored.account_id = p_account_id and stored.worker_id = p_worker_id
       and stored.roster_id is not distinct from p_roster_id then
      return to_jsonb(stored);
    end if;
    raise exception 'attendance: this id is already used' using errcode = '23505';
  end if;

  select w.archived_at into archived from public.workers w
  where w.id = p_worker_id and w.account_id = p_account_id
  for share;
  if not found then
    raise exception 'attendance: no such worker' using errcode = 'P0002';
  end if;
  if archived is not null then
    raise exception 'This person is former staff. Restore them on the team step before clocking them in'
      using errcode = '23514';
  end if;

  if p_roster_id is not null then
    select r.worker_id into shift_worker from public.roster r
    where r.id = p_roster_id and r.account_id = p_account_id;
    if not found then
      raise exception 'attendance: no such shift' using errcode = 'P0002';
    end if;
    if shift_worker <> p_worker_id then
      raise exception 'attendance: the shift belongs to another person' using errcode = '22023';
    end if;
  end if;

  if exists (select 1 from public.attendance a where a.worker_id = p_worker_id and a.clock_out is null) then
    raise exception 'This person is already clocked in' using errcode = '23505';
  end if;

  perform set_config('horario.actor', p_actor, true);
  insert into public.attendance (id, account_id, worker_id, roster_id, clock_in, created_by, updated_by)
  values (p_id, p_account_id, p_worker_id, p_roster_id, now(), p_actor, p_actor)
  returning * into stored;
  perform set_config('horario.actor', '', true);
  return to_jsonb(stored);
end $$;

revoke all on function public.attendance_clock_in(text, uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.attendance_clock_in(text, uuid, uuid, uuid, text) to service_role;

-- ── Clock out ────────────────────────────────────────────────────────────────
create or replace function public.attendance_clock_out(p_account_id text, p_id uuid, p_actor text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  stored public.attendance;
begin
  if p_account_id is null or p_account_id = '' or p_id is null or p_actor is null or p_actor = '' then
    raise exception 'attendance: account, id and actor are required' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('roster:' || p_account_id, 0));

  select * into stored from public.attendance a
  where a.id = p_id and a.account_id = p_account_id
  for update;
  if not found then
    raise exception 'attendance: no such entry' using errcode = 'P0002';
  end if;
  -- Already out (a retry, or another manager first): answered with the stored entry.
  if stored.clock_out is not null then
    return to_jsonb(stored);
  end if;

  perform set_config('horario.actor', p_actor, true);
  update public.attendance a
  set clock_out = now(), updated_by = p_actor, updated_at = now()
  where a.id = p_id
  returning * into stored;
  perform set_config('horario.actor', '', true);
  return to_jsonb(stored);
end $$;

revoke all on function public.attendance_clock_out(text, uuid, text) from public, anon, authenticated;
grant execute on function public.attendance_clock_out(text, uuid, text) to service_role;

-- ── Correction by a manager ──────────────────────────────────────────────────
-- Returns the stored entry, or {"conflict": true} when it changed since it was
-- read (p_if_updated_at is the updated_at the editor received).
create or replace function public.attendance_correct(
  p_account_id text, p_id uuid, p_clock_in timestamptz, p_clock_out timestamptz,
  p_if_updated_at timestamptz, p_reason text, p_actor text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  stored public.attendance;
  why text := btrim(coalesce(p_reason, ''));
begin
  if p_account_id is null or p_account_id = '' or p_id is null or p_actor is null or p_actor = '' then
    raise exception 'attendance: account, id and actor are required' using errcode = '22023';
  end if;
  if p_clock_in is null or p_if_updated_at is null then
    raise exception 'attendance: the entry time and the version read are required' using errcode = '22023';
  end if;
  if why = '' or char_length(why) > 200 then
    raise exception 'attendance: a reason of 1 to 200 characters is required' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('roster:' || p_account_id, 0));

  select * into stored from public.attendance a
  where a.id = p_id and a.account_id = p_account_id
  for update;
  if not found then
    raise exception 'attendance: no such entry' using errcode = 'P0002';
  end if;
  if stored.updated_at <> p_if_updated_at then
    return jsonb_build_object('conflict', true);
  end if;

  if p_clock_in > now() or p_clock_out > now() then
    raise exception 'A corrected time cannot be in the future' using errcode = '23514';
  end if;
  if p_clock_out is null and stored.clock_out is not null then
    raise exception 'attendance: a closed entry keeps its exit time' using errcode = '22023';
  end if;
  if p_clock_out is not null and p_clock_out <= p_clock_in then
    raise exception 'The exit time must be after the entry time' using errcode = '23514';
  end if;
  if exists (
    select 1 from public.attendance a
    where a.worker_id = stored.worker_id and a.id <> stored.id
      and tstzrange(a.clock_in, coalesce(a.clock_out, 'infinity'::timestamptz), '[)')
          && tstzrange(p_clock_in, coalesce(p_clock_out, 'infinity'::timestamptz), '[)')
  ) then
    raise exception 'This correction overlaps another attendance entry of this person' using errcode = '23P01';
  end if;

  if stored.clock_in = p_clock_in and stored.clock_out is not distinct from p_clock_out then
    return to_jsonb(stored);
  end if;

  perform set_config('horario.actor', p_actor, true);
  perform set_config('horario.reason', why, true);
  update public.attendance a
  set clock_in = p_clock_in, clock_out = p_clock_out, corrected_at = now(), updated_by = p_actor, updated_at = now()
  where a.id = p_id
  returning * into stored;
  perform set_config('horario.actor', '', true);
  perform set_config('horario.reason', '', true);
  return to_jsonb(stored);
end $$;

revoke all on function public.attendance_correct(text, uuid, timestamptz, timestamptz, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.attendance_correct(text, uuid, timestamptz, timestamptz, timestamptz, text, text) to service_role;

-- ── remove_worker: entries are history ──────────────────────────────────────
-- Same as 20261130000115 except: a shift from today on that has entries is
-- kept, and a person with entries is archived, never deleted.
create or replace function public.remove_worker(p_account_id text, p_worker_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  removed integer;
  kept integer;
  entries integer;
begin
  if p_account_id is null or p_account_id = '' then
    raise exception 'remove_worker: account is required' using errcode = '22023';
  end if;
  if p_worker_id is null then
    raise exception 'remove_worker: worker is required' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('roster:' || p_account_id, 0));

  perform 1 from public.workers w where w.id = p_worker_id and w.account_id = p_account_id for update;
  if not found then
    raise exception 'remove_worker: no such worker' using errcode = 'P0002';
  end if;

  with gone as (
    delete from public.roster r
    where r.account_id = p_account_id and r.worker_id = p_worker_id
      and r.date >= private.business_today(p_account_id, r.location)
      and not exists (select 1 from public.attendance a where a.roster_id = r.id)
    returning 1
  )
  select count(*) into removed from gone;

  select count(*) into kept
  from public.roster r
  where r.account_id = p_account_id and r.worker_id = p_worker_id;
  select count(*) into entries
  from public.attendance a
  where a.worker_id = p_worker_id;

  if kept = 0 and entries = 0 then
    delete from public.workers w where w.id = p_worker_id and w.account_id = p_account_id;
    return jsonb_build_object('outcome', 'deleted', 'removedShifts', removed, 'keptShifts', 0);
  end if;

  update public.workers w set archived_at = coalesce(w.archived_at, now())
  where w.id = p_worker_id and w.account_id = p_account_id;
  delete from public.worker_availability a where a.worker_id = p_worker_id and a.account_id = p_account_id;
  return jsonb_build_object('outcome', 'archived', 'removedShifts', removed, 'keptShifts', kept);
end $$;

revoke all on function public.remove_worker(text, uuid) from public, anon, authenticated;
grant execute on function public.remove_worker(text, uuid) to service_role;
