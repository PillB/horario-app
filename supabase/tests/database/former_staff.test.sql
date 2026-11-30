-- Former staff (pgTAP, CHG-110). Run with: supabase test db
-- Removing a person who has worked keeps their past shifts and archives them;
-- their shifts from today on go. A person with no past shift is deleted.
-- Former staff are not in the people limit and get no new shifts; a restore
-- is refused when the team is full.
begin;
create extension if not exists pgtap with schema extensions;
select plan(42);

-- Two locations 25 hours apart: Pago Pago's today is always Kiritimati's yesterday.
insert into public.locations (id, account_id, name, country_code, jurisdiction_code, time_zone, industry, confirmed_by, created_at) values
  ('00000000-0000-0000-0000-0000000002c1', 'acct_fs', 'Kiritimati', 'KI', 'KI', 'Pacific/Kiritimati', 'retail', 'u', now() - interval '2 days'),
  ('00000000-0000-0000-0000-0000000002c2', 'acct_fs', 'Pago Pago',  'AS', 'AS', 'Pacific/Pago_Pago',  'retail', 'u', now() - interval '1 day');

insert into public.workers (id, account_id, name, role) values
  ('00000000-0000-0000-0000-0000000002d1', 'acct_fs', 'Ana', 'Cook'),   -- past and upcoming shifts
  ('00000000-0000-0000-0000-0000000002d2', 'acct_fs', 'Ben', 'Cook'),   -- upcoming shifts only
  ('00000000-0000-0000-0000-0000000002d3', 'acct_fs', 'Cora', 'Cook'),  -- no shifts
  ('00000000-0000-0000-0000-0000000002d4', 'acct_fs_other', 'Dan', 'Cook'),
  ('00000000-0000-0000-0000-0000000002d5', 'acct_fs', 'Eva', 'Cook'),   -- zone boundary
  ('00000000-0000-0000-0000-0000000002d6', 'acct_fs', 'Fer', 'Cook');   -- zone boundary
insert into public.shift_templates (id, account_id, name, role, start_time, end_time, coverage) values
  ('00000000-0000-0000-0000-0000000002e1', 'acct_fs', 'AM', 'Cook', '08:00', '16:00', 1),
  ('00000000-0000-0000-0000-0000000002e2', 'acct_fs_other', 'AM', 'Cook', '08:00', '16:00', 1);

-- Rows go in without the roster triggers, so this transaction holds no roster lock before remove_worker.
set local session_replication_role = replica;
insert into public.roster (id, account_id, date, worker_id, template_id, status, location) values
  ('00000000-0000-0000-0000-0000000002a1', 'acct_fs', '2020-01-06', '00000000-0000-0000-0000-0000000002d1', '00000000-0000-0000-0000-0000000002e1', 'Published', ''),
  ('00000000-0000-0000-0000-0000000002a2', 'acct_fs', '2020-01-07', '00000000-0000-0000-0000-0000000002d1', '00000000-0000-0000-0000-0000000002e1', 'Published', ''),
  ('00000000-0000-0000-0000-0000000002a3', 'acct_fs', '2099-01-05', '00000000-0000-0000-0000-0000000002d1', '00000000-0000-0000-0000-0000000002e1', 'Draft', ''),
  ('00000000-0000-0000-0000-0000000002a4', 'acct_fs', '2099-01-05', '00000000-0000-0000-0000-0000000002d2', '00000000-0000-0000-0000-0000000002e1', 'Draft', ''),
  ('00000000-0000-0000-0000-0000000002a5', 'acct_fs_other', '2099-01-05', '00000000-0000-0000-0000-0000000002d4', '00000000-0000-0000-0000-0000000002e2', 'Draft', ''),
  -- Eva: a shift on Pago Pago's today, at Kiritimati, where that date is already yesterday: past, kept.
  ('00000000-0000-0000-0000-0000000002a6', 'acct_fs', (now() at time zone 'Pacific/Pago_Pago')::date, '00000000-0000-0000-0000-0000000002d5', '00000000-0000-0000-0000-0000000002e1', 'Published', '00000000-0000-0000-0000-0000000002c1'),
  -- Fer: the same date at Pago Pago, where it is today: not worked yet, removed. And one past shift.
  ('00000000-0000-0000-0000-0000000002a7', 'acct_fs', (now() at time zone 'Pacific/Pago_Pago')::date, '00000000-0000-0000-0000-0000000002d6', '00000000-0000-0000-0000-0000000002e1', 'Published', '00000000-0000-0000-0000-0000000002c2'),
  ('00000000-0000-0000-0000-0000000002a8', 'acct_fs', '2020-01-06', '00000000-0000-0000-0000-0000000002d6', '00000000-0000-0000-0000-0000000002e1', 'Published', '');
set local session_replication_role = origin;

insert into public.worker_availability (account_id, worker_id, day_of_week, from_time, to_time) values
  ('acct_fs', '00000000-0000-0000-0000-0000000002d1', 'Mon', '08:00', '16:00');
insert into public.worker_time_off (account_id, worker_id, date) values
  ('acct_fs', '00000000-0000-0000-0000-0000000002d1', '2020-01-08');

-- ── Another account's person: nothing changes ────────────────────────────────
select throws_ok(
  $$select public.remove_worker('acct_fs', '00000000-0000-0000-0000-0000000002d4')$$,
  'P0002', 'remove_worker: no such worker', 'another account''s person is "no such worker"');
select is(
  (select count(*)::integer from public.roster where worker_id = '00000000-0000-0000-0000-0000000002d4'),
  1, 'and their shift is untouched');
select throws_ok(
  $$select public.remove_worker('', '00000000-0000-0000-0000-0000000002d1')$$,
  '22023', 'remove_worker: account is required', 'an account is required');

-- ── The roster lock ──────────────────────────────────────────────────────────
create temporary table roster_lock_held as
select exists (
  select 1 from pg_locks l
  where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.granted
    and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended('roster:acct_fs', 0)
) as before_call;

-- ── A person who has worked: archived, past kept, upcoming removed ──────────
select is(
  public.remove_worker('acct_fs', '00000000-0000-0000-0000-0000000002d1'),
  '{"outcome": "archived", "removedShifts": 1, "keptShifts": 2}'::jsonb,
  'Ana is archived: 1 upcoming shift removed, 2 past shifts kept');
select ok(not (select before_call from roster_lock_held), 'the roster lock was not held before the call');
select ok(
  exists (
    select 1 from pg_locks l
    where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.granted
      and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended('roster:acct_fs', 0)
  ),
  'remove_worker holds the account''s roster lock (the one roster_no_overlap takes)');
select isnt(
  (select archived_at from public.workers where id = '00000000-0000-0000-0000-0000000002d1'),
  null, 'Ana is still stored, with archived_at set');
select is(
  (select array_agg(id::text order by id) from public.roster where worker_id = '00000000-0000-0000-0000-0000000002d1'),
  array['00000000-0000-0000-0000-0000000002a1', '00000000-0000-0000-0000-0000000002a2'],
  'her two past shifts stay');
select is(
  (select count(*)::integer from public.worker_availability where worker_id = '00000000-0000-0000-0000-0000000002d1'),
  0, 'her availability is deleted');
select is(
  (select count(*)::integer from public.worker_time_off where worker_id = '00000000-0000-0000-0000-0000000002d1'),
  1, 'her day off stays (history of absences)');
select is(
  (select count(*)::integer from public.roster where id = '00000000-0000-0000-0000-0000000002a4'),
  1, 'another person''s shift on the same slot stays');
select is(
  public.remove_worker('acct_fs', '00000000-0000-0000-0000-0000000002d1'),
  '{"outcome": "archived", "removedShifts": 0, "keptShifts": 2}'::jsonb,
  'a second call (a retry) changes nothing and answers the same state');

-- ── The proxy's role can run it ──────────────────────────────────────────────
set local role service_role;
select lives_ok(
  $$select public.remove_worker('acct_fs', '00000000-0000-0000-0000-0000000002d1')$$,
  'the service role (the proxy) can call remove_worker, which reads schema private');
reset role;

-- ── "Today" is the shift location's date ─────────────────────────────────────
select is(
  public.remove_worker('acct_fs', '00000000-0000-0000-0000-0000000002d5') ->> 'outcome',
  'archived', 'Eva''s shift dated Pago Pago''s today at Kiritimati is already past there: kept, archived');
select is(
  (select count(*)::integer from public.roster where id = '00000000-0000-0000-0000-0000000002a6'),
  1, 'and the shift is still there');
select is(
  public.remove_worker('acct_fs', '00000000-0000-0000-0000-0000000002d6'),
  '{"outcome": "archived", "removedShifts": 1, "keptShifts": 1}'::jsonb,
  'Fer''s shift on the same date at Pago Pago is today there: removed; his 2020 shift is kept');
select is(
  private.business_today('acct_fs', ''),
  (now() at time zone 'Pacific/Kiritimati')::date,
  'a shift without a location uses the account''s oldest location');
select is(
  private.business_today('acct_fs_none', ''),
  (now() at time zone 'UTC')::date,
  'an account without locations uses UTC');

-- ── No history: deleted for real ─────────────────────────────────────────────
select is(
  public.remove_worker('acct_fs', '00000000-0000-0000-0000-0000000002d2'),
  '{"outcome": "deleted", "removedShifts": 1, "keptShifts": 0}'::jsonb,
  'Ben had only an upcoming shift: it goes and so does he');
select is(
  (select count(*)::integer from public.workers where id = '00000000-0000-0000-0000-0000000002d2'),
  0, 'Ben is gone');
select is(
  public.remove_worker('acct_fs', '00000000-0000-0000-0000-0000000002d3') ->> 'outcome',
  'deleted', 'Cora had no shifts: deleted');
select throws_ok(
  $$delete from public.workers where id = '00000000-0000-0000-0000-0000000002d1'$$,
  '23503', null, 'a plain delete of a former person with past shifts is still refused');

-- ── No new shifts for former staff ───────────────────────────────────────────
select throws_ok(
  $$insert into public.roster (account_id, date, worker_id, template_id) values ('acct_fs', '2099-02-01', '00000000-0000-0000-0000-0000000002d1', '00000000-0000-0000-0000-0000000002e1')$$,
  '23514', 'This person is former staff. Restore them on the team step before giving them shifts',
  'a new shift for a former person is refused');
select throws_ok(
  $$update public.roster set date = '2020-02-03' where id = '00000000-0000-0000-0000-0000000002a1'$$,
  '23514', null, 'moving a former person''s past shift is refused too');
select lives_ok(
  $$update public.roster set status = 'Draft' where id = '00000000-0000-0000-0000-0000000002a2'$$,
  'a status change on their past shift is allowed (no date, person or template change)');
select throws_ok(
  $$select public.apply_auto_assign('u', 'acct_fs', null, '[{"id": "00000000-0000-0000-0000-0000000002b1", "date": "2099-02-02", "worker_id": "00000000-0000-0000-0000-0000000002d1", "template_id": "00000000-0000-0000-0000-0000000002e1"}]'::jsonb)$$,
  '23514', null, 'an auto-schedule batch with a former person is refused');

-- ── The people limit counts the team only ────────────────────────────────────
-- acct_fs now has Ana, Eva and Fer archived and no one on the team.
select is(
  public.insert_within_limit('workers', 'acct_fs', 1, '{"name": "Gil", "role": "Cook"}'::jsonb) ? 'rows',
  true, 'with three former people and a limit of 1, one new person fits');
select is(
  public.insert_within_limit('workers', 'acct_fs', 1, '{"name": "Hal", "role": "Cook"}'::jsonb),
  '{"limited": true, "count": 1}'::jsonb, 'a second is over the limit: former staff were not counted, Gil was');

-- ── Restore ──────────────────────────────────────────────────────────────────
select is(
  public.restore_worker('acct_fs', '00000000-0000-0000-0000-0000000002d1', 1),
  '{"limited": true, "count": 1}'::jsonb, 'restoring Ana with a full team (1 of 1) is refused');
select isnt(
  (select archived_at from public.workers where id = '00000000-0000-0000-0000-0000000002d1'),
  null, 'and she stays former staff');
select is(
  public.restore_worker('acct_fs', '00000000-0000-0000-0000-0000000002d1', 2) #>> '{worker,archived_at}',
  null, 'with room (limit 2) she is restored');
select is(
  public.restore_worker('acct_fs', '00000000-0000-0000-0000-0000000002d1', 2) #>> '{worker,name}',
  'Ana', 'restoring someone already on the team answers with the row (a retry), even at the limit');
select lives_ok(
  $$insert into public.roster (account_id, date, worker_id, template_id) values ('acct_fs', '2099-02-01', '00000000-0000-0000-0000-0000000002d1', '00000000-0000-0000-0000-0000000002e1')$$,
  'a restored person can be given shifts again');
select is(
  public.restore_worker('acct_fs', '00000000-0000-0000-0000-0000000002d5', null) #>> '{worker,name}',
  'Eva', 'a plan without a people limit (null) restores');
select throws_ok(
  $$select public.restore_worker('acct_fs', '00000000-0000-0000-0000-0000000002d4', null)$$,
  'P0002', 'restore_worker: no such worker', 'another account''s person cannot be restored');
select ok(
  exists (
    select 1 from pg_locks l
    where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.granted
      and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended('plan_limit:workers:acct_fs', 0)
  ),
  'restore_worker holds the people-limit lock of insert_within_limit');

-- ── Who may call them ────────────────────────────────────────────────────────
select ok(not has_function_privilege('authenticated', 'public.remove_worker(text, uuid)', 'execute'), 'authenticated cannot remove');
select ok(not has_function_privilege('anon', 'public.remove_worker(text, uuid)', 'execute'), 'anon cannot remove');
select ok(has_function_privilege('service_role', 'public.remove_worker(text, uuid)', 'execute'), 'the proxy''s service role can remove');
select ok(not has_function_privilege('authenticated', 'public.restore_worker(text, uuid, integer)', 'execute'), 'authenticated cannot restore');
select ok(has_function_privilege('service_role', 'public.restore_worker(text, uuid, integer)', 'execute'), 'the proxy''s service role can restore');
select hasnt_function('public', 'delete_worker_with_shifts', array['text', 'uuid'], 'the delete that took past shifts is gone');

select * from finish();
rollback;
