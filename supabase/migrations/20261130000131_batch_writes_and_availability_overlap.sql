-- =============================================================================
-- Batch writes and an availability rule that hold when two requests arrive
-- together (CHG-110, red-team review 2026-11-30)
--
-- 1. add_shift_templates: a playbook's templates are saved in one transaction,
--    all or none. A template whose id is already stored for the account (a
--    retry after a lost answer) is left as it is; one equal to a stored
--    template (same name ignoring case, same role and hours) is skipped and
--    the stored one is answered. The check and the insert run behind a lock
--    per account, so a double tap cannot save the set twice.
-- 2. upsert_time_off: days off are saved in one statement (one or many), with
--    the client's id for a new row, so a retry is the same row. One day off
--    per worker and date (the unique key that exists): saving it again
--    replaces the reason and keeps the stored id.
-- 3. worker_availability_no_overlap: a slot may not overlap another slot of
--    the same worker on the same weekday. The rule is the scheduler form's
--    (utils/schedulerValidators.ts, windowsOverlap): times on one weekday, an
--    end at or before the start runs past midnight (Mon 21:00-07:00 is Mon
--    21:00 to 31:00), half-open, so 08:00-12:00 and 12:00-16:00 touch and are
--    fine. A slot running past midnight is not compared with the next
--    weekday's slots: the assigner merges a worker's slots into one span
--    (services/shiftAssigner.ts, workerCoversInterval), so such an overlap
--    changes nothing it decides. Rows already stored are not re-checked:
--    only a new slot, or a slot whose worker, day or hours change.
-- Idempotent: safe to re-run.
-- =============================================================================

-- ── 1. Playbook templates, all or none ───────────────────────────────────────

-- p_rows: an array of {id, name, role, start_time, end_time, coverage}, 1 to 50.
-- Returns one entry per input row, in input order:
--   {"id": <requested id>, "outcome": "added" | "already_saved" | "duplicate", "template": <stored row>}
-- An id stored by another account fails the insert on the primary key (23505),
-- which undoes the whole call.
create or replace function public.add_shift_templates(p_account_id text, p_rows jsonb)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  added_ids uuid[];
  answer jsonb;
begin
  if p_account_id is null or p_account_id = '' then
    raise exception 'add_shift_templates: account is required' using errcode = '22023';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 50 then
    raise exception 'add_shift_templates: 1 to 50 templates are required' using errcode = '22023';
  end if;

  -- One template batch per account at a time: the duplicate check below sees
  -- every template a request that held the lock committed.
  perform pg_advisory_xact_lock(hashtextextended('shift_templates:' || p_account_id, 0));

  with input as (
    select x.id, x.name, x.role, x.start_time, x.end_time, x.coverage
    from jsonb_to_recordset(p_rows) as x(id uuid, name text, role text, start_time text, end_time text, coverage integer)
  ), added as (
    insert into public.shift_templates (id, account_id, name, role, start_time, end_time, coverage)
    select i.id, p_account_id, i.name, i.role, i.start_time, i.end_time, i.coverage
    from input i
    where not exists (select 1 from public.shift_templates t where t.account_id = p_account_id and t.id = i.id)
      and not exists (
        select 1 from public.shift_templates t
        where t.account_id = p_account_id
          and lower(t.name) = lower(i.name) and t.role = i.role
          and t.start_time = i.start_time and t.end_time = i.end_time
      )
    returning id
  )
  select coalesce(array_agg(id), '{}') into added_ids from added;

  -- A new statement: it sees the rows inserted above.
  select jsonb_agg(
    jsonb_build_object(
      'id', i.id,
      'outcome', case when i.id = any(added_ids) then 'added' when by_id.id is not null then 'already_saved' else 'duplicate' end,
      'template', coalesce(to_jsonb(by_id), v.j)
    ) order by i.ord
  ) into answer
  from (
    select (e->>'id')::uuid as id, e->>'name' as name, e->>'role' as role,
           e->>'start_time' as start_time, e->>'end_time' as end_time, ord
    from jsonb_array_elements(p_rows) with ordinality as x(e, ord)
  ) i
  left join public.shift_templates by_id on by_id.account_id = p_account_id and by_id.id = i.id
  left join lateral (
    select to_jsonb(t) as j from public.shift_templates t
    where t.account_id = p_account_id
      and lower(t.name) = lower(i.name) and t.role = i.role
      and t.start_time = i.start_time and t.end_time = i.end_time
    order by t.created_at, t.id
    limit 1
  ) v on by_id.id is null;

  return answer;
end $$;

revoke all on function public.add_shift_templates(text, jsonb) from public, anon, authenticated;
grant execute on function public.add_shift_templates(text, jsonb) to service_role;

-- ── 2. Days off with the client's id, one or many in one statement ───────────

-- p_rows: an array of {id, worker_id, date, reason}, 1 to 1000; each (worker, date) once.
-- Every worker must belong to p_account_id (the proxy checks it first; this is
-- the database's own guard). Returns the stored rows.
create or replace function public.upsert_time_off(p_account_id text, p_rows jsonb)
returns setof public.worker_time_off
language plpgsql
volatile
set search_path = ''
as $$
begin
  if p_account_id is null or p_account_id = '' then
    raise exception 'upsert_time_off: account is required' using errcode = '22023';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 1000 then
    raise exception 'upsert_time_off: 1 to 1000 days off are required' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_rows) as x(worker_id uuid)
    where not exists (select 1 from public.workers w where w.id = x.worker_id and w.account_id = p_account_id)
  ) then
    raise exception 'upsert_time_off: every worker must belong to the account' using errcode = '42501';
  end if;

  return query
  insert into public.worker_time_off as w (id, account_id, worker_id, date, reason)
  select coalesce(x.id, gen_random_uuid()), p_account_id, x.worker_id, x.date, coalesce(x.reason, '')
  from jsonb_to_recordset(p_rows) as x(id uuid, worker_id uuid, date date, reason text)
  on conflict (worker_id, date) do update set reason = excluded.reason
  returning w.*;
end $$;

revoke all on function public.upsert_time_off(text, jsonb) from public, anon, authenticated;
grant execute on function public.upsert_time_off(text, jsonb) to service_role;

-- ── 3. No overlapping availability slots ─────────────────────────────────────

create or replace function private.availability_minutes(p_time text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select split_part(p_time, ':', 1)::integer * 60 + split_part(p_time, ':', 2)::integer
$$;

create or replace function private.worker_availability_no_overlap()
returns trigger
language plpgsql
-- Runs as its owner: the roles that write availability have no access to schema private.
security definer
set search_path = ''
as $$
declare
  new_start integer;
  new_end integer;
  clash record;
begin
  if tg_op = 'UPDATE'
     and new.worker_id = old.worker_id and new.day_of_week = old.day_of_week
     and new.from_time = old.from_time and new.to_time = old.to_time then
    return new;
  end if;

  -- One availability write per account at a time, so the check below sees
  -- every slot a request that held the lock committed.
  perform pg_advisory_xact_lock(hashtextextended('availability:' || new.account_id, 0));

  new_start := private.availability_minutes(new.from_time);
  new_end := private.availability_minutes(new.to_time);
  if new_end <= new_start then
    new_end := new_end + 1440;
  end if;

  select a.from_time, a.to_time into clash
  from public.worker_availability a
  cross join lateral (
    select private.availability_minutes(a.from_time) as s,
           private.availability_minutes(a.to_time)
             + case when private.availability_minutes(a.to_time) <= private.availability_minutes(a.from_time) then 1440 else 0 end as e
  ) other
  where a.worker_id = new.worker_id
    and a.day_of_week = new.day_of_week
    and a.id <> new.id
    -- The same start is the unique key's to refuse (23505), or an upsert's row to update.
    and a.from_time <> new.from_time
    and other.s < new_end
    and new_start < other.e
  order by a.from_time
  limit 1;

  if found then
    raise exception 'This person is already available on % from % to %', new.day_of_week, clash.from_time, clash.to_time
      using errcode = '23P01';
  end if;
  return new;
end $$;

revoke all on function private.worker_availability_no_overlap() from public, anon, authenticated;

drop trigger if exists worker_availability_no_overlap on public.worker_availability;
create trigger worker_availability_no_overlap
  before insert or update of worker_id, day_of_week, from_time, to_time on public.worker_availability
  for each row execute function private.worker_availability_no_overlap();
