-- CHG-110: playbook templates all or none, days off with the client's id, and no
-- overlapping availability slots (20261130000131_batch_writes_and_availability_overlap.sql).
-- Run with: supabase test db
begin;
create extension if not exists pgtap with schema extensions;
select plan(28);

insert into public.workers (id, account_id, name, role) values
  ('00000000-0000-0000-0000-0000000110a1', 'acct_c', 'Ana', 'Cook'),
  ('00000000-0000-0000-0000-0000000110a2', 'acct_c', 'Ben', 'Cook'),
  ('00000000-0000-0000-0000-0000000110b1', 'acct_other', 'Zoe', 'Cook');

-- The proxy writes as service_role.
set local role service_role;

-- ── Availability: no overlap on one weekday ─────────────────────────────────
insert into public.worker_availability (account_id, worker_id, day_of_week, from_time, to_time) values
  ('acct_c', '00000000-0000-0000-0000-0000000110a1', 'Mon', '08:00', '16:00');

select throws_like(
  $$insert into public.worker_availability (account_id, worker_id, day_of_week, from_time, to_time)
    values ('acct_c', '00000000-0000-0000-0000-0000000110a1', 'Mon', '12:00', '20:00')$$,
  'This person is already available on Mon from 08:00 to 16:00',
  'a slot starting inside another slot of the same day is refused, naming the stored slot');
select throws_ok(
  $$insert into public.worker_availability (account_id, worker_id, day_of_week, from_time, to_time)
    values ('acct_c', '00000000-0000-0000-0000-0000000110a1', 'Mon', '06:00', '09:00')$$,
  '23P01', null, 'a slot ending inside another is refused with 23P01');
select throws_ok(
  $$insert into public.worker_availability (account_id, worker_id, day_of_week, from_time, to_time)
    values ('acct_c', '00000000-0000-0000-0000-0000000110a1', 'Mon', '07:00', '17:00')$$,
  '23P01', null, 'a slot containing another is refused');
select lives_ok(
  $$insert into public.worker_availability (account_id, worker_id, day_of_week, from_time, to_time)
    values ('acct_c', '00000000-0000-0000-0000-0000000110a1', 'Mon', '16:00', '20:00')$$,
  'a slot that starts where another ends (half-open) is saved');
select lives_ok(
  $$insert into public.worker_availability (account_id, worker_id, day_of_week, from_time, to_time)
    values ('acct_c', '00000000-0000-0000-0000-0000000110a1', 'Mon', '21:00', '07:00')$$,
  'an overnight slot Mon 21:00-07:00 runs into Tuesday, not Monday morning: no clash with Mon 08:00-16:00');
select throws_ok(
  $$insert into public.worker_availability (account_id, worker_id, day_of_week, from_time, to_time)
    values ('acct_c', '00000000-0000-0000-0000-0000000110a1', 'Mon', '23:00', '01:00')$$,
  '23P01', null, 'a second overnight slot inside Mon 21:00-07:00 is refused');
select lives_ok(
  $$insert into public.worker_availability (account_id, worker_id, day_of_week, from_time, to_time)
    values ('acct_c', '00000000-0000-0000-0000-0000000110a1', 'Tue', '06:00', '10:00')$$,
  'the next weekday is not compared (the assigner merges slots across midnight)');
select lives_ok(
  $$insert into public.worker_availability (account_id, worker_id, day_of_week, from_time, to_time)
    values ('acct_c', '00000000-0000-0000-0000-0000000110a2', 'Mon', '12:00', '20:00')$$,
  'another worker on the same day is not compared');
select throws_ok(
  $$insert into public.worker_availability (account_id, worker_id, day_of_week, from_time, to_time)
    values ('acct_c', '00000000-0000-0000-0000-0000000110a1', 'Mon', '08:00', '10:00')$$,
  '23505', null, 'the same start is still the unique key''s to refuse');
select lives_ok(
  $$insert into public.worker_availability (account_id, worker_id, day_of_week, from_time, to_time)
    values ('acct_c', '00000000-0000-0000-0000-0000000110a1', 'Mon', '08:00', '15:00')
    on conflict (worker_id, day_of_week, from_time) do update set to_time = excluded.to_time$$,
  'an upsert on the same start updates that slot (proxy upsertAvailability without id)');
select is(
  (select to_time from public.worker_availability where worker_id = '00000000-0000-0000-0000-0000000110a1' and day_of_week = 'Mon' and from_time = '08:00'),
  '15:00', 'the upsert changed the end');
select throws_ok(
  $$insert into public.worker_availability (account_id, worker_id, day_of_week, from_time, to_time)
    values ('acct_c', '00000000-0000-0000-0000-0000000110a1', 'Mon', '08:00', '17:00')
    on conflict (worker_id, day_of_week, from_time) do update set to_time = excluded.to_time$$,
  '23P01', null, 'an upsert that stretches the slot into Mon 16:00-20:00 is refused');
select throws_ok(
  $$update public.worker_availability set to_time = '17:00'
    where worker_id = '00000000-0000-0000-0000-0000000110a1' and day_of_week = 'Mon' and from_time = '08:00'$$,
  '23P01', null, 'an edit that makes two slots overlap is refused');

-- Rows stored before the rule are not re-checked when their hours stay.
reset role;
alter table public.worker_availability disable trigger worker_availability_no_overlap;
insert into public.worker_availability (id, account_id, worker_id, day_of_week, from_time, to_time) values
  ('00000000-0000-0000-0000-0000000110c1', 'acct_c', '00000000-0000-0000-0000-0000000110a2', 'Wed', '09:00', '17:00'),
  ('00000000-0000-0000-0000-0000000110c2', 'acct_c', '00000000-0000-0000-0000-0000000110a2', 'Wed', '10:00', '12:00');
alter table public.worker_availability enable trigger worker_availability_no_overlap;
set local role service_role;
select lives_ok(
  $$update public.worker_availability set account_id = account_id where id = '00000000-0000-0000-0000-0000000110c2'$$,
  'an old overlap does not block an update that keeps the hours');
select throws_ok(
  $$update public.worker_availability set to_time = '13:00' where id = '00000000-0000-0000-0000-0000000110c2'$$,
  '23P01', null, 'changing the hours of an old overlapping slot is checked');

-- ── Playbook templates, all or none ─────────────────────────────────────────
insert into public.shift_templates (id, account_id, name, role, start_time, end_time, coverage) values
  ('00000000-0000-0000-0000-0000000110d1', 'acct_c', 'Morning Prep', 'Kitchen', '06:00', '09:00', 2),
  ('00000000-0000-0000-0000-0000000110d9', 'acct_other', 'Elsewhere', 'Kitchen', '06:00', '09:00', 1);

select is(
  (select jsonb_agg(e->>'outcome') from jsonb_array_elements(public.add_shift_templates('acct_c', $$[
    {"id": "00000000-0000-0000-0000-0000000110e1", "name": "morning prep", "role": "Kitchen", "start_time": "06:00", "end_time": "09:00", "coverage": 2},
    {"id": "00000000-0000-0000-0000-0000000110e2", "name": "Floor Open", "role": "Server", "start_time": "09:00", "end_time": "14:00", "coverage": 3}
  ]$$::jsonb)) e),
  '["duplicate", "added"]'::jsonb,
  'a template equal to a stored one (name ignoring case) is skipped; the new one is added');
select is(
  (select e->'template'->>'id' from jsonb_array_elements(public.add_shift_templates('acct_c', $$[
    {"id": "00000000-0000-0000-0000-0000000110e3", "name": "Morning Prep", "role": "Kitchen", "start_time": "06:00", "end_time": "09:00", "coverage": 2}
  ]$$::jsonb)) e),
  '00000000-0000-0000-0000-0000000110d1',
  'a duplicate answers with the stored template');
select is(
  (select jsonb_agg(e->>'outcome') from jsonb_array_elements(public.add_shift_templates('acct_c', $$[
    {"id": "00000000-0000-0000-0000-0000000110e2", "name": "Floor Open", "role": "Server", "start_time": "09:00", "end_time": "14:00", "coverage": 3}
  ]$$::jsonb)) e),
  '["already_saved"]'::jsonb,
  'a retry with the same id is answered as already saved');
select is(
  (select count(*)::integer from public.shift_templates where account_id = 'acct_c'),
  2, 'the double tap and the retry stored nothing twice');
select throws_ok(
  $$select public.add_shift_templates('acct_c', '[
    {"id": "00000000-0000-0000-0000-0000000110e4", "name": "Bar Close", "role": "Bar", "start_time": "18:00", "end_time": "23:00", "coverage": 1},
    {"id": "00000000-0000-0000-0000-0000000110d9", "name": "Stolen", "role": "Bar", "start_time": "18:00", "end_time": "23:00", "coverage": 1}
  ]'::jsonb)$$,
  '23505', null, 'an id stored by another account fails the whole batch');
select is(
  (select count(*)::integer from public.shift_templates where id = '00000000-0000-0000-0000-0000000110e4'),
  0, 'nothing of the refused batch was saved');
select throws_ok(
  $$select public.add_shift_templates('acct_c', '[{"id": "00000000-0000-0000-0000-0000000110e5", "name": "Bad", "role": "Bar", "start_time": "18:00", "end_time": "18:00", "coverage": 1}]'::jsonb)$$,
  '23514', null, 'the table''s checks still apply');

-- ── Days off with the client's id ───────────────────────────────────────────
select is(
  (select id from public.upsert_time_off('acct_c', $$[
    {"id": "00000000-0000-0000-0000-0000000110f1", "worker_id": "00000000-0000-0000-0000-0000000110a1", "date": "2026-12-24", "reason": "Holiday"}
  ]$$::jsonb)),
  '00000000-0000-0000-0000-0000000110f1'::uuid, 'a new day off is stored under the client''s id');
select is(
  (select id from public.upsert_time_off('acct_c', $$[
    {"id": "00000000-0000-0000-0000-0000000110f2", "worker_id": "00000000-0000-0000-0000-0000000110a1", "date": "2026-12-24", "reason": "Family"}
  ]$$::jsonb)),
  '00000000-0000-0000-0000-0000000110f1'::uuid, 'the same worker and date again keeps the stored id (a retry is the same row)');
select is(
  (select reason from public.worker_time_off where id = '00000000-0000-0000-0000-0000000110f1'),
  'Family', 'and replaces the reason');
select is(
  (select count(*)::integer from public.upsert_time_off('acct_c', $$[
    {"id": "00000000-0000-0000-0000-0000000110f3", "worker_id": "00000000-0000-0000-0000-0000000110a1", "date": "2026-12-25", "reason": ""},
    {"id": "00000000-0000-0000-0000-0000000110f4", "worker_id": "00000000-0000-0000-0000-0000000110a2", "date": "2026-12-25", "reason": "Trip"}
  ]$$::jsonb)),
  2, 'several days off are one statement');
select throws_ok(
  $$select * from public.upsert_time_off('acct_c', '[
    {"id": "00000000-0000-0000-0000-0000000110f5", "worker_id": "00000000-0000-0000-0000-0000000110a2", "date": "2026-12-26", "reason": ""},
    {"id": "00000000-0000-0000-0000-0000000110f6", "worker_id": "00000000-0000-0000-0000-0000000110b1", "date": "2026-12-26", "reason": ""}
  ]'::jsonb)$$,
  '42501', null, 'a worker of another account fails the whole batch');
select is(
  (select count(*)::integer from public.worker_time_off where date = '2026-12-26'),
  0, 'nothing of that batch was saved');

reset role;
select * from finish();
rollback;
