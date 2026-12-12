-- CHG-138: one health summary for the platform admin screen (/admin), from app_events and the
-- schedule itself, with the thresholds that should send someone to look.
--
-- The Frontier Scorecard (2026-12) asks for dashboards of solver fallbacks, forecast error on
-- real use and time to first published week, with alerts. CHG-123 stores the events; this
-- function reads them in one round trip, across every account, for the platform admins only:
-- execute is granted to service_role alone, and the proxy action adminOpsHealth checks
-- HORARIO_PLATFORM_ADMIN_USER_IDS before calling it.
--
-- Time to first published week is measured from the database, not from the device: from the
-- account's trial row (written once, when the account first opens a gated screen) to the first
-- moment one of its shifts became Published. So it counts every account, phones included,
-- whatever their app events did.
--
-- That first moment is kept in its own table, account_first_publish, written once per account by
-- a trigger on roster and never changed. roster.published_at cannot serve: the
-- roster_set_published_at trigger moves it when a published shift is edited and clears it on
-- Draft, so the minimum over the roster would rewrite an account's activation time (review of
-- PR 84). Accounts that published before this migration are backfilled from the current
-- roster.published_at, the best record that exists; an account whose earlier published shifts
-- were since edited, unpublished or deleted gets a later time or none, and that is stated.

create index if not exists app_events_event_received_idx on public.app_events (event, received_at desc);

create table if not exists public.account_first_publish (
  account_id text primary key,
  first_published_at timestamptz not null default now()
);

alter table public.account_first_publish enable row level security;

revoke all on public.account_first_publish from anon, authenticated, service_role;
grant select on public.account_first_publish to authenticated, service_role;

drop policy if exists "Tenant reads own rows" on public.account_first_publish;
create policy "Tenant reads own rows" on public.account_first_publish
  for select to authenticated
  using (account_id = (select private.current_account_id()));

-- Written only by this trigger function (SECURITY DEFINER, since the roster's writers hold no
-- privilege on the table). ON CONFLICT DO NOTHING keeps the first value forever.
create or replace function private.record_first_publish()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.account_first_publish (account_id, first_published_at)
  values (new.account_id, coalesce(new.published_at, now()))
  on conflict (account_id) do nothing;
  return null;
end;
$$;

revoke all on function private.record_first_publish() from public, anon, authenticated;

drop trigger if exists roster_record_first_publish on public.roster;
create trigger roster_record_first_publish
  after insert or update of status on public.roster
  for each row when (new.status = 'Published')
  execute function private.record_first_publish();

insert into public.account_first_publish (account_id, first_published_at)
select account_id, min(published_at) from public.roster
where published_at is not null
group by account_id
on conflict (account_id) do nothing;

create or replace function public.ops_health(p_days integer default 7)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  since timestamptz;
  result jsonb;
begin
  if p_days is null or p_days < 1 or p_days > 90 then
    raise exception 'ops_health: days must be 1 to 90' using errcode = '22023';
  end if;
  since := now() - make_interval(days => p_days);

  with
  solver as (
    -- A failure is the exact engine breaking on a platform that has it; 'no_solver' (phones)
    -- and 'greedy_better' (the greedy won fairly) are not failures.
    select count(*) as runs,
           count(*) filter (where props->>'fallback_reason' in ('solver_error', 'no_solution', 'timeout', 'worker_error')) as failures,
           percentile_cont(0.95) within group (order by (props->>'wall_ms')::numeric)
             filter (where props->>'wall_ms' ~ '^[0-9]+(\.[0-9]+)?$') as p95_wall_ms
    from public.app_events where event = 'solver_run' and received_at >= since
  ),
  forecast as (
    select count(*) as checks, count(distinct account_id) as businesses,
           avg((props->>'planned_hit')::numeric) filter (where props->>'planned_hit' ~ '^-?[0-9]+(\.[0-9]+)?$') as planned_hit,
           avg((props->>'mase')::numeric) filter (where props->>'mase' ~ '^-?[0-9]+(\.[0-9]+)?$') as mase,
           avg((props->>'naive_mase')::numeric) filter (where props->>'naive_mase' ~ '^-?[0-9]+(\.[0-9]+)?$') as naive_mase
    from public.app_events where event = 'forecast_checked' and received_at >= since
  ),
  crash_groups as (
    select props->>'name' as name, props->>'message' as message, props->>'frame' as frame, platform,
           count(*) as reports, count(distinct account_id) as businesses, max(received_at) as last_seen
    from public.app_events where event = 'client_error' and received_at >= since
    group by 1, 2, 3, 4
  ),
  started as (
    select account_id, min(created_at) as started_at
    from public.account_entitlements where source = 'trial'
    group by account_id
    having min(created_at) >= since
  ),
  first_publish as (
    select s.account_id, s.started_at, f.first_published_at as published_at
    from started s left join public.account_first_publish f on f.account_id = s.account_id
  ),
  activation as (
    select count(*) as accounts_started,
           count(published_at) as accounts_published,
           count(*) filter (where published_at <= started_at + interval '15 minutes') as within_15_min,
           percentile_cont(0.5) within group (order by extract(epoch from (published_at - started_at)) / 60)
             filter (where published_at is not null) as median_minutes
    from first_publish
  ),
  events as (
    select count(*) as total, count(distinct account_id) as businesses,
           count(*) filter (where platform in ('ios', 'android')) as from_phones
    from public.app_events where received_at >= since
  )
  select jsonb_build_object(
    'days', p_days,
    'generated_at', now(),
    'events', (select to_jsonb(e) from events e),
    'solver', (select jsonb_build_object(
                 'runs', runs, 'failures', failures,
                 'failure_rate', case when runs > 0 then round(failures::numeric / runs, 4) end,
                 'p95_wall_ms', round(p95_wall_ms),
                 'by_reason', (select coalesce(jsonb_object_agg(reason, n), '{}'::jsonb)
                               from (select coalesce(nullif(props->>'fallback_reason', ''), 'none') as reason, count(*) as n
                                     from public.app_events where event = 'solver_run' and received_at >= since group by 1) r)) from solver),
    'forecast', (select jsonb_build_object(
                   'checks', checks, 'businesses', businesses,
                   'planned_hit', round(planned_hit, 4), 'mase', round(mase, 4), 'naive_mase', round(naive_mase, 4)) from forecast),
    'crashes', jsonb_build_object(
                 'reports', (select coalesce(sum(reports), 0) from crash_groups),
                 'groups', (select coalesce(jsonb_agg(to_jsonb(g) order by g.businesses desc, g.reports desc), '[]'::jsonb)
                            from (select * from crash_groups order by businesses desc, reports desc limit 10) g)),
    'activation', (select jsonb_build_object(
                     'accounts_started', accounts_started, 'accounts_published', accounts_published,
                     'within_15_min', within_15_min,
                     'median_minutes', round(median_minutes::numeric, 1)) from activation)
  ) into result;
  return result;
end;
$$;

revoke all on function public.ops_health(integer) from public, anon, authenticated;
grant execute on function public.ops_health(integer) to service_role;

comment on function public.ops_health(integer) is
  'CHG-138: platform health for /admin (solver fallbacks, forecast on real use, client crashes, time to first published week). service_role only.';
