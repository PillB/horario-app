-- Publishing or unpublishing many shifts at once (pgTAP, CHG-110). Run with: supabase test db
-- set_roster_status() changes every listed shift of the account or none, keeps the
-- roster's own rules (published_at, told only when published) and refuses other accounts' ids.
begin;
create extension if not exists pgtap with schema extensions;
select plan(21);

insert into public.workers (id, account_id, name, role) values
  ('00000000-0000-0000-0000-0000000002d1', 'acct_srs', 'Ana', 'Cook'),
  ('00000000-0000-0000-0000-0000000002d2', 'acct_srs', 'Ben', 'Cook'),
  ('00000000-0000-0000-0000-0000000002d3', 'acct_srs_other', 'Cora', 'Cook');
insert into public.shift_templates (id, account_id, name, role, start_time, end_time, coverage) values
  ('00000000-0000-0000-0000-0000000002e1', 'acct_srs', 'AM', 'Cook', '08:00', '16:00', 1),
  ('00000000-0000-0000-0000-0000000002e2', 'acct_srs_other', 'AM', 'Cook', '08:00', '16:00', 1);
insert into public.roster (id, account_id, date, worker_id, template_id, status) values
  ('00000000-0000-0000-0000-0000000002a1', 'acct_srs', '2099-03-02', '00000000-0000-0000-0000-0000000002d1', '00000000-0000-0000-0000-0000000002e1', 'Draft'),
  ('00000000-0000-0000-0000-0000000002a2', 'acct_srs', '2099-03-03', '00000000-0000-0000-0000-0000000002d1', '00000000-0000-0000-0000-0000000002e1', 'Draft'),
  ('00000000-0000-0000-0000-0000000002a3', 'acct_srs', '2099-03-03', '00000000-0000-0000-0000-0000000002d2', '00000000-0000-0000-0000-0000000002e1', 'Published'),
  ('00000000-0000-0000-0000-0000000002a4', 'acct_srs_other', '2099-03-02', '00000000-0000-0000-0000-0000000002d3', '00000000-0000-0000-0000-0000000002e2', 'Draft');
update public.roster set notified = true where id = '00000000-0000-0000-0000-0000000002a3';
-- A fixed, earlier publish time, so "left as it was" can be told apart from "set again".
alter table public.roster disable trigger roster_published_at;
update public.roster set published_at = '2099-01-01T00:00:00Z' where id = '00000000-0000-0000-0000-0000000002a3';
alter table public.roster enable trigger roster_published_at;

-- ── All or none: one foreign id refuses the whole call ───────────────────────
select throws_ok(
  $$select * from public.set_roster_status('acct_srs', array['00000000-0000-0000-0000-0000000002a1', '00000000-0000-0000-0000-0000000002a4']::uuid[], 'Published')$$,
  'P0002', 'set_roster_status: no such shift', 'another account''s id among ours refuses the call');
select is(
  (select count(*)::integer from public.roster where status = 'Published' and id in ('00000000-0000-0000-0000-0000000002a1', '00000000-0000-0000-0000-0000000002a4')),
  0, 'and neither shift was published');
select throws_ok(
  $$select * from public.set_roster_status('acct_srs', array['00000000-0000-0000-0000-0000000002a1', '00000000-0000-0000-0000-0000000002ff']::uuid[], 'Published')$$,
  'P0002', null, 'an id that does not exist refuses the call');
select is(
  (select status from public.roster where id = '00000000-0000-0000-0000-0000000002a1'),
  'Draft', 'and the existing shift is still a draft');

-- ── Bad input ────────────────────────────────────────────────────────────────
select throws_ok(
  $$select * from public.set_roster_status('acct_srs', array[]::uuid[], 'Published')$$,
  '22023', null, 'an empty list is refused');
select throws_ok(
  $$select * from public.set_roster_status('acct_srs', array['00000000-0000-0000-0000-0000000002a1', '00000000-0000-0000-0000-0000000002a1']::uuid[], 'Published')$$,
  '22023', null, 'a repeated id is refused');
select throws_ok(
  $$select * from public.set_roster_status('acct_srs', array['00000000-0000-0000-0000-0000000002a1']::uuid[], 'Told')$$,
  '22023', null, 'an unknown status is refused');
select throws_ok(
  $$select * from public.set_roster_status('', array['00000000-0000-0000-0000-0000000002a1']::uuid[], 'Published')$$,
  '22023', null, 'an account is required');
select throws_ok(
  format('select * from public.set_roster_status(%L, %L::uuid[], %L)', 'acct_srs',
    (select array_agg(gen_random_uuid()) from generate_series(1, 1001)), 'Published'),
  '22023', null, '1001 ids are refused');

-- ── Publish: drafts change, a published shift is left as it was ─────────────
select is(
  (select array_agg(id::text order by id) from public.set_roster_status('acct_srs',
     array['00000000-0000-0000-0000-0000000002a1', '00000000-0000-0000-0000-0000000002a2', '00000000-0000-0000-0000-0000000002a3']::uuid[], 'Published')),
  array['00000000-0000-0000-0000-0000000002a1', '00000000-0000-0000-0000-0000000002a2', '00000000-0000-0000-0000-0000000002a3'],
  'returns every requested row');
select is(
  (select count(*)::integer from public.roster where account_id = 'acct_srs' and status = 'Published'),
  3, 'all three shifts are published');
select is(
  (select count(*)::integer from public.roster where id in ('00000000-0000-0000-0000-0000000002a1', '00000000-0000-0000-0000-0000000002a2') and published_at is not null),
  2, 'roster_published_at stamped the two drafts');
select is(
  (select published_at from public.roster where id = '00000000-0000-0000-0000-0000000002a3'),
  '2099-01-01T00:00:00Z'::timestamptz, 'the shift that was already published keeps its first publish time');
select ok(
  (select notified from public.roster where id = '00000000-0000-0000-0000-0000000002a3'),
  'and stays marked as told (a retry does not clear it)');
select is(
  (select status from public.roster where id = '00000000-0000-0000-0000-0000000002a4'),
  'Draft', 'another account''s draft is untouched');

-- ── Unpublish: told and published_at are cleared ─────────────────────────────
select lives_ok(
  $$select * from public.set_roster_status('acct_srs', array['00000000-0000-0000-0000-0000000002a2', '00000000-0000-0000-0000-0000000002a3']::uuid[], 'Draft')$$,
  'unpublishing two shifts works');
select is(
  (select count(*)::integer from public.roster where id in ('00000000-0000-0000-0000-0000000002a2', '00000000-0000-0000-0000-0000000002a3')
     and status = 'Draft' and not notified and published_at is null),
  2, 'both are drafts again, not told, with no publish time');
select is(
  (select status from public.roster where id = '00000000-0000-0000-0000-0000000002a1'),
  'Published', 'a shift not in the list keeps its status');

-- ── Who may call it ──────────────────────────────────────────────────────────
select ok(
  not has_function_privilege('authenticated', 'public.set_roster_status(text, uuid[], text)', 'execute'),
  'authenticated cannot call it');
select ok(
  not has_function_privilege('anon', 'public.set_roster_status(text, uuid[], text)', 'execute'),
  'anon cannot call it');
select ok(
  has_function_privilege('service_role', 'public.set_roster_status(text, uuid[], text)', 'execute'),
  'the proxy''s service role can');

select * from finish();
rollback;
