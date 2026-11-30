-- =============================================================================
-- Red-team fixes of CHG-111 (attendance 117, staff requests 118, outbox 119)
--
-- 1. Time off approved with "remove": only shifts from the business's today
--    on (per location, private.business_today) without clock-ins are removed.
--    A past or attended shift is kept and named (needs_choice marks each
--    shift `removable`; the answer gives keptShifts / keptShiftIds). Before,
--    the delete hit the attendance foreign key (23503) or removed past work.
-- 2. Removing a person (remove_worker, or any plain DELETE of a worker row)
--    first closes what was open with them (private.close_worker_requests):
--    an open offer they had accepted is open again for the others; any other
--    open swap they offered, were offered or accepted expires with
--    expired_reason 'person_left'; their pending time-off requests are
--    cancelled; pending claims on them rejected, a confirmed one revoked; on
--    archive their sign-in is unlinked (workers.user_id). The taker CHECK
--    now binds only 'accepted': an approved swap is history and keeps
--    taker_user_id when the taker's row is deleted later (ON DELETE SET NULL
--    made that delete fail with 23514 -> 500).
-- 3. Approving time off never overwrites a day the manager already wrote off
--    (its reason stays); new days take the request's reason, which the proxy
--    shows to managers only.
-- 9. attendance_clock_in against a shift: the shift's date must be today or
--    yesterday in its location's zone (an overnight shift that started
--    yesterday). A shift 40 days ahead was accepted and then frozen.
-- 8. The plan a clock in was made against is kept on the entry
--    (planned_start / planned_end / planned_time_zone, never changed after),
--    so a later template edit does not rewrite the planned hours and late
--    arrivals of work already done. Existing entries get their shift's plan as
--    it is when this migration runs (the best that is known).
-- 11. A reused client id answers the stored row only while it is still the
--    same open request: offer_shift (offered / accepted, same shift and
--    target), request_time_off (pending, same dates), claim_worker; else
--    staff_request:REQUEST_ID_USED. attendance_clock_in answers a retry only
--    while the entry is open; a closed one raises "This clock in was already
--    saved and clocked out".
-- 12. public.purge_attendance(p_older_than): deletes entries closed and last
--    changed more than p_older_than ago (at least 5 years, DS 004-2006-TR
--    art. 6) with their history. Service role only. Nothing calls it on a
--    schedule: it is run by hand (or a job set up later).
-- Locks: offer_shift, respond_to_swap and decide_worker_claim take the
--    roster lock first, as remove_worker does, so they cannot form a row-lock
--    cycle with it (remove_worker locks the worker row, then swap and claim
--    rows; these functions locked the swap / claim row, then waited on the
--    worker row through the foreign key). remove_worker and request_time_off
--    take staff_requests:<account> after it. expire_shift_swaps skips rows
--    another transaction holds (FOR UPDATE SKIP LOCKED); it runs on every
--    list and must not wait on, or deadlock with, a write.
--
-- Idempotent: safe to re-run.
-- =============================================================================

-- ── Helpers ──────────────────────────────────────────────────────────────────

-- The IANA zone of a roster location (a location id), else the account's
-- oldest location, else UTC; a zone the database does not know is UTC. The
-- same choice as private.business_today and private.local_now.
create or replace function private.business_zone(p_account_id text, p_location text)
returns text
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
    perform now() at time zone coalesce(zone, 'UTC');
    return coalesce(zone, 'UTC');
  exception when invalid_parameter_value then
    return 'UTC';
  end;
end $$;

revoke all on function private.business_zone(text, text) from public, anon, authenticated;

-- ── Swaps: a reason for a person who left; the taker CHECK ───────────────────

alter table public.shift_swap_requests drop constraint if exists shift_swap_requests_expired_reason_check;
alter table public.shift_swap_requests add constraint shift_swap_requests_expired_reason_check
  check (expired_reason in ('started', 'shift_changed', 'person_left'));

-- An accepted request needs its taker; an approved one is history and keeps
-- taker_user_id when the taker's row is deleted later (ON DELETE SET NULL).
alter table public.shift_swap_requests drop constraint if exists shift_swap_requests_taker;
alter table public.shift_swap_requests add constraint shift_swap_requests_taker
  check (status <> 'accepted' or taker_worker_id is not null);

-- ── 2. What was open with a person who leaves ───────────────────────────────

create or replace function private.close_worker_requests(p_account_id text, p_worker_id uuid)
returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  -- An open offer this person had accepted: open again for the others.
  update public.shift_swap_requests q
     set status = 'offered', taker_worker_id = null, taker_user_id = null, updated_at = now()
   where q.account_id = p_account_id and q.status = 'accepted'
     and q.taker_worker_id = p_worker_id and q.target_worker_id is null and q.from_worker_id <> p_worker_id;
  -- Any other open swap they offered, were offered or accepted.
  update public.shift_swap_requests q
     set status = 'expired', expired_reason = 'person_left', updated_at = now()
   where q.account_id = p_account_id and q.status in ('offered', 'accepted')
     and p_worker_id in (q.from_worker_id, q.target_worker_id, q.taker_worker_id);
  update public.time_off_requests r
     set status = 'cancelled', updated_at = now()
   where r.account_id = p_account_id and r.worker_id = p_worker_id and r.status = 'pending';
  update public.worker_claims c
     set status = case when c.status = 'pending' then 'rejected' else 'revoked' end,
         decided_at = now(), updated_at = now()
   where c.account_id = p_account_id and c.worker_id = p_worker_id and c.status in ('pending', 'confirmed');
end $$;

revoke all on function private.close_worker_requests(text, uuid) from public, anon, authenticated;

-- A plain DELETE of a worker row (outside remove_worker) closes them too.
create or replace function private.workers_close_requests()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.close_worker_requests(old.account_id, old.id);
  return old;
end $$;

revoke all on function private.workers_close_requests() from public, anon, authenticated;

drop trigger if exists workers_close_requests on public.workers;
create trigger workers_close_requests
  before delete on public.workers
  for each row execute function private.workers_close_requests();

-- remove_worker: as 20261130000117, plus: the staff-request lock, open
-- requests closed, and the sign-in unlinked on archive.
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

  -- Lock order of every function: roster, then staff_requests, then rows.
  perform pg_advisory_xact_lock(hashtextextended('roster:' || p_account_id, 0));
  perform pg_advisory_xact_lock(hashtextextended('staff_requests:' || p_account_id, 0));

  perform 1 from public.workers w where w.id = p_worker_id and w.account_id = p_account_id for update;
  if not found then
    raise exception 'remove_worker: no such worker' using errcode = 'P0002';
  end if;

  perform private.close_worker_requests(p_account_id, p_worker_id);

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

  update public.workers w set archived_at = coalesce(w.archived_at, now()), user_id = null
  where w.id = p_worker_id and w.account_id = p_account_id;
  delete from public.worker_availability a where a.worker_id = p_worker_id and a.account_id = p_account_id;
  return jsonb_build_object('outcome', 'archived', 'removedShifts', removed, 'keptShifts', kept);
end $$;

revoke all on function public.remove_worker(text, uuid) from public, anon, authenticated;
grant execute on function public.remove_worker(text, uuid) to service_role;

-- ── 1 + 3. Deciding time off ────────────────────────────────────────────────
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
  removable uuid[];
  kept_ids uuid[] := '{}';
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

  -- The roster lock: no shift is added or clocked in for this account while
  -- the shifts in the range are read and, on 'remove', deleted.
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

  -- A shift can be removed when it is from the business's today on (its
  -- location's zone) and has no clock-in: past work and attended shifts are
  -- the record of what happened.
  select coalesce(array_agg(s.id order by s.date, s.id), '{}'),
         coalesce(array_agg(s.id order by s.date, s.id) filter (where s.removable), '{}'),
         coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'date', s.date, 'templateId', s.template_id, 'status', s.status,
                                               'removable', s.removable) order by s.date, s.id), '[]')
    into shift_ids, removable, shifts
  from (
    select x.id, x.date, x.template_id, x.status,
           x.date >= private.business_today(p_account_id, x.location)
             and not exists (select 1 from public.attendance a where a.roster_id = x.id) as removable
    from public.roster x
    where x.account_id = p_account_id and x.worker_id = r.worker_id
      and x.date between r.start_date and r.end_date
  ) s;

  if cardinality(shift_ids) > 0 and (
       p_shift_action is null
       or p_shift_ids is null
       or not (shift_ids @> p_shift_ids and p_shift_ids @> shift_ids)
     ) then
    return jsonb_build_object('outcome', 'needs_choice', 'request', to_jsonb(r), 'shifts', shifts);
  end if;

  -- A day already off keeps its id and its reason (the manager's); a new day takes the request's.
  insert into public.worker_time_off (account_id, worker_id, date, reason)
  select p_account_id, r.worker_id, d::date, r.reason
  from generate_series(r.start_date, r.end_date, interval '1 day') as d
  on conflict (worker_id, date) do nothing;
  days := r.end_date - r.start_date + 1;

  if cardinality(shift_ids) > 0 and p_shift_action = 'remove' then
    delete from public.roster s where s.account_id = p_account_id and s.id = any (removable);
    get diagnostics removed = row_count;
    select coalesce(array_agg(x order by x), '{}') into kept_ids
    from unnest(shift_ids) as x where not (x = any (removable));
  end if;

  update public.time_off_requests x
     set status = 'approved', manager_note = coalesce(left(btrim(p_note), 200), ''),
         shift_action = case when cardinality(shift_ids) > 0 then p_shift_action end,
         decided_by = p_manager_id, decided_at = now(), updated_at = now()
   where x.id = r.id
  returning * into r;
  return jsonb_build_object('outcome', 'approved', 'request', to_jsonb(r), 'daysOff', days, 'removedShifts', removed,
                            'keptShifts', cardinality(kept_ids), 'keptShiftIds', to_jsonb(kept_ids), 'replayed', false);
end $$;

-- ── 11. Reused ids; lock order ───────────────────────────────────────────────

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

  perform pg_advisory_xact_lock(hashtextextended('staff_requests:' || p_account_id, 0));

  if exists (select 1 from public.workers x where x.account_id = p_account_id and x.user_id = p_user_id) then
    perform private.staff_request_fail('CLAIM_ALREADY_LINKED');
  end if;

  select * into open_claim from public.worker_claims c
  where c.account_id = p_account_id and c.user_id = p_user_id and c.status = 'pending';
  if found then
    -- A retry (or the same claim pressed again with a new id): the open claim.
    if open_claim.worker_id = p_worker_id then
      return to_jsonb(open_claim);
    end if;
    perform private.staff_request_fail('CLAIM_PENDING_OTHER');
  end if;

  -- The id of a claim that is over (or someone else's): not this request.
  if exists (select 1 from public.worker_claims c where c.id = p_id) then
    perform private.staff_request_fail('REQUEST_ID_USED');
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

-- As 20261130000118, with the roster lock first (the order remove_worker keeps).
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
  perform pg_advisory_xact_lock(hashtextextended('roster:' || p_account_id, 0));
  perform pg_advisory_xact_lock(hashtextextended('staff_requests:' || p_account_id, 0));

  select * into c from public.worker_claims x where x.id = p_id and x.account_id = p_account_id for update;
  if not found then
    perform private.staff_request_fail('REQUEST_NOT_FOUND');
  end if;
  if c.status <> 'pending' then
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

-- As 20261130000118, except: the lock is taken before the person is read (a
-- person removed meanwhile is seen as removed), and a reused id answers only
-- the same pending request.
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
  perform pg_advisory_xact_lock(hashtextextended('staff_requests:' || p_account_id, 0));
  w := private.linked_worker(p_account_id, p_user_id);

  select * into existing from public.time_off_requests x where x.id = p_id;
  if found then
    if existing.account_id <> p_account_id or existing.requested_by <> p_user_id then
      perform private.staff_request_fail('REQUEST_NOT_FOUND');
    end if;
    if existing.status = 'pending' and existing.start_date = p_start and existing.end_date = p_end then
      return to_jsonb(existing);
    end if;
    perform private.staff_request_fail('REQUEST_ID_USED');
  end if;

  if p_end < p_start or p_end - p_start >= 62 then
    perform private.staff_request_fail('TIME_OFF_RANGE');
  end if;
  if p_start < private.business_today(p_account_id, '') then
    perform private.staff_request_fail('TIME_OFF_PAST');
  end if;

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

-- As 20261130000118, except: the roster lock first; a reused id answers only
-- the same open offer.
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
  perform pg_advisory_xact_lock(hashtextextended('roster:' || p_account_id, 0));
  w := private.linked_worker(p_account_id, p_user_id);

  select * into existing from public.shift_swap_requests x where x.id = p_id;
  if found then
    if existing.account_id <> p_account_id or existing.requested_by <> p_user_id then
      perform private.staff_request_fail('REQUEST_NOT_FOUND');
    end if;
    if existing.status in ('offered', 'accepted') and existing.roster_id = p_roster_id
       and existing.target_worker_id is not distinct from p_target_worker_id then
      return to_jsonb(existing);
    end if;
    perform private.staff_request_fail('REQUEST_ID_USED');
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

-- As 20261130000118, with the roster lock first.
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
  perform pg_advisory_xact_lock(hashtextextended('roster:' || p_account_id, 0));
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

-- As 20261130000118, except rows another transaction holds are skipped (they
-- are expired on the next pass): a list never waits on, or deadlocks with, a write.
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
  perform pg_advisory_xact_lock(hashtextextended('staff_requests:expire:' || p_account_id, 0));
  update public.shift_swap_requests x
     set status = 'expired', expired_reason = 'started', updated_at = now()
   where x.id in (
     select q.id from public.shift_swap_requests q
      where q.account_id = p_account_id
        and q.status in ('offered', 'accepted')
        and q.shift_date <= (now() at time zone 'UTC')::date + 1
        and private.shift_started(p_account_id, q.shift_date, q.shift_template_id, q.shift_location)
      for update skip locked);
  get diagnostics n = row_count;
  return n;
end $$;

-- ── 8 + 9 + 11. Attendance ───────────────────────────────────────────────────

alter table public.attendance add column if not exists planned_start text;
alter table public.attendance add column if not exists planned_end text;
alter table public.attendance add column if not exists planned_time_zone text;

comment on column public.attendance.planned_start is
  'The shift''s start (HH:MM, its template) when the person clocked in against it; never changed after (CHG-111).';

-- As 20261130000117, plus: the plan of an entry is set once and never changed;
-- public.purge_attendance may delete (horario.purge = 'attendance').
create or replace function private.attendance_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('horario.purge', true) = 'attendance' then
      return old;
    end if;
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
  if (old.planned_start is not null and new.planned_start is distinct from old.planned_start)
     or (old.planned_end is not null and new.planned_end is distinct from old.planned_end)
     or (old.planned_time_zone is not null and new.planned_time_zone is distinct from old.planned_time_zone) then
    raise exception 'attendance: the plan of an entry never changes' using errcode = '42501';
  end if;
  if old.clock_out is not null and new.clock_out is null then
    raise exception 'attendance: a closed entry keeps its exit time' using errcode = '22023';
  end if;
  return new;
end $$;

create or replace function private.attendance_history_frozen()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and current_setting('horario.purge', true) = 'attendance' then
    return old;
  end if;
  raise exception 'Attendance history cannot be changed' using errcode = '42501';
end $$;

-- Entries made before this migration: their shift's plan as it is now.
update public.attendance a
   set planned_start = t.start_time,
       planned_end = t.end_time,
       planned_time_zone = private.business_zone(a.account_id, r.location)
  from public.roster r
  join public.shift_templates t on t.id = r.template_id
 where a.roster_id = r.id and a.planned_start is null;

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
  shift record;
  today date;
  zone text;
  plan_start text;
  plan_end text;
begin
  if p_account_id is null or p_account_id = '' then
    raise exception 'attendance: account is required' using errcode = '22023';
  end if;
  if p_id is null or p_worker_id is null or p_actor is null or p_actor = '' then
    raise exception 'attendance: id, worker and actor are required' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('roster:' || p_account_id, 0));

  -- A retry after a lost answer: the same id is the same entry, while it is open.
  select * into stored from public.attendance a where a.id = p_id;
  if found then
    if stored.account_id = p_account_id and stored.worker_id = p_worker_id
       and stored.roster_id is not distinct from p_roster_id then
      if stored.clock_out is null then
        return to_jsonb(stored);
      end if;
      raise exception 'This clock in was already saved and clocked out' using errcode = '23505';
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
    select r.worker_id, r.date, r.location, t.start_time, t.end_time into shift
    from public.roster r
    join public.shift_templates t on t.id = r.template_id
    where r.id = p_roster_id and r.account_id = p_account_id;
    if not found then
      raise exception 'attendance: no such shift' using errcode = 'P0002';
    end if;
    if shift.worker_id <> p_worker_id then
      raise exception 'attendance: the shift belongs to another person' using errcode = '22023';
    end if;
    -- Today's shift, or yesterday's (an overnight shift, or a late clock in).
    today := private.business_today(p_account_id, shift.location);
    if shift.date not between today - 1 and today then
      raise exception 'Clock in against a shift of today or yesterday' using errcode = '23514';
    end if;
    zone := private.business_zone(p_account_id, shift.location);
    plan_start := shift.start_time;
    plan_end := shift.end_time;
  end if;

  if exists (select 1 from public.attendance a where a.worker_id = p_worker_id and a.clock_out is null) then
    raise exception 'This person is already clocked in' using errcode = '23505';
  end if;

  perform set_config('horario.actor', p_actor, true);
  insert into public.attendance (id, account_id, worker_id, roster_id, clock_in, created_by, updated_by,
                                 planned_start, planned_end, planned_time_zone)
  values (p_id, p_account_id, p_worker_id, p_roster_id, now(), p_actor, p_actor,
          plan_start, plan_end, zone)
  returning * into stored;
  perform set_config('horario.actor', '', true);
  return to_jsonb(stored);
end $$;

revoke all on function public.attendance_clock_in(text, uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.attendance_clock_in(text, uuid, uuid, uuid, text) to service_role;

-- ── 12. Purge after the legal retention ─────────────────────────────────────
-- Deletes entries closed and last changed more than p_older_than ago, with
-- their history. DS 004-2006-TR art. 6 keeps records five years; anything
-- shorter is refused. Not scheduled: run by the service role when decided.
create or replace function public.purge_attendance(p_older_than interval)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  cutoff timestamptz;
  n integer;
begin
  if p_older_than is null or p_older_than < interval '5 years' then
    raise exception 'purge_attendance: records are kept at least 5 years' using errcode = '22023';
  end if;
  cutoff := now() - p_older_than;
  perform set_config('horario.purge', 'attendance', true);
  delete from public.attendance_history h
   where h.attendance_id in (
     select a.id from public.attendance a
      where a.clock_out is not null and a.clock_out < cutoff and a.updated_at < cutoff);
  delete from public.attendance a
   where a.clock_out is not null and a.clock_out < cutoff and a.updated_at < cutoff;
  get diagnostics n = row_count;
  perform set_config('horario.purge', '', true);
  return n;
end $$;

comment on function public.purge_attendance(interval) is
  'Deletes attendance entries (and their history) closed and last changed more than p_older_than ago; at least 5 years (DS 004-2006-TR art. 6). Service role only; not scheduled.';

-- ── Grants: the proxy (service role) only ────────────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.claim_worker(text, text, uuid, uuid)',
    'public.decide_worker_claim(text, text, uuid, boolean)',
    'public.request_time_off(text, text, uuid, date, date, text)',
    'public.decide_time_off_request(text, text, uuid, boolean, text, text, uuid[])',
    'public.expire_shift_swaps(text)',
    'public.offer_shift(text, text, uuid, uuid, uuid, text)',
    'public.respond_to_swap(text, text, uuid, boolean)',
    'public.purge_attendance(interval)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
