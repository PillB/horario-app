-- Red-team fixes of CHG-111 (pgTAP). Run with: supabase test db
-- 20261130000120_chg111_fixes.sql: time off "remove" keeps past and attended
-- shifts, removing a person closes their requests, approving keeps a manager's
-- day-off reason, a clock in only against a shift of today or yesterday with
-- the plan snapshotted, a reused client id answers only the same open row, the
-- 5-year attendance purge.
--
-- No location: business "today" is the UTC date (private.business_today).
begin;
create extension if not exists pgtap with schema extensions;
select plan(48);

-- ── Fixtures ─────────────────────────────────────────────────────────────────
insert into public.workers (id, account_id, name, role, user_id) values
  ('00000000-0000-0000-0000-00000000c101', 'acct_c111', 'Ana', 'Cook', 'u_ana'),
  ('00000000-0000-0000-0000-00000000c102', 'acct_c111', 'Ben', 'Cook', 'u_ben'),
  ('00000000-0000-0000-0000-00000000c103', 'acct_c111', 'Cai', 'Cook', 'u_cai'),
  ('00000000-0000-0000-0000-00000000c104', 'acct_c111', 'Dan', 'Cook', null),
  ('00000000-0000-0000-0000-00000000c105', 'acct_c111', 'Eli', 'Cook', 'u_eli'),
  ('00000000-0000-0000-0000-00000000c106', 'acct_c111', 'Fay', 'Cook', 'u_fay');
insert into public.shift_templates (id, account_id, name, role, start_time, end_time, coverage) values
  ('00000000-0000-0000-0000-00000000c201', 'acct_c111', 'AM', 'Cook', '08:00', '16:00', 1),
  ('00000000-0000-0000-0000-00000000c202', 'acct_c111', 'PM', 'Cook', '16:00', '23:00', 1);

-- Ana: R1 yesterday, R2 today (with a clock in), R3 tomorrow (published, told).
set local session_replication_role = replica;
insert into public.roster (id, account_id, date, worker_id, template_id, status, notified, published_at) values
  ('00000000-0000-0000-0000-00000000c301', 'acct_c111', (now() at time zone 'UTC')::date - 1, '00000000-0000-0000-0000-00000000c101', '00000000-0000-0000-0000-00000000c201', 'Published', true, now()),
  ('00000000-0000-0000-0000-00000000c302', 'acct_c111', (now() at time zone 'UTC')::date, '00000000-0000-0000-0000-00000000c101', '00000000-0000-0000-0000-00000000c201', 'Published', true, now()),
  ('00000000-0000-0000-0000-00000000c303', 'acct_c111', (now() at time zone 'UTC')::date + 1, '00000000-0000-0000-0000-00000000c101', '00000000-0000-0000-0000-00000000c201', 'Published', true, now());
insert into public.attendance (id, account_id, worker_id, roster_id, clock_in, created_by, updated_by) values
  ('00000000-0000-0000-0000-00000000c401', 'acct_c111', '00000000-0000-0000-0000-00000000c101', '00000000-0000-0000-0000-00000000c302', now() - interval '1 hour', 'u_boss', 'u_boss');
-- A request made before its first day passed: yesterday to tomorrow.
insert into public.time_off_requests (id, account_id, worker_id, requested_by, start_date, end_date, reason) values
  ('00000000-0000-0000-0000-00000000c501', 'acct_c111', '00000000-0000-0000-0000-00000000c101', 'u_ana',
   (now() at time zone 'UTC')::date - 1, (now() at time zone 'UTC')::date + 1, 'Private family matter');
set local session_replication_role = origin;
-- The manager already wrote tomorrow off, with their own reason.
insert into public.worker_time_off (account_id, worker_id, date, reason) values
  ('acct_c111', '00000000-0000-0000-0000-00000000c101', (now() at time zone 'UTC')::date + 1, 'Dentist (manager)');

-- ════════════════════════════════════════════════════════════════════════════
-- 1. Time off "remove": past and attended shifts are kept
-- ════════════════════════════════════════════════════════════════════════════
select is(
  (select array_agg((x ->> 'removable') order by x ->> 'date')
     from jsonb_array_elements(public.decide_time_off_request('acct_c111', 'u_boss', '00000000-0000-0000-0000-00000000c501', true, '', null, null) -> 'shifts') x),
  array['false', 'false', 'true'],
  'needs_choice marks yesterday''s and the attended shift as not removable, tomorrow''s as removable');

create temp table c111_decision on commit drop as
select public.decide_time_off_request('acct_c111', 'u_boss', '00000000-0000-0000-0000-00000000c501', true, '', 'remove',
  array['00000000-0000-0000-0000-00000000c301', '00000000-0000-0000-0000-00000000c302', '00000000-0000-0000-0000-00000000c303']::uuid[]) as j;

select is(
  (select j - 'request' - 'keptShiftIds' from c111_decision),
  '{"outcome": "approved", "daysOff": 3, "removedShifts": 1, "keptShifts": 2, "replayed": false}'::jsonb,
  'approving with "remove" over a past and an attended shift succeeds: 1 removed, 2 kept (it failed with 23503 before)');
select is(
  (select array(select jsonb_array_elements_text(j -> 'keptShiftIds') order by 1) from c111_decision),
  array['00000000-0000-0000-0000-00000000c301', '00000000-0000-0000-0000-00000000c302'],
  'the answer names the shifts it kept');
select is(
  (select array_agg(id::text order by date) from public.roster where worker_id = '00000000-0000-0000-0000-00000000c101'),
  array['00000000-0000-0000-0000-00000000c301', '00000000-0000-0000-0000-00000000c302'],
  'yesterday''s shift and the attended one stay; tomorrow''s is gone');
select is(
  (select reason from public.worker_time_off where worker_id = '00000000-0000-0000-0000-00000000c101' and date = (now() at time zone 'UTC')::date + 1),
  'Dentist (manager)', 'a day the manager already wrote off keeps the manager''s reason');
select is(
  (select reason from public.worker_time_off where worker_id = '00000000-0000-0000-0000-00000000c101' and date = (now() at time zone 'UTC')::date - 1),
  'Private family matter', 'a new day off takes the request''s reason (shown to managers only)');
select ok(
  exists (select 1 from public.message_outbox m
           where m.worker_id = '00000000-0000-0000-0000-00000000c101' and m.kind = 'shift_cancelled' and m.status = 'queued'
             and m.payload #>> '{shifts,0,id}' = '00000000-0000-0000-0000-00000000c303'),
  'removing the told shift queues a cancellation for Ana (outbox)');

-- ════════════════════════════════════════════════════════════════════════════
-- 2. Removing a person closes what was open with them
-- ════════════════════════════════════════════════════════════════════════════
set local session_replication_role = replica;
insert into public.roster (id, account_id, date, worker_id, template_id, status, notified, published_at) values
  ('00000000-0000-0000-0000-00000000c311', 'acct_c111', (now() at time zone 'UTC')::date + 5, '00000000-0000-0000-0000-00000000c106', '00000000-0000-0000-0000-00000000c201', 'Published', true, now()),
  ('00000000-0000-0000-0000-00000000c312', 'acct_c111', (now() at time zone 'UTC')::date + 6, '00000000-0000-0000-0000-00000000c106', '00000000-0000-0000-0000-00000000c201', 'Draft', false, null),
  ('00000000-0000-0000-0000-00000000c313', 'acct_c111', (now() at time zone 'UTC')::date + 7, '00000000-0000-0000-0000-00000000c106', '00000000-0000-0000-0000-00000000c201', 'Published', true, now());
set local session_replication_role = origin;

-- S1: Fay's open offer, accepted by Ben; Ben (no shifts) is removed.
select is(public.offer_shift('acct_c111', 'u_fay', '00000000-0000-0000-0000-00000000c601', '00000000-0000-0000-0000-00000000c311', null, '') ->> 'status',
  'offered', 'Fay offers S1 to anyone');
select is(public.respond_to_swap('acct_c111', 'u_ben', '00000000-0000-0000-0000-00000000c601', true) ->> 'outcome', 'accepted', 'Ben accepts S1');
select is(public.remove_worker('acct_c111', '00000000-0000-0000-0000-00000000c102') ->> 'outcome', 'deleted',
  'removing Ben, who accepted a swap, works (a CHECK on the taker failed with 500 before)');
select is(
  (select status || ' ' || coalesce(taker_worker_id::text, '-') || ' ' || coalesce(taker_user_id, '-') from public.shift_swap_requests where id = '00000000-0000-0000-0000-00000000c601'),
  'offered - -', 'the open offer Ben had accepted is open again for the others');

-- S2: Fay's direct offer to Dan; Dan (no shifts) is removed.
select is(public.offer_shift('acct_c111', 'u_fay', '00000000-0000-0000-0000-00000000c602', '00000000-0000-0000-0000-00000000c312', '00000000-0000-0000-0000-00000000c104', '') ->> 'status',
  'offered', 'Fay offers S2 to Dan only');
select is(public.remove_worker('acct_c111', '00000000-0000-0000-0000-00000000c104') ->> 'outcome', 'deleted', 'Dan is removed');
select is(
  (select status || ' ' || coalesce(expired_reason, '-') from public.shift_swap_requests where id = '00000000-0000-0000-0000-00000000c602'),
  'expired person_left', 'the direct offer to Dan ends (it became an open offer to anyone before)');

-- S3: Fay offers S3 to anyone, Eli takes it, the manager approves; later the manager gives it to Cai and removes Eli.
select is(public.offer_shift('acct_c111', 'u_fay', '00000000-0000-0000-0000-00000000c603', '00000000-0000-0000-0000-00000000c313', null, '') ->> 'status', 'offered', 'Fay offers S3');
select is(public.respond_to_swap('acct_c111', 'u_eli', '00000000-0000-0000-0000-00000000c603', true) ->> 'outcome', 'accepted', 'Eli accepts S3');
select is(public.decide_swap('acct_c111', 'u_boss', '00000000-0000-0000-0000-00000000c603', true, '') ->> 'outcome', 'approved', 'the manager approves S3');
select ok(
  exists (select 1 from public.message_outbox m where m.worker_id = '00000000-0000-0000-0000-00000000c106' and m.kind = 'shift_cancelled'
             and m.status = 'queued' and m.payload #>> '{shifts,0,id}' = '00000000-0000-0000-0000-00000000c313'),
  'the approval tells Fay, who was told about S3, that it is no longer hers');
select ok(
  exists (select 1 from public.message_outbox m where m.worker_id = '00000000-0000-0000-0000-00000000c105' and m.kind = 'shift_published'
             and m.status = 'queued' and '00000000-0000-0000-0000-00000000c313' = any (m.roster_ids)),
  'and queues S3 as a published shift for Eli');
update public.roster set worker_id = '00000000-0000-0000-0000-00000000c103' where id = '00000000-0000-0000-0000-00000000c313';
select is(public.remove_worker('acct_c111', '00000000-0000-0000-0000-00000000c105') ->> 'outcome', 'deleted',
  'removing Eli, taker of an approved swap whose shift went to someone else, works (500 before)');
select is(
  (select status || ' ' || coalesce(taker_worker_id::text, '-') || ' ' || taker_user_id from public.shift_swap_requests where id = '00000000-0000-0000-0000-00000000c603'),
  'approved - u_eli', 'the approved swap stays as history, with the taker''s user id');

-- Fay, who has clock-ins, is archived: her link and her pending requests end.
insert into public.worker_claims (id, account_id, worker_id, user_id, status) values
  ('00000000-0000-0000-0000-00000000c701', 'acct_c111', '00000000-0000-0000-0000-00000000c106', 'u_fay', 'confirmed');
select is(public.request_time_off('acct_c111', 'u_fay', '00000000-0000-0000-0000-00000000c502', (now() at time zone 'UTC')::date + 20, (now() at time zone 'UTC')::date + 21, '') ->> 'status',
  'pending', 'Fay asks for time off');
set local session_replication_role = replica;
insert into public.attendance (id, account_id, worker_id, clock_in, clock_out, created_by, updated_by) values
  ('00000000-0000-0000-0000-00000000c402', 'acct_c111', '00000000-0000-0000-0000-00000000c106', now() - interval '30 days', now() - interval '29 days 16 hours', 'u_boss', 'u_boss');
set local session_replication_role = origin;
select is(public.remove_worker('acct_c111', '00000000-0000-0000-0000-00000000c106') ->> 'outcome', 'archived', 'Fay, who has clock-ins, is archived');
select is((select user_id from public.workers where id = '00000000-0000-0000-0000-00000000c106'), null, 'her sign-in is unlinked');
select is((select status from public.worker_claims where id = '00000000-0000-0000-0000-00000000c701'), 'revoked', 'her confirmed claim is revoked');
select is((select status from public.time_off_requests where id = '00000000-0000-0000-0000-00000000c502'), 'cancelled', 'her pending time-off request is cancelled');

-- A plain delete (outside remove_worker) of a taker cannot fail on the CHECK either.
insert into public.workers (id, account_id, name, role, user_id) values
  ('00000000-0000-0000-0000-00000000c107', 'acct_c111', 'Gil', 'Cook', 'u_gil'),
  ('00000000-0000-0000-0000-00000000c108', 'acct_c111', 'Hal', 'Cook', 'u_hal');
set local session_replication_role = replica;
insert into public.roster (id, account_id, date, worker_id, template_id, status) values
  ('00000000-0000-0000-0000-00000000c314', 'acct_c111', (now() at time zone 'UTC')::date + 9, '00000000-0000-0000-0000-00000000c107', '00000000-0000-0000-0000-00000000c201', 'Draft');
set local session_replication_role = origin;
select is(public.offer_shift('acct_c111', 'u_gil', '00000000-0000-0000-0000-00000000c604', '00000000-0000-0000-0000-00000000c314', null, '') ->> 'status', 'offered', 'Gil offers a shift');
select is(public.respond_to_swap('acct_c111', 'u_hal', '00000000-0000-0000-0000-00000000c604', true) ->> 'outcome', 'accepted', 'Hal accepts');
select lives_ok($$delete from public.workers where id = '00000000-0000-0000-0000-00000000c108'$$, 'deleting Hal directly does not break the CHECK');
select is((select status from public.shift_swap_requests where id = '00000000-0000-0000-0000-00000000c604'), 'offered', 'and the offer is open again');

-- ════════════════════════════════════════════════════════════════════════════
-- 3. Reused client ids answer only the same open request
-- ════════════════════════════════════════════════════════════════════════════
select is(public.cancel_swap('acct_c111', 'u_gil', '00000000-0000-0000-0000-00000000c604') ->> 'status', 'cancelled', 'Gil cancels the offer');
select throws_ok(
  $$select public.offer_shift('acct_c111', 'u_gil', '00000000-0000-0000-0000-00000000c604', '00000000-0000-0000-0000-00000000c314', null, '')$$,
  'P0001', 'staff_request:REQUEST_ID_USED', 'offering again with the cancelled offer''s id is refused, not answered with the cancelled row');
select is(public.offer_shift('acct_c111', 'u_gil', '00000000-0000-0000-0000-00000000c605', '00000000-0000-0000-0000-00000000c314', null, '') ->> 'status',
  'offered', 'with a new id the shift is offered again');
select is(public.offer_shift('acct_c111', 'u_gil', '00000000-0000-0000-0000-00000000c605', '00000000-0000-0000-0000-00000000c314', null, '') ->> 'id',
  '00000000-0000-0000-0000-00000000c605', 'a retry of the open offer still answers it');
select is(public.request_time_off('acct_c111', 'u_gil', '00000000-0000-0000-0000-00000000c503', (now() at time zone 'UTC')::date + 30, (now() at time zone 'UTC')::date + 30, '') ->> 'status',
  'pending', 'Gil asks for a day off');
select is(public.cancel_time_off_request('acct_c111', 'u_gil', '00000000-0000-0000-0000-00000000c503') ->> 'status', 'cancelled', 'and cancels it');
select throws_ok(
  format($$select public.request_time_off('acct_c111', 'u_gil', '00000000-0000-0000-0000-00000000c503', %L, %L, '')$$,
    (now() at time zone 'UTC')::date + 30, (now() at time zone 'UTC')::date + 30),
  'P0001', 'staff_request:REQUEST_ID_USED', 'asking again with the cancelled request''s id is refused');

-- ════════════════════════════════════════════════════════════════════════════
-- 4. Clock in: a shift of today or yesterday, its plan kept
-- ════════════════════════════════════════════════════════════════════════════
set local session_replication_role = replica;
insert into public.roster (id, account_id, date, worker_id, template_id, status) values
  ('00000000-0000-0000-0000-00000000c321', 'acct_c111', (now() at time zone 'UTC')::date + 40, '00000000-0000-0000-0000-00000000c107', '00000000-0000-0000-0000-00000000c202', 'Published'),
  ('00000000-0000-0000-0000-00000000c322', 'acct_c111', (now() at time zone 'UTC')::date, '00000000-0000-0000-0000-00000000c107', '00000000-0000-0000-0000-00000000c202', 'Published'),
  ('00000000-0000-0000-0000-00000000c323', 'acct_c111', (now() at time zone 'UTC')::date - 2, '00000000-0000-0000-0000-00000000c107', '00000000-0000-0000-0000-00000000c201', 'Published');
set local session_replication_role = origin;
select throws_ok(
  $$select public.attendance_clock_in('acct_c111', '00000000-0000-0000-0000-00000000c411', '00000000-0000-0000-0000-00000000c107', '00000000-0000-0000-0000-00000000c321', 'u_boss')$$,
  '23514', 'Clock in against a shift of today or yesterday', 'a shift 40 days ahead cannot be clocked in against');
select throws_ok(
  $$select public.attendance_clock_in('acct_c111', '00000000-0000-0000-0000-00000000c411', '00000000-0000-0000-0000-00000000c107', '00000000-0000-0000-0000-00000000c323', 'u_boss')$$,
  '23514', 'Clock in against a shift of today or yesterday', 'nor a shift of two days ago');
select is(
  (select j ->> 'planned_start' || '-' || (j ->> 'planned_end') || ' ' || (j ->> 'planned_time_zone')
     from public.attendance_clock_in('acct_c111', '00000000-0000-0000-0000-00000000c411', '00000000-0000-0000-0000-00000000c107', '00000000-0000-0000-0000-00000000c322', 'u_boss') as j),
  '16:00-23:00 UTC', 'a clock in on today''s shift keeps the plan it was made against');
update public.shift_templates set start_time = '15:00' where id = '00000000-0000-0000-0000-00000000c202';
select is((select planned_start from public.attendance where id = '00000000-0000-0000-0000-00000000c411'), '16:00',
  'editing the template later does not change the plan of the attended shift');
select throws_ok(
  $$update public.attendance set planned_start = '09:00' where id = '00000000-0000-0000-0000-00000000c411'$$,
  '42501', 'attendance: the plan of an entry never changes', 'the planned times of an entry cannot be edited');

-- A retried id whose entry is closed is refused, not answered.
set local session_replication_role = replica;
update public.attendance set clock_in = now() - interval '2 hours', clock_out = now() - interval '1 hour' where id = '00000000-0000-0000-0000-00000000c411';
set local session_replication_role = origin;
select throws_ok(
  $$select public.attendance_clock_in('acct_c111', '00000000-0000-0000-0000-00000000c411', '00000000-0000-0000-0000-00000000c107', '00000000-0000-0000-0000-00000000c322', 'u_boss')$$,
  '23505', 'This clock in was already saved and clocked out', 'the id of a closed entry cannot clock in again (it answered the closed entry before)');

-- ════════════════════════════════════════════════════════════════════════════
-- 5. Purge after five years
-- ════════════════════════════════════════════════════════════════════════════
set local session_replication_role = replica;
insert into public.attendance (id, account_id, worker_id, clock_in, clock_out, created_by, updated_by, created_at, updated_at) values
  ('00000000-0000-0000-0000-00000000c421', 'acct_c111', '00000000-0000-0000-0000-00000000c107', now() - interval '6 years', now() - interval '6 years' + interval '8 hours', 'x', 'x', now() - interval '6 years', now() - interval '6 years');
insert into public.attendance_history (account_id, attendance_id, worker_id, action, changed_at) values
  ('acct_c111', '00000000-0000-0000-0000-00000000c421', '00000000-0000-0000-0000-00000000c107', 'clock_in', now() - interval '6 years');
set local session_replication_role = origin;
select throws_ok($$select public.purge_attendance(interval '4 years')$$, '22023', 'purge_attendance: records are kept at least 5 years',
  'a purge younger than five years is refused');
set local role service_role;
select is(public.purge_attendance(interval '5 years'), 1, 'the service role purges the one entry older than five years');
reset role;
select is(
  (select count(*)::integer from public.attendance_history where attendance_id = '00000000-0000-0000-0000-00000000c421')
    + (select count(*)::integer from public.attendance where id = '00000000-0000-0000-0000-00000000c421'),
  0, 'with its history');
select ok(exists (select 1 from public.attendance where id = '00000000-0000-0000-0000-00000000c402'), 'a younger entry stays');
set local role authenticated;
select throws_ok($$select public.purge_attendance(interval '5 years')$$, '42501', null, 'a signed-in user cannot purge');
reset role;

select * from finish();
rollback;
