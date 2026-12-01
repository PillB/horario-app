-- Message outbox (pgTAP, CHG-111). Run with: supabase test db
-- Publishing writes the messages in the same transaction; a retry or a no-op
-- queues nothing twice; a change to a shift someone was told about queues a
-- "changed" or "cancelled" message; sending marks the shifts as told in the same
-- transaction; the status only moves along the outbox state machine; an
-- automatic dispatcher's claim, retry with backoff and failure.
-- 2099-03-02 and 2099-03-09 are Mondays.
begin;
create extension if not exists pgtap with schema extensions;
select plan(56);

insert into public.workers (id, account_id, name, role, phone) values
  ('00000000-0000-0000-0000-0000000011d1', 'acct_ob', 'Ana', 'Cook', '+51987654321'),
  ('00000000-0000-0000-0000-0000000011d2', 'acct_ob', 'Ben', 'Cook', null),
  ('00000000-0000-0000-0000-0000000011d3', 'acct_ob', 'Cy', 'Cook', null),
  ('00000000-0000-0000-0000-0000000011d9', 'acct_ob_other', 'Zed', 'Cook', null);
insert into public.shift_templates (id, account_id, name, role, start_time, end_time, coverage) values
  ('00000000-0000-0000-0000-0000000011e1', 'acct_ob', 'AM', 'Cook', '08:00', '16:00', 1),
  ('00000000-0000-0000-0000-0000000011e2', 'acct_ob', 'PM', 'Cook', '16:00', '23:00', 1);
insert into public.roster (id, account_id, date, worker_id, template_id, status) values
  ('00000000-0000-0000-0000-0000000011a1', 'acct_ob', '2099-03-02', '00000000-0000-0000-0000-0000000011d1', '00000000-0000-0000-0000-0000000011e1', 'Draft'),
  ('00000000-0000-0000-0000-0000000011a2', 'acct_ob', '2099-03-03', '00000000-0000-0000-0000-0000000011d1', '00000000-0000-0000-0000-0000000011e1', 'Draft'),
  ('00000000-0000-0000-0000-0000000011a3', 'acct_ob', '2099-03-02', '00000000-0000-0000-0000-0000000011d2', '00000000-0000-0000-0000-0000000011e2', 'Draft');

-- ── Shape ────────────────────────────────────────────────────────────────────
select has_table('public', 'message_outbox', 'message_outbox exists');
select ok((select relrowsecurity from pg_class where oid = 'public.message_outbox'::regclass), 'row level security is on');
select throws_ok($$update public.workers set phone = '987654321' where id = '00000000-0000-0000-0000-0000000011d2'$$,
  '23514', null, 'a phone without + and country code is refused by the table');
select throws_ok($$update public.workers set email = 'ana@' where id = '00000000-0000-0000-0000-0000000011d2'$$,
  '23514', null, 'an email without a domain is refused by the table');
select is((select count(*)::integer from public.message_outbox where account_id = 'acct_ob'), 0, 'drafts queue nothing');

-- ── Same transaction: a publish that fails or is rolled back leaves no message ─
select throws_ok(
  $$select * from public.set_roster_status('acct_ob', array['00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-0000000011ff']::uuid[], 'Published')$$,
  'P0002', null, 'a publish refused by set_roster_status');
select is((select count(*)::integer from public.message_outbox where account_id = 'acct_ob'), 0, 'queues no message');
savepoint before_publish;
select lives_ok($$select * from public.set_roster_status('acct_ob', array['00000000-0000-0000-0000-0000000011a1']::uuid[], 'Published')$$, 'a publish inside a transaction');
select is((select count(*)::integer from public.message_outbox where account_id = 'acct_ob' and status = 'queued'), 1, 'queues its message in that transaction');
rollback to savepoint before_publish;
select is((select count(*)::integer from public.message_outbox where account_id = 'acct_ob'), 0, 'and rolling the transaction back removes the message with the publish');

-- ── Week publish: one message per person ─────────────────────────────────────
select lives_ok($$select * from public.set_roster_status('acct_ob', array['00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-0000000011a2', '00000000-0000-0000-0000-0000000011a3']::uuid[], 'Published')$$,
  'publishing the week');
select results_eq(
  $$select worker_id::text, kind, cardinality(roster_ids), week_start::text, status from public.message_outbox where account_id = 'acct_ob' order by worker_id$$,
  $$values ('00000000-0000-0000-0000-0000000011d1', 'week_published', 2, '2099-03-02', 'queued'),
           ('00000000-0000-0000-0000-0000000011d2', 'shift_published', 1, '2099-03-02', 'queued')$$,
  'queues one week message for Ana (2 shifts) and one shift message for Ben');
select is(
  (select payload -> 'shifts' -> 0 ->> 'start' || '-' || (payload -> 'shifts' -> 0 ->> 'end') || ' ' || (payload -> 'shifts' -> 0 ->> 'templateName')
     from public.message_outbox where worker_id = '00000000-0000-0000-0000-0000000011d2'),
  '16:00-23:00 PM', 'the message keeps the shift as published (template times and name)');
select is(
  (select array_agg(s ->> 'date' order by s ->> 'date') from public.message_outbox m, jsonb_array_elements(m.payload -> 'shifts') s
    where m.worker_id = '00000000-0000-0000-0000-0000000011d1'),
  array['2099-03-02', '2099-03-03'], 'Ana''s message lists Monday and Tuesday');

create temp table ids_before as select id from public.message_outbox where account_id = 'acct_ob';
select lives_ok($$select * from public.set_roster_status('acct_ob', array['00000000-0000-0000-0000-0000000011a1', '00000000-0000-0000-0000-0000000011a2', '00000000-0000-0000-0000-0000000011a3']::uuid[], 'Published')$$,
  'publishing the same week again (a retry)');
update public.roster set location = '' where account_id = 'acct_ob';
select set_eq($$select id from public.message_outbox where account_id = 'acct_ob' and status <> 'cancelled'$$, $$select id from ids_before$$,
  'a retry and a no-op update keep the same messages, nothing queued twice');

-- Publishing one more shift of Ana's week replaces her queued message with one that has all three.
insert into public.roster (id, account_id, date, worker_id, template_id, status) values
  ('00000000-0000-0000-0000-0000000011a4', 'acct_ob', '2099-03-04', '00000000-0000-0000-0000-0000000011d1', '00000000-0000-0000-0000-0000000011e1', 'Published');
select is(
  (select cardinality(roster_ids) from public.message_outbox where worker_id = '00000000-0000-0000-0000-0000000011d1' and status = 'queued'),
  3, 'a shift published later joins the person''s queued message for that week');
select is(
  (select count(*)::integer from public.message_outbox where worker_id = '00000000-0000-0000-0000-0000000011d1' and status = 'cancelled'),
  1, 'the earlier version is cancelled, not deleted');

-- ── Sending (manager, wa.me link) ────────────────────────────────────────────
create temp table ana_msg as select id from public.message_outbox where worker_id = '00000000-0000-0000-0000-0000000011d1' and status = 'queued';
select throws_ok(
  format('select public.mark_outbox_sent(%L, %L, null, %L)', 'acct_ob', (select id from ana_msg), 'whatsapp_link'),
  '22023', null, 'a link send needs the text that was sent');
select throws_ok(
  format('select public.mark_outbox_sent(%L, %L, %L, %L)', 'acct_ob_other', (select id from ana_msg), 'Hi', 'whatsapp_link'),
  'P0002', null, 'another account cannot send it');
select is(
  (select status from public.mark_outbox_sent('acct_ob', (select id from ana_msg), 'Hola Ana', 'whatsapp_link')),
  'sent', 'the manager confirms the WhatsApp message was sent');
select is(
  (select count(*)::integer from public.roster where worker_id = '00000000-0000-0000-0000-0000000011d1' and notified),
  3, 'and her three shifts are marked as told in the same call');
select is(
  (select body || ' / ' || sent_via from public.message_outbox where id = (select id from ana_msg)),
  'Hola Ana / whatsapp_link', 'the text that was sent is kept');
select is(
  (select count(*)::integer from public.message_outbox where worker_id = '00000000-0000-0000-0000-0000000011d1' and status = 'queued'),
  0, 'nothing is left to send to Ana');
select is(
  (select sent_at from public.mark_outbox_sent('acct_ob', (select id from ana_msg), 'Hola Ana', 'whatsapp_link')),
  (select sent_at from public.message_outbox where id = (select id from ana_msg)), 'a retry returns the sent message unchanged');

-- ── A told shift moves: "changed", with what was told ────────────────────────
update public.roster set date = '2099-03-05', notified = false where id = '00000000-0000-0000-0000-0000000011a2';
select results_eq(
  $$select kind, payload -> 'from' ->> 'date', payload -> 'shifts' -> 0 ->> 'date' from public.message_outbox
     where worker_id = '00000000-0000-0000-0000-0000000011d1' and status = 'queued'$$,
  $$values ('shift_changed', '2099-03-03', '2099-03-05')$$,
  'moving a told shift queues one "changed" message (Tuesday → Thursday) and no new publish message');
update public.roster set date = '2099-03-06' where id = '00000000-0000-0000-0000-0000000011a2';
select results_eq(
  $$select kind, payload -> 'from' ->> 'date', payload -> 'shifts' -> 0 ->> 'date' from public.message_outbox
     where worker_id = '00000000-0000-0000-0000-0000000011d1' and status = 'queued'$$,
  $$values ('shift_changed', '2099-03-03', '2099-03-06')$$,
  'moving it again replaces the change and still says what was told first');
update public.roster set date = '2099-03-03' where id = '00000000-0000-0000-0000-0000000011a2';
select is(
  (select count(*)::integer from public.message_outbox where worker_id = '00000000-0000-0000-0000-0000000011d1' and status = 'queued'),
  0, 'moving it back to what was told queues nothing');
select ok((select notified from public.roster where id = '00000000-0000-0000-0000-0000000011a2'), 'and the shift counts as told again');

-- ── Unpublish and delete ─────────────────────────────────────────────────────
select lives_ok($$select * from public.set_roster_status('acct_ob', array['00000000-0000-0000-0000-0000000011a3']::uuid[], 'Draft')$$, 'unpublishing Ben''s shift, never sent');
select is(
  (select string_agg(status, ',' order by created_at) from public.message_outbox where worker_id = '00000000-0000-0000-0000-0000000011d2'),
  'cancelled', 'cancels his queued message and tells him nothing');
select lives_ok($$select * from public.set_roster_status('acct_ob', array['00000000-0000-0000-0000-0000000011a1']::uuid[], 'Draft')$$, 'unpublishing Ana''s Monday, which she was told');
select results_eq(
  $$select kind, payload -> 'shifts' -> 0 ->> 'date' from public.message_outbox where worker_id = '00000000-0000-0000-0000-0000000011d1' and status = 'queued' order by created_at$$,
  $$values ('shift_cancelled', '2099-03-02')$$,
  'queues a "cancelled" message for Monday');
delete from public.roster where id = '00000000-0000-0000-0000-0000000011a4';
select is(
  (select count(*)::integer from public.message_outbox where worker_id = '00000000-0000-0000-0000-0000000011d1' and status = 'queued' and kind = 'shift_cancelled' and roster_id is null),
  2, 'deleting a told shift queues a "cancelled" message too');

-- Published again after an unpublish: a new publish, so a new message (key includes published_at).
select lives_ok($$select * from public.set_roster_status('acct_ob', array['00000000-0000-0000-0000-0000000011a3']::uuid[], 'Published')$$, 'publishing Ben''s shift again');
select is(
  (select count(*)::integer from public.message_outbox where worker_id = '00000000-0000-0000-0000-0000000011d2' and status = 'queued' and kind = 'shift_published'),
  1, 'queues a new message for him');

-- ── Former staff get no message ──────────────────────────────────────────────
insert into public.roster (id, account_id, date, worker_id, template_id, status) values
  ('00000000-0000-0000-0000-0000000011a5', 'acct_ob', '2000-01-03', '00000000-0000-0000-0000-0000000011d3', '00000000-0000-0000-0000-0000000011e1', 'Published'),
  ('00000000-0000-0000-0000-0000000011a6', 'acct_ob', '2099-03-09', '00000000-0000-0000-0000-0000000011d3', '00000000-0000-0000-0000-0000000011e1', 'Published');
select is(
  (select array_agg(kind) from public.message_outbox where worker_id = '00000000-0000-0000-0000-0000000011d3' and status = 'queued'),
  array['shift_published'], 'a shift in the past queues nothing; the upcoming one does');
update public.roster set notified = true where id = '00000000-0000-0000-0000-0000000011a6';
select is((select (public.remove_worker('acct_ob', '00000000-0000-0000-0000-0000000011d3')) ->> 'outcome'), 'archived', 'Cy leaves the team with a past shift kept');
select is(
  (select count(*)::integer from public.message_outbox where worker_id = '00000000-0000-0000-0000-0000000011d3' and status in ('queued', 'failed')),
  0, 'former staff have nothing left to send (the cancellation of the removed shift is cancelled with them)');

-- ── The state machine ────────────────────────────────────────────────────────
select throws_ok(format('update public.message_outbox set status = %L where id = %L', 'queued', (select id from ana_msg)),
  '23514', null, 'a sent message cannot be queued again');
select throws_ok(
  format('update public.message_outbox set status = %L where worker_id = %L and status = %L', 'queued', '00000000-0000-0000-0000-0000000011d2', 'cancelled'),
  '23514', null, 'a cancelled message cannot be queued again');
select throws_ok(format('update public.message_outbox set payload = %L where id = %L', '{}', (select id from ana_msg)),
  '23514', null, 'what a message says cannot be edited');
select throws_ok(
  format('select public.dismiss_outbox_message(%L, %L)', 'acct_ob', (select id from public.message_outbox where worker_id = '00000000-0000-0000-0000-0000000011d2' and status = 'queued')),
  '22023', null, 'a shift message cannot be dismissed (send it, or tell the person)');

-- ── Notes ────────────────────────────────────────────────────────────────────
select is(
  (select kind || ' ' || status || ' ' || (payload ->> 'text') from public.enqueue_note('acct_ob', '00000000-0000-0000-0000-0000000011c1', '00000000-0000-0000-0000-0000000011a3', ' Bring the keys ')),
  'note queued Bring the keys', 'a note is queued for the person of the shift');
select is(
  (select created_at from public.enqueue_note('acct_ob', '00000000-0000-0000-0000-0000000011c1', '00000000-0000-0000-0000-0000000011a3', 'Bring the keys')),
  (select created_at from public.message_outbox where id = '00000000-0000-0000-0000-0000000011c1'), 'the same note sent again is the same row');
select throws_ok($$select public.enqueue_note('acct_ob', '00000000-0000-0000-0000-0000000011c1', '00000000-0000-0000-0000-0000000011a3', 'Other text')$$,
  '23505', null, 'the same id with another text is refused');
select is((select status from public.dismiss_outbox_message('acct_ob', '00000000-0000-0000-0000-0000000011c1')), 'cancelled', 'a note can be dismissed');
select is((select count(*)::integer from public.roster where id = '00000000-0000-0000-0000-0000000011a3' and notified), 0, 'a note never marks a shift as told');

-- ── Automatic dispatcher: claim, backoff, failure ────────────────────────────
insert into public.message_outbox (id, account_id, kind, worker_id, week_start, channel, payload, dedupe_key, next_attempt_at) values
  ('00000000-0000-0000-0000-0000000011b1', 'acct_ob', 'note', '00000000-0000-0000-0000-0000000011d1', '2099-03-02', 'email', '{"text":"a"}', 'test:b1', now() - interval '3 minutes'),
  ('00000000-0000-0000-0000-0000000011b2', 'acct_ob', 'note', '00000000-0000-0000-0000-0000000011d1', '2099-03-02', 'email', '{"text":"b"}', 'test:b2', now() - interval '2 minutes'),
  ('00000000-0000-0000-0000-0000000011b3', 'acct_ob', 'note', '00000000-0000-0000-0000-0000000011d1', '2099-03-02', 'email', '{"text":"c"}', 'test:b3', now() + interval '1 hour');
select throws_ok($$select * from public.claim_outbox(array['whatsapp_link'], 10)$$, '22023', null, 'link messages are never claimed by a dispatcher');
select is(
  (select array_agg(id::text order by id) from public.claim_outbox(array['email'], 1)),
  array['00000000-0000-0000-0000-0000000011b1'], 'a claim takes the oldest due message first, up to the limit');
select is(
  (select array_agg(id::text order by id) from public.claim_outbox(array['email'], 10)),
  array['00000000-0000-0000-0000-0000000011b2'], 'the next claim skips the leased message and the one not due yet');
select is(
  (select status || ' ' || last_error from public.complete_outbox('00000000-0000-0000-0000-0000000011b1', false, 'timeout')),
  'queued timeout', 'a retryable failure puts it back in the queue with the error');
select ok(
  (select next_attempt_at between now() + interval '30 seconds' and now() + interval '36 seconds' from public.message_outbox where id = '00000000-0000-0000-0000-0000000011b1'),
  'after the first attempt it waits 30 s (+ up to 20 % jitter)');
update public.message_outbox set next_attempt_at = now() - interval '1 second' where id = '00000000-0000-0000-0000-0000000011b1';
select is((select attempts from public.claim_outbox(array['email'], 10) where id = '00000000-0000-0000-0000-0000000011b1'), 2, 'claimed again, attempts counts every take');
select is(
  (select status || ' ' || last_error from public.complete_outbox('00000000-0000-0000-0000-0000000011b1', false, 'still down', null, null, true, 2)),
  'failed still down', 'at the maximum number of attempts it fails for good');
select is(
  (select status || ' ' || provider_message_id || ' ' || sent_via from public.complete_outbox('00000000-0000-0000-0000-0000000011b2', true, null, 'b', 'prov-1')),
  'sent prov-1 email', 'a provider success marks it sent with the provider''s id');

select * from finish();
rollback;
