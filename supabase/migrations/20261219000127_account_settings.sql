-- CHG-147 (Pablo's decision 2026-12-18): "Revenue at risk" was uncovered positions × a fixed 325
-- shown in dollars for every business. Analytics now counts uncovered positions, and shows money
-- only once the business enters what one open position costs it, in its locations' currency.
--
-- One row per account. Written only by the proxy (`setUncoveredPositionValue`, managers), which
-- takes the account and the user from the verified session and checks that the currency is the
-- one every location of the account uses. A value and its currency are set and cleared together.

create table if not exists public.account_settings (
  account_id text primary key,
  uncovered_position_value numeric(12, 2)
    check (uncovered_position_value is null or (uncovered_position_value > 0 and uncovered_position_value <= 1000000)),
  uncovered_position_currency text
    check (uncovered_position_currency is null or uncovered_position_currency ~ '^[A-Z]{3}$'),
  updated_by text not null,
  updated_at timestamptz not null default now(),
  constraint account_settings_value_has_currency
    check ((uncovered_position_value is null) = (uncovered_position_currency is null))
);

alter table public.account_settings enable row level security;

revoke all on public.account_settings from anon, authenticated, service_role;
grant select on public.account_settings to authenticated;
grant select, insert, update on public.account_settings to service_role;

drop policy if exists "Tenant reads own rows" on public.account_settings;
create policy "Tenant reads own rows" on public.account_settings
  for select to authenticated
  using (account_id = (select private.current_account_id()));
