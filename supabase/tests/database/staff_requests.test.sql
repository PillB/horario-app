-- Staff requests (pgTAP, CHG-111). Run with: supabase test db
-- "This is me" claims, time-off requests and shift swaps: every state
-- transition, who may fire it, and the guards (a second taker, an approval
-- after the shift changed, a taker who got a day off, a shift that started).
begin;
create extension if not exists pgtap with schema extensions;
select plan(95);

-- ── Fixtures ─────────────────────────────────────────────────────────────────
-- acct_sr: Ana, Ben, Eve (Cook), Cai (Server), Dee (Cook, former staff). Zed is another account's.
insert into public.workers (id, account_id, name, role, archived_at) values
  ('00000000-0000-0000-0000-000000005101', 'acct_sr', 'Ana', 'Cook', null),
  ('00000000-0000-0000-0000-000000005102', 'acct_sr', 'Ben', 'Cook', null),
  ('00000000-0000-0000-0000-000000005103', 'acct_sr', 'Cai', 'Server', null),
  ('00000000-0000-0000-0000-000000005104', 'acct_sr', 'Dee', 'Cook', now()),
  ('00000000-0000-0000-0000-000000005105', 'acct_sr', 'Eve', 'Cook', null),
  ('00000000-0000-0000-0000-000000005109', 'acct_sr_other', 'Zed', 'Cook', null);
insert into public.shift_templates (id, account_id, name, role, start_time, end_time, coverage) values
  ('00000000-0000-0000-0000-000000005201', 'acct_sr', 'AM', 'Cook', '08:00', '16:00', 1),
  ('00000000-0000-0000-0000-000000005202', 'acct_sr', 'Mid', 'Cook', '12:00', '20:00', 1),
  ('00000000-0000-0000-0000-000000005203', 'acct_sr', 'Late', 'Cook', '16:00', '23:00', 1);

-- ════════════════════════════════════════════════════════════════════════════
-- 1. "This is me"
-- ════════════════════════════════════════════════════════════════════════════
select is(
  public.claim_worker('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005301', '00000000-0000-0000-0000-000000005101') ->> 'status',
  'pending', 'a member claims their own name: pending');
select is(
  public.claim_worker('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005399', '00000000-0000-0000-0000-000000005101') ->> 'id',
  '00000000-0000-0000-0000-000000005301', 'claiming the same person again (a retry) answers the stored claim');
select throws_ok(
  $$select public.claim_worker('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005302', '00000000-0000-0000-0000-000000005102')$$,
  'P0001', 'staff_request:CLAIM_PENDING_OTHER', 'one open claim per user: claiming someone else is refused');
select throws_ok(
  $$select public.claim_worker('acct_sr', 'u_dee', '00000000-0000-0000-0000-000000005303', '00000000-0000-0000-0000-000000005104')$$,
  'P0001', 'staff_request:CLAIM_ARCHIVED', 'former staff cannot be claimed');
select throws_ok(
  $$select public.claim_worker('acct_sr', 'u_zed', '00000000-0000-0000-0000-000000005304', '00000000-0000-0000-0000-000000005109')$$,
  'P0002', 'staff_request:REQUEST_NOT_FOUND', 'another account''s person is "not found"');
select is(
  public.claim_worker('acct_sr', 'u_impostor', '00000000-0000-0000-0000-000000005305', '00000000-0000-0000-0000-000000005101') ->> 'status',
  'pending', 'a second user may also claim Ana: the manager chooses');
select throws_ok(
  $$select public.cancel_worker_claim('acct_sr', 'u_impostor', '00000000-0000-0000-0000-000000005301')$$,
  'P0001', 'staff_request:REQUEST_NOT_YOURS', 'only the claimant can withdraw a claim');

select is(
  public.decide_worker_claim('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005301', true) #>> '{claim,status}',
  'confirmed', 'the manager confirms Ana''s claim');
select is(
  (select user_id from public.workers where id = '00000000-0000-0000-0000-000000005101'),
  'u_ana', 'and Ana''s row is linked to u_ana');
select is(
  (select status from public.worker_claims where id = '00000000-0000-0000-0000-000000005305'),
  'rejected', 'the other pending claim on Ana is rejected in the same transaction');
select is(
  public.decide_worker_claim('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005301', true) ->> 'replayed',
  'true', 'confirming again (a retry) answers the stored state');
select throws_ok(
  $$select public.decide_worker_claim('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005301', false)$$,
  'P0001', 'staff_request:REQUEST_NOT_PENDING', 'a confirmed claim cannot be rejected afterwards');
select throws_ok(
  $$select public.claim_worker('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005306', '00000000-0000-0000-0000-000000005102')$$,
  'P0001', 'staff_request:CLAIM_ALREADY_LINKED', 'a linked user cannot claim a second person');
select throws_ok(
  $$select public.claim_worker('acct_sr', 'u_other', '00000000-0000-0000-0000-000000005307', '00000000-0000-0000-0000-000000005101')$$,
  'P0001', 'staff_request:CLAIM_TAKEN', 'a linked person cannot be claimed by someone else');
select throws_ok(
  $$update public.workers set user_id = 'u_ana' where id = '00000000-0000-0000-0000-000000005102'$$,
  '23505', null, 'the database refuses a user linked to two people of one account (unique index)');
select lives_ok(
  $$update public.workers set user_id = 'u_ana' where id = '00000000-0000-0000-0000-000000005109'$$,
  'the same user may be someone in another account');

-- Ben: claim, reject, claim again, confirm.
select is(
  public.claim_worker('acct_sr', 'u_ben', '00000000-0000-0000-0000-000000005311', '00000000-0000-0000-0000-000000005102') ->> 'status',
  'pending', 'Ben claims');
select is(
  public.decide_worker_claim('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005311', false) #>> '{claim,status}',
  'rejected', 'the manager rejects it');
select is(
  (select user_id from public.workers where id = '00000000-0000-0000-0000-000000005102'),
  null, 'a rejected claim links nobody');
select is(
  public.cancel_worker_claim('acct_sr', 'u_ben',
    (public.claim_worker('acct_sr', 'u_ben', '00000000-0000-0000-0000-000000005312', '00000000-0000-0000-0000-000000005102') ->> 'id')::uuid) ->> 'status',
  'cancelled', 'a pending claim can be withdrawn by its claimant');
select is(
  public.decide_worker_claim('acct_sr', 'u_boss',
    (public.claim_worker('acct_sr', 'u_ben', '00000000-0000-0000-0000-000000005313', '00000000-0000-0000-0000-000000005102') ->> 'id')::uuid, true) #>> '{claim,status}',
  'confirmed', 'after a rejection the member can claim again, and be confirmed');
update public.workers set user_id = 'u_eve' where id = '00000000-0000-0000-0000-000000005105';
update public.workers set user_id = 'u_cai' where id = '00000000-0000-0000-0000-000000005103';

-- Unlink.
select is(
  public.unlink_worker('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005102') ->> 'user_id',
  null, 'the manager can remove a link');
select is(
  (select status from public.worker_claims where id = '00000000-0000-0000-0000-000000005313'),
  'revoked', 'and the confirmed claim becomes revoked');
update public.workers set user_id = 'u_ben' where id = '00000000-0000-0000-0000-000000005102';

-- ════════════════════════════════════════════════════════════════════════════
-- 2. Time-off requests
-- ════════════════════════════════════════════════════════════════════════════
select throws_ok(
  $$select public.request_time_off('acct_sr', 'u_nobody', '00000000-0000-0000-0000-000000005401', '2099-02-01', '2099-02-03', 'x')$$,
  'P0001', 'staff_request:REQUEST_NOT_LINKED', 'a user who is nobody on the team cannot ask for time off');
select throws_ok(
  $$select public.request_time_off('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005401', '2020-02-01', '2020-02-03', 'x')$$,
  'P0001', 'staff_request:TIME_OFF_PAST', 'days already gone cannot be requested');
select throws_ok(
  $$select public.request_time_off('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005401', '2099-02-01', '2099-04-04', 'x')$$,
  'P0001', 'staff_request:TIME_OFF_RANGE', 'a range of more than 62 days is refused');
select throws_ok(
  $$select public.request_time_off('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005401', '2099-02-03', '2099-02-01', 'x')$$,
  'P0001', 'staff_request:TIME_OFF_RANGE', 'an end before the start is refused');
select is(
  public.request_time_off('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005401', '2099-02-01', '2099-02-03', '  Wedding  ') ->> 'reason',
  'Wedding', 'Ana asks for 1–3 Feb; the reason is trimmed');
select is(
  public.request_time_off('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005401', '2099-02-01', '2099-02-03', 'Wedding') ->> 'status',
  'pending', 'the same id again (a retry) answers the stored request');
select throws_ok(
  $$select public.request_time_off('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005402', '2099-02-03', '2099-02-05', 'x')$$,
  'P0001', 'staff_request:TIME_OFF_OVERLAP', 'a second pending request over the same days is refused');
select throws_ok(
  $$select public.request_time_off('acct_sr', 'u_ben', '00000000-0000-0000-0000-000000005401', '2099-02-01', '2099-02-03', 'x')$$,
  'P0002', 'staff_request:REQUEST_NOT_FOUND', 'someone else''s request id is not answered to another user');

-- Ana has a shift on 2 Feb, and 1 Feb is already a day off with another reason.
set local session_replication_role = replica;
insert into public.roster (id, account_id, date, worker_id, template_id, status) values
  ('00000000-0000-0000-0000-000000005501', 'acct_sr', '2099-02-02', '00000000-0000-0000-0000-000000005101', '00000000-0000-0000-0000-000000005201', 'Published');
set local session_replication_role = origin;
insert into public.worker_time_off (id, account_id, worker_id, date, reason) values
  ('00000000-0000-0000-0000-000000005601', 'acct_sr', '00000000-0000-0000-0000-000000005101', '2099-02-01', 'Old reason');

select is(
  public.decide_time_off_request('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005401', true, '', null, null) ->> 'outcome',
  'needs_choice', 'approving over a shift asks the manager to choose');
select is(
  public.decide_time_off_request('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005401', true, '', null, null) #>> '{shifts,0,id}',
  '00000000-0000-0000-0000-000000005501', 'and names the shift');
select is(
  (select count(*)::integer from public.worker_time_off where worker_id = '00000000-0000-0000-0000-000000005101'),
  1, 'nothing was written while the manager had not chosen');
select is(
  public.decide_time_off_request('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005401', true, '', 'remove', '{}'::uuid[]) ->> 'outcome',
  'needs_choice', 'a choice made on another set of shifts (here: none) is asked again');
select is(
  public.decide_time_off_request('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005401', true, 'Enjoy',
    'remove', array['00000000-0000-0000-0000-000000005501']::uuid[]) - 'request',
  '{"outcome": "approved", "daysOff": 3, "removedShifts": 1, "keptShifts": 0, "keptShiftIds": [], "replayed": false}'::jsonb,
  'approving with "remove" writes three days off and removes the shift');
select is(
  (select count(*)::integer from public.roster where id = '00000000-0000-0000-0000-000000005501'),
  0, 'the shift is gone');
select is(
  (select id::text || ' ' || reason from public.worker_time_off where worker_id = '00000000-0000-0000-0000-000000005101' and date = '2099-02-01'),
  '00000000-0000-0000-0000-000000005601 Old reason', 'a day already off keeps its id and the reason the manager gave (20261130000120)');
select is(
  (select status || ' ' || manager_note || ' ' || shift_action from public.time_off_requests where id = '00000000-0000-0000-0000-000000005401'),
  'approved Enjoy remove', 'the request records the decision, the note and the choice');
select is(
  public.decide_time_off_request('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005401', true, '', null, null) ->> 'replayed',
  'true', 'approving again (a retry) answers the stored state');
select throws_ok(
  $$select public.decide_time_off_request('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005401', false, '', null, null)$$,
  'P0001', 'staff_request:REQUEST_NOT_PENDING', 'an approved request cannot be declined afterwards');
select throws_ok(
  $$select public.cancel_time_off_request('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005401')$$,
  'P0001', 'staff_request:REQUEST_NOT_PENDING', 'nor cancelled by the member');

-- Keep: the shift stays and the days off are written.
set local session_replication_role = replica;
insert into public.roster (id, account_id, date, worker_id, template_id, status) values
  ('00000000-0000-0000-0000-000000005502', 'acct_sr', '2099-02-10', '00000000-0000-0000-0000-000000005101', '00000000-0000-0000-0000-000000005201', 'Draft');
set local session_replication_role = origin;
select is(
  public.request_time_off('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005403', '2099-02-10', '2099-02-10', '') ->> 'status',
  'pending', 'Ana asks for 10 Feb');
select is(
  public.decide_time_off_request('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005403', true, '',
    'keep', array['00000000-0000-0000-0000-000000005502']::uuid[]) ->> 'removedShifts',
  '0', 'approving with "keep" removes no shift');
select is(
  (select count(*)::integer from public.roster where id = '00000000-0000-0000-0000-000000005502')
    + (select count(*)::integer from public.worker_time_off where worker_id = '00000000-0000-0000-0000-000000005101' and date = '2099-02-10'),
  2, 'the shift stays and the day off is stored');

-- Decline and cancel.
select is(
  public.request_time_off('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005404', '2099-03-10', '2099-03-11', 'Trip') ->> 'status',
  'pending', 'Ana asks for 10–11 Mar');
select is(
  public.decide_time_off_request('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005404', false, 'Inventory week', null, null) #>> '{request,manager_note}',
  'Inventory week', 'the manager declines with a note');
select is(
  (select count(*)::integer from public.worker_time_off where worker_id = '00000000-0000-0000-0000-000000005101' and date between '2099-03-10' and '2099-03-11'),
  0, 'a declined request writes no day off');
select is(
  public.request_time_off('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005405', '2099-03-10', '2099-03-11', 'Trip, again') ->> 'status',
  'pending', 'declined days can be asked for again');
select throws_ok(
  $$select public.cancel_time_off_request('acct_sr', 'u_ben', '00000000-0000-0000-0000-000000005405')$$,
  'P0001', 'staff_request:REQUEST_NOT_YOURS', 'only the person who asked can cancel');
select is(
  public.cancel_time_off_request('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005405') ->> 'status',
  'cancelled', 'Ana cancels while pending');
select throws_ok(
  $$select public.decide_time_off_request('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005405', true, '', null, null)$$,
  'P0001', 'staff_request:REQUEST_NOT_PENDING', 'a cancelled request cannot be approved');

-- ════════════════════════════════════════════════════════════════════════════
-- 3. Swaps
-- ════════════════════════════════════════════════════════════════════════════
-- Ana: S1 published and told on 2099-05-03 AM; S2 on 2099-05-04 AM; S3 draft on 2099-05-05 AM;
-- a shift dated yesterday. Ben: Mid on 2099-05-06 (overlaps AM).
set local session_replication_role = replica;
insert into public.roster (id, account_id, date, worker_id, template_id, status, notified, published_at) values
  ('00000000-0000-0000-0000-000000005701', 'acct_sr', '2099-05-03', '00000000-0000-0000-0000-000000005101', '00000000-0000-0000-0000-000000005201', 'Published', true, '2099-01-01'),
  ('00000000-0000-0000-0000-000000005702', 'acct_sr', '2099-05-04', '00000000-0000-0000-0000-000000005101', '00000000-0000-0000-0000-000000005201', 'Published', false, '2099-01-01'),
  ('00000000-0000-0000-0000-000000005703', 'acct_sr', '2099-05-05', '00000000-0000-0000-0000-000000005101', '00000000-0000-0000-0000-000000005201', 'Draft', false, null),
  ('00000000-0000-0000-0000-000000005704', 'acct_sr', (now() at time zone 'UTC')::date - 2, '00000000-0000-0000-0000-000000005101', '00000000-0000-0000-0000-000000005201', 'Published', false, now()),
  ('00000000-0000-0000-0000-000000005705', 'acct_sr', '2099-05-06', '00000000-0000-0000-0000-000000005101', '00000000-0000-0000-0000-000000005201', 'Draft', false, null),
  ('00000000-0000-0000-0000-000000005706', 'acct_sr', '2099-05-06', '00000000-0000-0000-0000-000000005102', '00000000-0000-0000-0000-000000005202', 'Draft', false, null);
set local session_replication_role = origin;

select throws_ok(
  $$select public.offer_shift('acct_sr', 'u_ben', '00000000-0000-0000-0000-000000005801', '00000000-0000-0000-0000-000000005701', null, '')$$,
  'P0001', 'staff_request:SWAP_NOT_YOUR_SHIFT', 'a member cannot offer someone else''s shift');
select throws_ok(
  $$select public.offer_shift('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005801', '00000000-0000-0000-0000-000000005704', null, '')$$,
  'P0001', 'staff_request:SWAP_STARTED', 'a shift that has started cannot be offered');
select throws_ok(
  $$select public.offer_shift('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005801', '00000000-0000-0000-0000-000000005701', '00000000-0000-0000-0000-000000005103', '')$$,
  'P0001', 'staff_request:SWAP_TAKER_ROLE', 'a direct offer to someone without the shift''s role is refused');
select throws_ok(
  $$select public.offer_shift('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005801', '00000000-0000-0000-0000-000000005701', '00000000-0000-0000-0000-000000005104', '')$$,
  'P0001', 'staff_request:SWAP_TAKER_ARCHIVED', 'a direct offer to former staff is refused');
select throws_ok(
  $$select public.offer_shift('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005801', '00000000-0000-0000-0000-000000005701', '00000000-0000-0000-0000-000000005109', '')$$,
  'P0002', 'staff_request:SWAP_TAKER_MISSING', 'a direct offer to another account''s person is "not found"');

-- Open offer of S1; two takers.
select is(
  public.offer_shift('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005801', '00000000-0000-0000-0000-000000005701', null, 'Exam') ->> 'status',
  'offered', 'Ana offers S1 to anyone with the role');
select throws_ok(
  $$select public.offer_shift('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005802', '00000000-0000-0000-0000-000000005701', null, '')$$,
  'P0001', 'staff_request:SWAP_ACTIVE', 'a shift has one open request at a time');
select throws_ok(
  $$select public.respond_to_swap('acct_sr', 'u_cai', '00000000-0000-0000-0000-000000005801', true)$$,
  'P0001', 'staff_request:SWAP_TAKER_ROLE', 'Cai (Server) cannot take a Cook shift');
select throws_ok(
  $$select public.respond_to_swap('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005801', true)$$,
  'P0001', 'staff_request:SWAP_TAKER_SELF', 'Ana cannot take her own shift');
select throws_ok(
  $$select public.decide_swap('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005801', true, '')$$,
  'P0001', 'staff_request:SWAP_NO_TAKER', 'the manager cannot approve before someone accepted');
select is(
  public.respond_to_swap('acct_sr', 'u_ben', '00000000-0000-0000-0000-000000005801', true) #>> '{swap,taker_worker_id}',
  '00000000-0000-0000-0000-000000005102', 'Ben accepts first and takes it');
select throws_ok(
  $$select public.respond_to_swap('acct_sr', 'u_eve', '00000000-0000-0000-0000-000000005801', true)$$,
  'P0001', 'staff_request:SWAP_TAKEN', 'Eve, second, is told it is taken');
select is(
  public.respond_to_swap('acct_sr', 'u_ben', '00000000-0000-0000-0000-000000005801', true) ->> 'outcome',
  'accepted', 'Ben accepting again (a retry) answers the stored state');
select is(
  (select worker_id::text from public.roster where id = '00000000-0000-0000-0000-000000005701'),
  '00000000-0000-0000-0000-000000005101', 'the roster has not changed before the manager approves');

select is(
  public.decide_swap('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005801', true, 'OK') ->> 'outcome',
  'approved', 'the manager approves');
select is(
  (select worker_id::text || ' ' || status || ' ' || notified::text || ' ' || (published_at > '2099-01-01'::timestamptz or published_at >= now() - interval '1 minute')::text
     from public.roster where id = '00000000-0000-0000-0000-000000005701'),
  '00000000-0000-0000-0000-000000005102 Published false true',
  'S1 is Ben''s, still Published, not "told" (Ben was not told), published_at restarted');
select is(
  public.decide_swap('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005801', true, '') ->> 'replayed',
  'true', 'approving again (a retry) answers the stored state');
select throws_ok(
  $$select public.cancel_swap('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005801')$$,
  'P0001', 'staff_request:REQUEST_NOT_PENDING', 'an approved swap cannot be cancelled');

-- Approve after the shift changed: refused and stored as expired.
select is(
  public.offer_shift('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005803', '00000000-0000-0000-0000-000000005702', null, '') ->> 'status',
  'offered', 'Ana offers S2');
select is(
  public.respond_to_swap('acct_sr', 'u_eve', '00000000-0000-0000-0000-000000005803', true) ->> 'outcome',
  'accepted', 'Eve accepts');
update public.roster set template_id = '00000000-0000-0000-0000-000000005203' where id = '00000000-0000-0000-0000-000000005702';
select is(
  public.decide_swap('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005803', true, '') #>> '{swap,expired_reason}',
  'shift_changed', 'the manager moved S2 to another template meanwhile: the approval expires the request');
select is(
  (select worker_id::text from public.roster where id = '00000000-0000-0000-0000-000000005702'),
  '00000000-0000-0000-0000-000000005101', 'and S2 stays Ana''s');

-- Publishing the offered draft is not a change to what was offered.
select is(
  public.offer_shift('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005804', '00000000-0000-0000-0000-000000005703', '00000000-0000-0000-0000-000000005105', '') ->> 'target_worker_id',
  '00000000-0000-0000-0000-000000005105', 'Ana offers draft S3 to Eve only');
select throws_ok(
  $$select public.respond_to_swap('acct_sr', 'u_ben', '00000000-0000-0000-0000-000000005804', true)$$,
  'P0001', 'staff_request:SWAP_NOT_FOR_YOU', 'Ben cannot take a shift offered to Eve');
select is(
  public.respond_to_swap('acct_sr', 'u_eve', '00000000-0000-0000-0000-000000005804', true) ->> 'outcome',
  'accepted', 'Eve accepts');
select lives_ok(
  $$select public.set_roster_status('acct_sr', array['00000000-0000-0000-0000-000000005703']::uuid[], 'Published')$$,
  'the manager publishes the week, S3 included');
-- Eve gets a day off on S3's date after accepting.
insert into public.worker_time_off (account_id, worker_id, date) values
  ('acct_sr', '00000000-0000-0000-0000-000000005105', '2099-05-05');
select throws_ok(
  $$select public.decide_swap('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005804', true, '')$$,
  'P0001', 'staff_request:SWAP_TAKER_DAY_OFF', 'approval re-checks the taker: a day off since accepting blocks it');
select is(
  (select status from public.shift_swap_requests where id = '00000000-0000-0000-0000-000000005804'),
  'accepted', 'and leaves the request for the manager to decline or wait');
delete from public.worker_time_off where worker_id = '00000000-0000-0000-0000-000000005105' and date = '2099-05-05';
select is(
  public.decide_swap('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005804', true, '') #>> '{shift,worker_id}',
  '00000000-0000-0000-0000-000000005105', 'with the day off gone, the published S3 moves to Eve (publishing did not expire it)');

-- Overlap: Ben already works Mid on 2099-05-06.
select throws_ok(
  $$select public.offer_shift('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005805', '00000000-0000-0000-0000-000000005705', '00000000-0000-0000-0000-000000005102', '')$$,
  'P0001', 'staff_request:SWAP_TAKER_OVERLAP', 'a direct offer to someone with an overlapping shift is refused');

-- Direct refusal, cancel, decline.
select is(
  public.offer_shift('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005806', '00000000-0000-0000-0000-000000005705', '00000000-0000-0000-0000-000000005105', '') ->> 'status',
  'offered', 'Ana offers S5 to Eve');
select is(
  public.respond_to_swap('acct_sr', 'u_eve', '00000000-0000-0000-0000-000000005806', false) ->> 'outcome',
  'refused', 'Eve says no');
select is(
  public.offer_shift('acct_sr', 'u_ana', '00000000-0000-0000-0000-000000005807', '00000000-0000-0000-0000-000000005705', null, '') ->> 'status',
  'offered', 'after a refusal the shift can be offered again');
select throws_ok(
  $$select public.respond_to_swap('acct_sr', 'u_eve', '00000000-0000-0000-0000-000000005807', false)$$,
  'P0001', 'staff_request:SWAP_NOT_FOR_YOU', 'nobody refuses an open offer: it stays open');
select throws_ok(
  $$select public.cancel_swap('acct_sr', 'u_eve', '00000000-0000-0000-0000-000000005807')$$,
  'P0001', 'staff_request:REQUEST_NOT_YOURS', 'only the person who offered can cancel');
select is(
  public.decide_swap('acct_sr', 'u_boss', '00000000-0000-0000-0000-000000005807', false, 'Need you that day') #>> '{swap,status}',
  'declined', 'the manager may decline an open offer');

-- Expiry: an open request whose shift started.
insert into public.shift_swap_requests (id, account_id, roster_id, from_worker_id, requested_by, shift_date, shift_template_id, status) values
  ('00000000-0000-0000-0000-000000005808', 'acct_sr', '00000000-0000-0000-0000-000000005704', '00000000-0000-0000-0000-000000005101', 'u_ana',
   (now() at time zone 'UTC')::date - 2, '00000000-0000-0000-0000-000000005201', 'offered');
select is(public.expire_shift_swaps('acct_sr'), 1, 'expire_shift_swaps expires the one open request whose shift started');
select is(
  (select status || ' ' || expired_reason from public.shift_swap_requests where id = '00000000-0000-0000-0000-000000005808'),
  'expired started', 'stored as expired, because the shift started');
select is(public.expire_shift_swaps('acct_sr'), 0, 'a second pass changes nothing');

-- ── Access ───────────────────────────────────────────────────────────────────
set local role service_role;
select lives_ok($$select public.expire_shift_swaps('acct_sr')$$, 'the service role (the proxy) can run the functions, which read schema private');
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"u_ana","role":"authenticated"}';
select throws_ok($$select public.expire_shift_swaps('acct_sr')$$, '42501', null, 'a signed-in user cannot call them directly');
select is((select count(*)::integer from public.time_off_requests), 0, 'RLS: a user outside the org reads no request of acct_sr');
set local request.jwt.claims = '{"sub":"u_ana","o":{"id":"acct_sr"},"role":"authenticated"}';
select ok((select count(*) from public.shift_swap_requests) > 0, 'RLS: a member of the org reads its requests');
reset role;

select * from finish();
rollback;
