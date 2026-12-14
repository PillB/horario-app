-- CHG-138: public.ops_health (20261212000126_ops_health.sql), the platform health summary for
-- /admin. Seeds events and accounts inside and outside the window and checks every number the
-- admin screen and its alerts read. Run with: supabase test db
begin;
create extension if not exists pgtap with schema extensions;
select plan(25);

-- ── App events: solver, forecast, crashes; one of each kind outside the 7-day window ──
insert into public.app_events (id, account_id, user_hash, event, props, platform, client_ts, received_at) values
  (gen_random_uuid(), 'acct_a', 'aaaaaaaaaaaa', 'solver_run', '{"engine":"ilp","fallback_reason":"","wall_ms":400}', 'web', now(), now() - interval '1 day'),
  (gen_random_uuid(), 'acct_a', 'aaaaaaaaaaaa', 'solver_run', '{"engine":"greedy","fallback_reason":"greedy_better","wall_ms":900}', 'web', now(), now() - interval '1 day'),
  (gen_random_uuid(), 'acct_b', 'bbbbbbbbbbbb', 'solver_run', '{"engine":"greedy","fallback_reason":"no_solver","wall_ms":50}', 'ios', now(), now() - interval '2 days'),
  (gen_random_uuid(), 'acct_b', 'bbbbbbbbbbbb', 'solver_run', '{"engine":"greedy","fallback_reason":"timeout","wall_ms":10000}', 'web', now(), now() - interval '2 days'),
  (gen_random_uuid(), 'acct_b', 'bbbbbbbbbbbb', 'solver_run', '{"engine":"greedy","fallback_reason":"solver_error","wall_ms":1}', 'web', now(), now() - interval '20 days'),
  (gen_random_uuid(), 'acct_a', 'aaaaaaaaaaaa', 'forecast_checked', '{"planned_hit":0.7,"mase":0.9,"naive_mase":1.0}', 'web', now(), now() - interval '1 day'),
  (gen_random_uuid(), 'acct_b', 'bbbbbbbbbbbb', 'forecast_checked', '{"planned_hit":0.9,"mase":0.7,"naive_mase":1.0}', 'web', now(), now() - interval '1 day'),
  (gen_random_uuid(), 'acct_b', 'bbbbbbbbbbbb', 'forecast_checked', '{"planned_hit":"x","mase":"","naive_mase":null}', 'web', now(), now() - interval '1 day'),
  (gen_random_uuid(), 'acct_a', 'aaaaaaaaaaaa', 'client_error', '{"source":"render","name":"TypeError","message":"row has no template","frame":"entry.js:1"}', 'web', now(), now() - interval '1 hour'),
  (gen_random_uuid(), 'acct_a', 'aaaaaaaaaaaa', 'client_error', '{"source":"render","name":"TypeError","message":"row has no template","frame":"entry.js:1"}', 'web', now(), now() - interval '2 hours'),
  (gen_random_uuid(), 'acct_b', 'bbbbbbbbbbbb', 'client_error', '{"source":"render","name":"TypeError","message":"row has no template","frame":"entry.js:1"}', 'web', now(), now() - interval '3 hours'),
  (gen_random_uuid(), 'acct_b', 'bbbbbbbbbbbb', 'client_error', '{"source":"uncaught","name":"RangeError","message":"Invalid time value","frame":"index.android.bundle:1"}', 'android', now(), now() - interval '1 day'),
  (gen_random_uuid(), 'acct_b', 'bbbbbbbbbbbb', 'client_error', '{"source":"uncaught","name":"OldError","message":"long ago","frame":""}', 'web', now(), now() - interval '30 days');

-- ── Accounts: trial start, and the first shift that became Published ──
insert into public.account_entitlements (account_id, plan, source, granted_by, created_at, starts_at, ends_at) values
  ('acct_fast', 'pro', 'trial', 'system', now() - interval '10 minutes', now() - interval '10 minutes', now() + interval '14 days'),
  ('acct_slow', 'pro', 'trial', 'system', now() - interval '3 hours', now() - interval '3 hours', now() + interval '14 days'),
  ('acct_none', 'pro', 'trial', 'system', now() - interval '1 day', now() - interval '1 day', now() + interval '13 days'),
  ('acct_old', 'pro', 'trial', 'system', now() - interval '30 days', now() - interval '30 days', now() - interval '16 days');

insert into public.workers (id, account_id, name, role) values
  ('00000000-0000-0000-0000-0000000003a1', 'acct_fast', 'Ana', 'Cook'),
  ('00000000-0000-0000-0000-0000000003a2', 'acct_slow', 'Luis', 'Cook'),
  ('00000000-0000-0000-0000-0000000003a3', 'acct_old', 'Rosa', 'Cook'),
  ('00000000-0000-0000-0000-0000000003a4', 'acct_none', 'Juan', 'Cook');
insert into public.shift_templates (id, account_id, name, role, start_time, end_time, coverage) values
  ('00000000-0000-0000-0000-0000000003b1', 'acct_fast', 'Early', 'Cook', '06:00', '14:00', 1),
  ('00000000-0000-0000-0000-0000000003b2', 'acct_slow', 'Early', 'Cook', '06:00', '14:00', 1),
  ('00000000-0000-0000-0000-0000000003b3', 'acct_old', 'Early', 'Cook', '06:00', '14:00', 1),
  ('00000000-0000-0000-0000-0000000003b4', 'acct_none', 'Early', 'Cook', '06:00', '14:00', 1);
insert into public.roster (id, account_id, date, worker_id, template_id, status) values
  ('00000000-0000-0000-0000-0000000003c1', 'acct_fast', current_date + 3, '00000000-0000-0000-0000-0000000003a1', '00000000-0000-0000-0000-0000000003b1', 'Published'),
  ('00000000-0000-0000-0000-0000000003c2', 'acct_slow', current_date + 3, '00000000-0000-0000-0000-0000000003a2', '00000000-0000-0000-0000-0000000003b2', 'Published'),
  ('00000000-0000-0000-0000-0000000003c3', 'acct_old', current_date + 3, '00000000-0000-0000-0000-0000000003a3', '00000000-0000-0000-0000-0000000003b3', 'Published'),
  -- A draft is not a published week.
  ('00000000-0000-0000-0000-0000000003c4', 'acct_none', current_date + 3, '00000000-0000-0000-0000-0000000003a4', '00000000-0000-0000-0000-0000000003b4', 'Draft');

-- ── The first publish is kept once and never moves ──
select is((select count(*)::int from public.account_first_publish where account_id in ('acct_fast', 'acct_slow', 'acct_old', 'acct_none')), 3,
  'a publish records the account once; a draft records nothing');
-- acct_fast published 5 minutes after its trial started (set back by hand: inside one test
-- transaction now() does not move). Then its shift is moved to another day, which resets
-- roster.published_at, and finally put back to Draft, which clears it.
update public.account_first_publish set first_published_at = now() - interval '5 minutes' where account_id = 'acct_fast';
update public.roster set date = current_date + 4 where id = '00000000-0000-0000-0000-0000000003c1';
select is((select first_published_at from public.account_first_publish where account_id = 'acct_fast'), now() - interval '5 minutes',
  'moving a published shift does not move the first publish');
update public.roster set status = 'Draft' where id = '00000000-0000-0000-0000-0000000003c1';
select is((select published_at from public.roster where id = '00000000-0000-0000-0000-0000000003c1'), null::timestamptz,
  'unpublishing clears roster.published_at (the reason it cannot measure activation)');
select is((select first_published_at from public.account_first_publish where account_id = 'acct_fast'), now() - interval '5 minutes',
  'unpublishing keeps the first publish');
update public.roster set status = 'Published' where id = '00000000-0000-0000-0000-0000000003c1';
select is((select first_published_at from public.account_first_publish where account_id = 'acct_fast'), now() - interval '5 minutes',
  'publishing again keeps the first publish');
update public.roster set status = 'Draft' where id = '00000000-0000-0000-0000-0000000003c1';

select ok(not has_table_privilege('authenticated', 'public.account_first_publish', 'insert'), 'a signed-in user cannot write the first publish');
select ok(not has_table_privilege('service_role', 'public.account_first_publish', 'insert')
          and not has_table_privilege('service_role', 'public.account_first_publish', 'update')
          and not has_table_privilege('service_role', 'public.account_first_publish', 'delete'),
  'nor can the proxy: only the roster trigger writes it');

-- ── Who may call it ──
select ok(not has_function_privilege('anon', 'public.ops_health(integer)', 'execute'), 'anon cannot read platform health');
select ok(not has_function_privilege('authenticated', 'public.ops_health(integer)', 'execute'), 'a signed-in user cannot read platform health');
select ok(has_function_privilege('service_role', 'public.ops_health(integer)', 'execute'), 'the proxy (service role) can');

set local role service_role;
create temp table h on commit drop as select public.ops_health(7) as j;

select is((select (j->'solver'->>'runs')::int from h), 4, 'solver runs in the window, the 20-day-old one left out');
select is((select (j->'solver'->>'failures')::int from h), 1, 'only a timeout, error, worker error or no solution counts as a failure; no_solver and greedy_better do not');
select is((select (j->'solver'->>'failure_rate')::numeric from h), 0.25, 'failure rate is failures over runs');
select is((select j->'solver'->'by_reason' from h), '{"none": 1, "greedy_better": 1, "no_solver": 1, "timeout": 1}'::jsonb, 'runs by fallback reason, an empty reason as none');

select is((select (j->'forecast'->>'checks')::int from h), 3, 'forecast checks in the window');
select is((select (j->'forecast'->>'planned_hit')::numeric from h), 0.8, 'plan coverage averages the numeric values and skips text');

select is((select (j->'crashes'->>'reports')::int from h), 4, 'crash reports in the window');
select is((select j->'crashes'->'groups'->0->>'message' from h), 'row has no template', 'the crash hitting the most businesses comes first');
select is((select (j->'crashes'->'groups'->0->>'businesses')::int from h), 2, 'with its business count');
select is((select (j->'crashes'->'groups'->0->>'reports')::int from h), 3, 'and its report count');

select is((select (j->'activation'->>'accounts_started')::int from h), 3, 'accounts started in the window (the 30-day-old trial left out)');
select is((select (j->'activation'->>'accounts_published')::int from h), 2, 'accounts that published a shift, one since unpublished; a draft does not count');
select is((select (j->'activation'->>'within_15_min')::int from h), 1, 'the account that published 5 minutes in counts within 15 minutes');
select is((select (j->'activation'->>'median_minutes')::numeric from h), 92.5, 'median minutes from trial start to first publish (5 and 180), unchanged by later edits');

select throws_ok('select public.ops_health(0)', '22023', null, 'a window of 0 days is refused');

select * from finish();
rollback;
