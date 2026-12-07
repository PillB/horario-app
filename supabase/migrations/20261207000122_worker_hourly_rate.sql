-- CHG-124: a worker's hourly pay, for the week's labor cost on the roster step.
-- In the currency of the location the person works at (the labor pack's
-- currency); null = not entered. The proxy returns it to managers only.
alter table public.workers
  add column if not exists hourly_rate numeric(10, 2);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'workers_hourly_rate_range') then
    alter table public.workers
      add constraint workers_hourly_rate_range
      check (hourly_rate is null or (hourly_rate >= 0 and hourly_rate <= 1000000));
  end if;
end $$;

comment on column public.workers.hourly_rate is
  'Hourly pay in the work location''s currency (CHG-124); null = not entered. Managers only.';
