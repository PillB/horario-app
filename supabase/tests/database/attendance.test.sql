-- Attendance (pgTAP, CHG-111). Run with: supabase test db
-- Clock in / out with the database clock, one open entry per person, former
-- staff refused, nothing deleted, corrections with who / when / why and an
-- optimistic lock, a shift with entries kept as planned, remove_worker keeps
-- people with entries.
--
-- now() is the transaction's start, so inside this test a clock in and a
-- clock out would be the same instant: entries are moved back with the
-- triggers off (session_replication_role = replica) where a test needs time
-- to have passed.
begin;
create extension if not exists pgtap with schema extensions;
select plan(52);

insert into public.workers (id, account_id, name, role) values
  ('00000000-0000-0000-0000-0000000003d1', 'acct_at', 'Ana', 'Cook'),
  ('00000000-0000-0000-0000-0000000003d2', 'acct_at', 'Ben', 'Cook'),
  ('00000000-0000-0000-0000-0000000003d3', 'acct_at_other', 'Dan', 'Cook'),
  ('00000000-0000-0000-0000-0000000003d4', 'acct_at', 'Eva', 'Cook'),   -- former staff
  ('00000000-0000-0000-0000-0000000003d5', 'acct_at', 'Fer', 'Cook');   -- entries, no shifts
update public.workers set archived_at = now() where id = '00000000-0000-0000-0000-0000000003d4';
insert into public.shift_templates (id, account_id, name, role, start_time, end_time, coverage) values
  ('00000000-0000-0000-0000-0000000003e1', 'acct_at', 'AM', 'Cook', '08:00', '16:00', 1),
  ('00000000-0000-0000-0000-0000000003e2', 'acct_at_other', 'AM', 'Cook', '08:00', '16:00', 1);
-- Today (UTC: no location): a clock in is only against a shift of today or yesterday (CHG-111 fixes).
insert into public.roster (id, account_id, date, worker_id, template_id, status) values
  ('00000000-0000-0000-0000-0000000003a1', 'acct_at', (now() at time zone 'UTC')::date, '00000000-0000-0000-0000-0000000003d1', '00000000-0000-0000-0000-0000000003e1', 'Published'),
  ('00000000-0000-0000-0000-0000000003a2', 'acct_at', (now() at time zone 'UTC')::date, '00000000-0000-0000-0000-0000000003d2', '00000000-0000-0000-0000-0000000003e1', 'Published'),
  ('00000000-0000-0000-0000-0000000003a3', 'acct_at_other', (now() at time zone 'UTC')::date, '00000000-0000-0000-0000-0000000003d3', '00000000-0000-0000-0000-0000000003e2', 'Published');

-- ── Clock in ────────────────────────────────────────────────────────────────
select is(
  (select (j ->> 'clock_in')::timestamptz from public.attendance_clock_in('acct_at', '00000000-0000-0000-0000-0000000003f1',
    '00000000-0000-0000-0000-0000000003d1', '00000000-0000-0000-0000-0000000003a1', 'user_mgr') as j),
  now(), 'a clock in is stamped with the database clock');
select is(
  (select row(source, created_by, updated_by, roster_id::text, clock_out)::text from public.attendance where id = '00000000-0000-0000-0000-0000000003f1'),
  row('manager', 'user_mgr', 'user_mgr', '00000000-0000-0000-0000-0000000003a1', null::timestamptz)::text,
  'the entry is open, linked to the shift, recorded by the manager');
select ok(
  exists (
    select 1 from pg_locks l
    where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.granted
      and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended('roster:acct_at', 0)
  ),
  'a clock in holds the account''s roster lock (the one remove_worker takes)');
select is(
  (select public.attendance_clock_in('acct_at', '00000000-0000-0000-0000-0000000003f1',
    '00000000-0000-0000-0000-0000000003d1', '00000000-0000-0000-0000-0000000003a1', 'user_mgr') ->> 'id'),
  '00000000-0000-0000-0000-0000000003f1', 'a retry with the same id answers the stored entry');
select is((select count(*)::integer from public.attendance where worker_id = '00000000-0000-0000-0000-0000000003d1'), 1,
  'and adds nothing');
select throws_ok(
  $$select public.attendance_clock_in('acct_at', '00000000-0000-0000-0000-0000000003f1', '00000000-0000-0000-0000-0000000003d2', null, 'user_mgr')$$,
  '23505', 'attendance: this id is already used', 'the same id for another person is refused');
select throws_ok(
  $$select public.attendance_clock_in('acct_at', '00000000-0000-0000-0000-0000000003f2', '00000000-0000-0000-0000-0000000003d1', null, 'user_mgr')$$,
  '23505', 'This person is already clocked in', 'a second open entry for the same person is refused');
select throws_ok(
  $$select public.attendance_clock_in('acct_at', '00000000-0000-0000-0000-0000000003f3', '00000000-0000-0000-0000-0000000003d3', null, 'user_mgr')$$,
  'P0002', 'attendance: no such worker', 'another account''s person is "no such worker"');
select throws_ok(
  $$select public.attendance_clock_in('acct_at', '00000000-0000-0000-0000-0000000003f3', '00000000-0000-0000-0000-0000000003d2', '00000000-0000-0000-0000-0000000003a1', 'user_mgr')$$,
  '22023', 'attendance: the shift belongs to another person', 'a shift of another person is refused');
select throws_ok(
  $$select public.attendance_clock_in('acct_at', '00000000-0000-0000-0000-0000000003f3', '00000000-0000-0000-0000-0000000003d2', '00000000-0000-0000-0000-0000000003a3', 'user_mgr')$$,
  'P0002', 'attendance: no such shift', 'another account''s shift is "no such shift"');
select throws_ok(
  $$select public.attendance_clock_in('acct_at', '00000000-0000-0000-0000-0000000003f3', '00000000-0000-0000-0000-0000000003d4', null, 'user_mgr')$$,
  '23514', 'This person is former staff. Restore them on the team step before clocking them in', 'former staff cannot clock in');
select throws_ok(
  $$select public.attendance_clock_in('acct_at', '00000000-0000-0000-0000-0000000003f3', '00000000-0000-0000-0000-0000000003d2', null, '')$$,
  '22023', 'attendance: id, worker and actor are required', 'the actor is required');
select is(
  (select row(action, changed_by, new_clock_in = now(), old_clock_in)::text from public.attendance_history where attendance_id = '00000000-0000-0000-0000-0000000003f1'),
  row('clock_in', 'user_mgr', true, null::timestamptz)::text, 'the clock in is in the history, with who');

-- ── Clock out ───────────────────────────────────────────────────────────────
set local session_replication_role = replica;
update public.attendance set clock_in = now() - interval '8 hours 5 minutes', updated_at = now() - interval '8 hours'
where id = '00000000-0000-0000-0000-0000000003f1';
set local session_replication_role = origin;

select is(
  (select (j ->> 'clock_out')::timestamptz from public.attendance_clock_out('acct_at', '00000000-0000-0000-0000-0000000003f1', 'user_mgr2') as j),
  now(), 'a clock out is stamped with the database clock');
select is(
  (select public.attendance_clock_out('acct_at', '00000000-0000-0000-0000-0000000003f1', 'user_mgr3') ->> 'updated_by'),
  'user_mgr2', 'a second clock out answers the stored entry and changes nothing');
select is(
  (select array_agg(action || ':' || changed_by order by id) from public.attendance_history where attendance_id = '00000000-0000-0000-0000-0000000003f1'),
  array['clock_in:user_mgr', 'clock_out:user_mgr2'], 'one clock_out row in the history');
select throws_ok(
  $$select public.attendance_clock_out('acct_at_other', '00000000-0000-0000-0000-0000000003f1', 'user_mgr')$$,
  'P0002', 'attendance: no such entry', 'another account cannot clock out this entry');
select lives_ok(
  $$select public.attendance_clock_in('acct_at', '00000000-0000-0000-0000-0000000003f4', '00000000-0000-0000-0000-0000000003d1', null, 'user_mgr')$$,
  'after a clock out the person can clock in again (an entry without a shift)');

-- ── Nothing is deleted, nothing is written around the functions ──────────────
select throws_ok(
  $$delete from public.attendance where id = '00000000-0000-0000-0000-0000000003f1'$$,
  '42501', 'Attendance records are kept for five years and cannot be deleted', 'an entry cannot be deleted, even by the owner');
select throws_ok(
  $$update public.attendance set worker_id = '00000000-0000-0000-0000-0000000003d2' where id = '00000000-0000-0000-0000-0000000003f1'$$,
  '42501', 'attendance: only the times of an entry can change', 'whose entry it is never changes');
select throws_ok(
  $$update public.attendance set clock_out = null where id = '00000000-0000-0000-0000-0000000003f1'$$,
  '22023', 'attendance: a closed entry keeps its exit time', 'a closed entry is never reopened');
select throws_ok(
  $$delete from public.attendance_history$$,
  '42501', 'Attendance history cannot be changed', 'the history cannot be deleted');
select throws_ok(
  $$insert into public.attendance (id, account_id, worker_id, clock_in, created_by, updated_by)
    values ('00000000-0000-0000-0000-0000000003f9', 'acct_at', '00000000-0000-0000-0000-0000000003d1', now() - interval '1 hour', 'x', 'x')$$,
  '23505', null, 'the partial unique index refuses a second open entry for a person, whoever writes it');
select throws_ok(
  $$insert into public.attendance (id, account_id, worker_id, clock_in, clock_out, created_by, updated_by)
    values ('00000000-0000-0000-0000-0000000003f9', 'acct_at', '00000000-0000-0000-0000-0000000003d2', now(), now(), 'x', 'x')$$,
  '23514', null, 'an exit at the entry time is refused (attendance_out_after_in)');

set local role service_role;
select throws_ok(
  $$insert into public.attendance (id, account_id, worker_id, clock_in, created_by, updated_by)
    values ('00000000-0000-0000-0000-0000000003f9', 'acct_at', '00000000-0000-0000-0000-0000000003d2', '2020-01-01', 'x', 'x')$$,
  '42501', null, 'the service role cannot insert an entry with a time of its choice');
select throws_ok(
  $$update public.attendance set clock_in = '2020-01-01' where id = '00000000-0000-0000-0000-0000000003f1'$$,
  '42501', null, 'the service role cannot edit an entry outside a correction');
select throws_ok(
  $$insert into public.attendance_history (account_id, attendance_id, worker_id, action) values ('acct_at', gen_random_uuid(), gen_random_uuid(), 'correct')$$,
  '42501', null, 'the service role cannot write history');
select is((select count(*)::integer from public.attendance where account_id = 'acct_at'), 2, 'the service role reads entries');
reset role;

-- ── Corrections ─────────────────────────────────────────────────────────────
select is(
  public.attendance_correct('acct_at', '00000000-0000-0000-0000-0000000003f1', now() - interval '8 hours', now() - interval '1 minute',
    '2020-01-01T00:00:00Z', 'forgot to clock in', 'user_mgr'),
  '{"conflict": true}'::jsonb, 'a correction of a version that changed since it was read is a conflict');
select throws_ok(
  format($$select public.attendance_correct('acct_at', '00000000-0000-0000-0000-0000000003f1', now() - interval '8 hours', now(), %L, '  ', 'user_mgr')$$,
    (select updated_at from public.attendance where id = '00000000-0000-0000-0000-0000000003f1')),
  '22023', 'attendance: a reason of 1 to 200 characters is required', 'a correction needs a reason');
select throws_ok(
  format($$select public.attendance_correct('acct_at', '00000000-0000-0000-0000-0000000003f1', now() - interval '8 hours', now() + interval '1 hour', %L, 'late', 'user_mgr')$$,
    (select updated_at from public.attendance where id = '00000000-0000-0000-0000-0000000003f1')),
  '23514', 'A corrected time cannot be in the future', 'a corrected time cannot be in the future');
select throws_ok(
  format($$select public.attendance_correct('acct_at', '00000000-0000-0000-0000-0000000003f1', now() - interval '2 hours', now() - interval '2 hours', %L, 'late', 'user_mgr')$$,
    (select updated_at from public.attendance where id = '00000000-0000-0000-0000-0000000003f1')),
  '23514', 'The exit time must be after the entry time', 'an exit at the entry time is refused');
select throws_ok(
  format($$select public.attendance_correct('acct_at', '00000000-0000-0000-0000-0000000003f1', now() - interval '8 hours', null, %L, 'late', 'user_mgr')$$,
    (select updated_at from public.attendance where id = '00000000-0000-0000-0000-0000000003f1')),
  '22023', 'attendance: a closed entry keeps its exit time', 'a correction cannot reopen a closed entry');
-- f4 is open since 5 minutes ago: a correction of f1 that runs into it overlaps; one that ends where it starts does not.
set local session_replication_role = replica;
update public.attendance set clock_in = now() - interval '5 minutes' where id = '00000000-0000-0000-0000-0000000003f4';
set local session_replication_role = origin;
select throws_ok(
  format($$select public.attendance_correct('acct_at', '00000000-0000-0000-0000-0000000003f1', now() - interval '8 hours', now() - interval '1 minute', %L, 'late', 'user_mgr')$$,
    (select updated_at from public.attendance where id = '00000000-0000-0000-0000-0000000003f1')),
  '23P01', 'This correction overlaps another attendance entry of this person', 'a correction cannot overlap another entry of the person');
select is(
  (select (j ->> 'clock_in')::timestamptz from public.attendance_correct('acct_at', '00000000-0000-0000-0000-0000000003f1',
     now() - interval '8 hours', now() - interval '10 minutes',
     (select updated_at from public.attendance where id = '00000000-0000-0000-0000-0000000003f1'), ' forgot to clock in ', 'user_mgr4') as j),
  now() - interval '8 hours', 'a correction with the version read is saved');
select is(
  (select row(action, changed_by, reason, old_clock_in = now() - interval '8 hours 5 minutes', new_clock_in = now() - interval '8 hours',
              old_clock_out = now(), new_clock_out = now() - interval '10 minutes')::text
   from public.attendance_history where attendance_id = '00000000-0000-0000-0000-0000000003f1' and action = 'correct'),
  row('correct', 'user_mgr4', 'forgot to clock in', true, true, true, true)::text,
  'the correction is in the history: who, why, old and new times');
select is(
  (select row(updated_by, corrected_at = now())::text from public.attendance where id = '00000000-0000-0000-0000-0000000003f1'),
  row('user_mgr4', true)::text, 'the entry says who changed it last and that it was corrected');
select is(
  (select corrected_at from public.attendance where id = '00000000-0000-0000-0000-0000000003f4'), null,
  'an entry only clocked in and out is not marked as corrected');
select throws_ok(
  $$update public.attendance set corrected_at = null where id = '00000000-0000-0000-0000-0000000003f1'$$,
  '42501', 'attendance: a correction stays marked', 'the corrected mark cannot be removed');

-- ── A shift with entries stays as planned ───────────────────────────────────
select throws_ok(
  $$delete from public.roster where id = '00000000-0000-0000-0000-0000000003a1'$$,
  '23503', null, 'a shift with entries cannot be deleted');
select throws_ok(
  $$update public.roster set date = '2099-03-03' where id = '00000000-0000-0000-0000-0000000003a1'$$,
  '23514', 'This shift has clock-in records. Its date, person and template stay as they were', 'nor moved to another date');
select lives_ok(
  $$update public.roster set status = 'Draft' where id = '00000000-0000-0000-0000-0000000003a1'$$,
  'its status can still change');
select lives_ok(
  $$update public.roster set date = '2099-03-04' where id = '00000000-0000-0000-0000-0000000003a2'$$,
  'a shift without entries moves as before');

-- ── Removing people: entries are history ────────────────────────────────────
select is(
  public.remove_worker('acct_at', '00000000-0000-0000-0000-0000000003d1'),
  '{"outcome": "archived", "removedShifts": 0, "keptShifts": 1}'::jsonb,
  'a person with an upcoming shift that has entries keeps that shift and is archived');
select lives_ok(
  $$select public.attendance_clock_out('acct_at', '00000000-0000-0000-0000-0000000003f4', 'user_mgr')$$,
  'an entry open when the person was archived can still be clocked out');
set local session_replication_role = replica;
insert into public.attendance (id, account_id, worker_id, clock_in, clock_out, created_by, updated_by)
values ('00000000-0000-0000-0000-0000000003f5', 'acct_at', '00000000-0000-0000-0000-0000000003d5', now() - interval '3 hours', now() - interval '1 hour', 'x', 'x');
set local session_replication_role = origin;
select is(
  (public.remove_worker('acct_at', '00000000-0000-0000-0000-0000000003d5') ->> 'outcome'),
  'archived', 'a person with entries and no shifts is archived, not deleted');
select isnt((select archived_at from public.workers where id = '00000000-0000-0000-0000-0000000003d5'), null, 'and stays stored');
select throws_ok(
  $$delete from public.workers where id = '00000000-0000-0000-0000-0000000003d5'$$,
  '23503', null, 'a person with entries cannot be deleted directly');

-- ── Tenant reads ────────────────────────────────────────────────────────────
set local role authenticated;
set local request.jwt.claims = '{"sub": "acct_at"}';
select is((select count(*)::integer from public.attendance), 3, 'a tenant reads its own entries');
select is((select count(*)::integer from public.attendance_history where account_id <> 'acct_at'), 0, 'and only its own history');
set local request.jwt.claims = '{"sub": "acct_at_other"}';
select is((select count(*)::integer from public.attendance), 0, 'another tenant reads none of them');
select throws_ok(
  $$select public.attendance_clock_in('acct_at_other', gen_random_uuid(), '00000000-0000-0000-0000-0000000003d3', null, 'u')$$,
  '42501', null, 'a signed-in user cannot call the clock functions');
reset role;

select * from finish();
rollback;
