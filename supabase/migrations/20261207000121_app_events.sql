-- CHG-123: product and reliability events sent by the app, so the funnel, solver fallbacks and
-- forecast errors are measured on real use instead of staying on each device.
--
-- Written only by the proxy (`logEvents`, service role), which takes the account from the
-- verified session, never from the client, and stores the user as a pseudonym. The client id
-- of each event is the primary key, so a batch retried after a lost answer adds nothing twice.
-- Rows are never edited; they are removed only by purge_app_events (13 months by default).

create table if not exists public.app_events (
  id uuid primary key,
  account_id text not null,
  user_hash text not null check (user_hash ~ '^[0-9a-f]{12}$'),
  event text not null check (event ~ '^[a-z][a-z0-9_]{1,63}$'),
  props jsonb not null default '{}'::jsonb
    check (jsonb_typeof(props) = 'object' and pg_column_size(props) <= 4096),
  platform text check (platform is null or platform in ('ios', 'android', 'web', 'macos', 'windows')),
  client_ts timestamptz not null,
  received_at timestamptz not null default now(),
  request_id text check (request_id is null or request_id ~ '^[A-Za-z0-9_-]{8,64}$')
);

create index if not exists app_events_account_received_idx on public.app_events (account_id, received_at desc);
create index if not exists app_events_event_received_idx on public.app_events (event, received_at desc);

alter table public.app_events enable row level security;

revoke all on public.app_events from anon, authenticated, service_role;
grant select on public.app_events to authenticated;
grant select, insert on public.app_events to service_role;

drop policy if exists "Tenant reads own rows" on public.app_events;
create policy "Tenant reads own rows" on public.app_events
  for select to authenticated
  using (account_id = (select private.current_account_id()));

-- Removes events older than p_older_than (at least 30 days). Not scheduled yet.
create or replace function public.purge_app_events(p_older_than interval default interval '13 months')
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed integer;
begin
  if p_older_than < interval '30 days' then
    raise exception 'purge_app_events: keep at least 30 days' using errcode = '22023';
  end if;
  delete from public.app_events where received_at < now() - p_older_than;
  get diagnostics removed = row_count;
  return removed;
end;
$$;

revoke all on function public.purge_app_events(interval) from public, anon, authenticated;
grant execute on function public.purge_app_events(interval) to service_role;
-- The service role inserts and purges; it cannot rewrite history.
revoke delete on public.app_events from service_role;
