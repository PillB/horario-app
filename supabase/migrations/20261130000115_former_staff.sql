-- =============================================================================
-- Former staff: removing a person who has worked keeps their history (CHG-110)
--
-- Before: removing a person with shifts called delete_worker_with_shifts()
-- (20261126000113), which deleted the person and every roster row of theirs,
-- past ones included. Past shifts are the record of who worked: Peru requires
-- employers to keep attendance records for five years (DS 004-2006-TR), and
-- they also feed the forecast history (view forecast_shift_history) and the
-- posting habit (roster.published_at). Deleting them rewrote all three.
--
-- Now:
-- 1. workers.archived_at: null = on the team; a time = former staff since then.
-- 2. remove_worker(account, worker), under the account's roster lock (the one
--    roster_no_overlap takes): deletes the person's shifts from "today" on,
--    keeps earlier ones. If no shift is left, the person had no history and is
--    deleted for real (availability, days off and messages go by cascade).
--    Otherwise the person is archived and their availability is deleted; days
--    off stay (history of absences). Returns the counts.
--    "Today" is per shift, in the IANA zone of the shift's location
--    (roster.location holds a location id), else the account's oldest
--    location, else UTC. The app's question counts with the screen's zone (the
--    account's only location, else the device), so the two agree except for a
--    shift without a location in an account with several locations, near
--    midnight; the result reports the server's counts.
-- 3. restore_worker(account, worker, limit): un-archives a person, behind the
--    lock insert_within_limit takes for people, counting only people on the
--    team, so a restore and an add at the same moment cannot both pass the
--    plan's people limit. Returns {"limited": true} when there is no room.
-- 4. insert_within_limit counts only people on the team (former staff are not
--    in the plan's people limit).
-- 5. Trigger roster_worker_active: a shift cannot be added for former staff,
--    or moved onto them, by any writer (23514; the proxy answers 409).
-- 6. delete_worker_with_shifts() is dropped: an older proxy still calling it
--    during a deploy gets an error and changes nothing, instead of deleting
--    past shifts.
--
-- Service role only. Idempotent: safe to re-run.
-- =============================================================================

alter table public.workers add column if not exists archived_at timestamptz;

comment on column public.workers.archived_at is
  'Null: on the team. Set: former staff since then (remove_worker); kept for their past shifts. Cleared by restore_worker.';

-- ── "Today" for a shift ─────────────────────────────────────────────────────
create or replace function private.business_today(p_account_id text, p_location text)
returns date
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
    return (now() at time zone coalesce(zone, 'UTC'))::date;
  exception when invalid_parameter_value then
    -- A zone the database does not know (newer than its tz data): UTC.
    return (now() at time zone 'UTC')::date;
  end;
end $$;

revoke all on function private.business_today(text, text) from public, anon, authenticated;

-- ── Remove: archive, or delete when there is no history ─────────────────────
create or replace function public.remove_worker(p_account_id text, p_worker_id uuid)
returns jsonb
language plpgsql
volatile
-- Runs as its owner to read "today" through private.business_today (the service role has no
-- access to schema private). Execute is granted to the service role only.
security definer
set search_path = ''
as $$
declare
  removed integer;
  kept integer;
begin
  if p_account_id is null or p_account_id = '' then
    raise exception 'remove_worker: account is required' using errcode = '22023';
  end if;
  if p_worker_id is null then
    raise exception 'remove_worker: worker is required' using errcode = '22023';
  end if;

  -- The roster lock of roster_no_overlap and roster_worker_active: no shift for
  -- this account is added while this runs, so none is left for a former person.
  perform pg_advisory_xact_lock(hashtextextended('roster:' || p_account_id, 0));

  perform 1 from public.workers w where w.id = p_worker_id and w.account_id = p_account_id for update;
  if not found then
    raise exception 'remove_worker: no such worker' using errcode = 'P0002';
  end if;

  with gone as (
    delete from public.roster r
    where r.account_id = p_account_id and r.worker_id = p_worker_id
      and r.date >= private.business_today(p_account_id, r.location)
    returning 1
  )
  select count(*) into removed from gone;

  select count(*) into kept
  from public.roster r
  where r.account_id = p_account_id and r.worker_id = p_worker_id;

  if kept = 0 then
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

-- ── Restore, within the people limit ────────────────────────────────────────
create or replace function public.restore_worker(p_account_id text, p_worker_id uuid, p_limit integer)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  was timestamptz;
  active integer;
  restored jsonb;
begin
  if p_account_id is null or p_account_id = '' then
    raise exception 'restore_worker: account is required' using errcode = '22023';
  end if;
  if p_worker_id is null then
    raise exception 'restore_worker: worker is required' using errcode = '22023';
  end if;

  -- The lock insert_within_limit takes for people: an add and a restore count one after the other.
  perform pg_advisory_xact_lock(hashtextextended('plan_limit:workers:' || p_account_id, 0));

  select w.archived_at into was from public.workers w
  where w.id = p_worker_id and w.account_id = p_account_id
  for update;
  if not found then
    raise exception 'restore_worker: no such worker' using errcode = 'P0002';
  end if;

  if was is not null then
    select count(*)::integer into active
    from public.workers w
    where w.account_id = p_account_id and w.archived_at is null;
    if p_limit is not null and active + 1 > p_limit then
      return jsonb_build_object('limited', true, 'count', active);
    end if;
  end if;

  -- Already on the team (a retry after a lost answer): answered with the row, nothing changes.
  update public.workers w set archived_at = null
  where w.id = p_worker_id and w.account_id = p_account_id and w.archived_at is not null;

  select to_jsonb(w) into restored from public.workers w where w.id = p_worker_id;
  return jsonb_build_object('worker', restored);
end $$;

revoke all on function public.restore_worker(text, uuid, integer) from public, anon, authenticated;
grant execute on function public.restore_worker(text, uuid, integer) to service_role;

-- ── No shifts for former staff ──────────────────────────────────────────────
create or replace function private.roster_worker_active()
returns trigger
language plpgsql
-- Runs as its owner: the roles that write the roster have no access to schema private.
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and new.date = old.date and new.worker_id = old.worker_id and new.template_id = old.template_id then
    return new;
  end if;

  -- Waits for a remove_worker of this account in progress, then reads what it committed.
  perform pg_advisory_xact_lock(hashtextextended('roster:' || new.account_id, 0));

  if exists (
    select 1 from public.workers w
    where w.id = new.worker_id and w.archived_at is not null
  ) then
    raise exception 'This person is former staff. Restore them on the team step before giving them shifts'
      using errcode = '23514';
  end if;
  return new;
end $$;

revoke all on function private.roster_worker_active() from public, anon, authenticated;

drop trigger if exists roster_worker_active on public.roster;
create trigger roster_worker_active
  before insert or update of date, worker_id, template_id on public.roster
  for each row execute function private.roster_worker_active();

-- ── The people limit counts the team only ───────────────────────────────────
-- Same as 20261111000101 except the count: former staff (archived_at set) are left out.
create or replace function public.insert_within_limit(p_table text, p_account_id text, p_limit integer, p_rows jsonb)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  existing integer;
  cols text;
  unknown_key text;
  inserted jsonb;
  batch jsonb;
  keys text[];
begin
  if p_table not in ('workers', 'locations') then
    raise exception 'insert_within_limit: table % is not limited', p_table using errcode = '22023';
  end if;
  if p_account_id is null or p_account_id = '' then
    raise exception 'insert_within_limit: account is required' using errcode = '22023';
  end if;
  batch := case jsonb_typeof(p_rows) when 'array' then p_rows when 'object' then jsonb_build_array(p_rows) end;
  if batch is null or jsonb_array_length(batch) = 0 or jsonb_array_length(batch) > 500 then
    raise exception 'insert_within_limit: 1 to 500 rows are required' using errcode = '22023';
  end if;

  select jsonb_agg(r || jsonb_build_object('account_id', p_account_id)) into batch
  from jsonb_array_elements(batch) as r
  where jsonb_typeof(r) = 'object';
  select array_agg(k order by k) into keys from jsonb_object_keys(batch -> 0) as k;
  if exists (
    select 1 from jsonb_array_elements(batch) as r
    where (select array_agg(k order by k) from jsonb_object_keys(r) as k) is distinct from keys
  ) then
    raise exception 'insert_within_limit: every row needs the same columns' using errcode = '22023';
  end if;

  select k into unknown_key
  from unnest(keys) as k
  where not exists (
    select 1 from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = p_table and c.column_name = k
  )
  limit 1;
  if unknown_key is not null then
    raise exception 'insert_within_limit: % has no column %', p_table, unknown_key using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('plan_limit:' || p_table || ':' || p_account_id, 0));

  execute format(
    'select count(*)::integer from public.%I where account_id = $1%s',
    p_table,
    case when p_table = 'workers' then ' and archived_at is null' else '' end
  ) into existing using p_account_id;
  if p_limit is not null and existing + jsonb_array_length(batch) > p_limit then
    return jsonb_build_object('limited', true, 'count', existing);
  end if;

  select string_agg(quote_ident(k), ', ') into cols from unnest(keys) as k;
  execute format(
    'with added as (insert into public.%1$I as t (%2$s) select %2$s from jsonb_populate_recordset(null::public.%1$I, $1) returning to_jsonb(t) as j) select jsonb_agg(j) from added',
    p_table, cols
  ) into inserted using batch;

  return jsonb_build_object('rows', inserted);
end $$;

revoke all on function public.insert_within_limit(text, text, integer, jsonb) from public, anon, authenticated;
grant execute on function public.insert_within_limit(text, text, integer, jsonb) to service_role;

-- ── The delete that took past shifts with it ────────────────────────────────
drop function if exists public.delete_worker_with_shifts(text, uuid);
