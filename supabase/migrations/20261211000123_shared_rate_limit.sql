-- CHG-126: a request limit shared by every server instance, for the few actions that create
-- shifts, send messages or reach the payment provider.
--
-- The proxy's own limiter (server/rateLimit.ts) counts in each warm instance's memory, so N
-- instances allow N times the window. That stays as a cheap per-instance brake; this counter
-- is the global one, and only the guarded actions pay its round trip.
--
-- One row per bucket (a pseudonym of the user, never the id, and the action class), reset in
-- place when its window has passed, so the table holds one row per active user and class and
-- never grows with traffic. Rows idle for a day are deleted: purge_rate_limits(), which the
-- counter itself runs on about 1 in 100 calls, so no scheduler is needed.
-- A refused request writes nothing: the function first reads the row and refuses without a
-- lock or a write when the window is full; only then does it try a conditional upsert whose
-- WHERE refuses an increment past the limit, so two racing requests at limit − 1 cannot both
-- pass. Time is the database's clock, the same for every instance.
--
-- Idempotent: safe to re-run.

create table if not exists public.api_rate_limits (
  bucket       text        primary key check (length(bucket) between 3 and 300),
  window_start timestamptz not null,
  hits         integer     not null check (hits >= 1)
);

create index if not exists api_rate_limits_window_start on public.api_rate_limits (window_start);

alter table public.api_rate_limits enable row level security;
-- No policies: nobody reads or writes the table directly; only the function below does.
revoke all on public.api_rate_limits from public, anon, authenticated, service_role;

-- Deletes counters idle for longer than p_older_than (at least 1 hour). Returns the number deleted.
create or replace function public.purge_rate_limits(p_older_than interval default interval '1 day')
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  removed integer;
begin
  if p_older_than is null or p_older_than < interval '1 hour' then
    raise exception 'purge_rate_limits: keep at least 1 hour' using errcode = '22023';
  end if;
  delete from public.api_rate_limits where window_start < clock_timestamp() - p_older_than;
  get diagnostics removed = row_count;
  return removed;
end;
$$;

revoke all on function public.purge_rate_limits(interval) from public, anon, authenticated;
grant execute on function public.purge_rate_limits(interval) to service_role;

create or replace function public.consume_rate_limit(p_bucket text, p_limit integer, p_window_seconds integer)
returns table (allowed boolean, retry_after_seconds integer)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  now_ts timestamptz := clock_timestamp();
  span interval;
  current_start timestamptz;
  current_hits integer;
begin
  if p_bucket is null or length(p_bucket) not between 3 and 300 then
    raise exception 'consume_rate_limit: bucket must be 3 to 300 characters' using errcode = '22023';
  end if;
  if p_limit is null or p_limit < 1 or p_window_seconds is null or p_window_seconds < 1 then
    raise exception 'consume_rate_limit: limit and window must be at least 1' using errcode = '22023';
  end if;
  span := make_interval(secs => p_window_seconds);

  -- Peek: a full window is refused here, with no lock and no write.
  select r.window_start, r.hits into current_start, current_hits
  from public.api_rate_limits r where r.bucket = p_bucket;
  if found and current_start > now_ts - span and current_hits >= p_limit then
    return query select false, greatest(1, ceil(extract(epoch from (current_start + span - now_ts)))::integer);
    return;
  end if;

  -- Guarded increment: a new window starts at 1; inside a window only below the limit.
  insert into public.api_rate_limits as r (bucket, window_start, hits)
  values (p_bucket, now_ts, 1)
  on conflict (bucket) do update set
    window_start = case when r.window_start <= now_ts - span then now_ts else r.window_start end,
    hits = case when r.window_start <= now_ts - span then 1 else r.hits + 1 end
  where r.window_start <= now_ts - span or r.hits < p_limit
  returning r.window_start, r.hits into current_start, current_hits;

  if found then
    -- Retention without a scheduler: about 1 allowed call in 100 deletes counters idle for a
    -- day. Never on a refusal, which writes nothing.
    if random() < 0.01 then
      perform public.purge_rate_limits(interval '1 day');
    end if;
    return query select true, 0;
    return;
  end if;

  -- Another request took the last place between the peek and the upsert.
  select r.window_start into current_start from public.api_rate_limits r where r.bucket = p_bucket;
  return query select false, greatest(1, ceil(extract(epoch from (coalesce(current_start, now_ts) + span - now_ts)))::integer);
end;
$$;

revoke all on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer) to service_role;
