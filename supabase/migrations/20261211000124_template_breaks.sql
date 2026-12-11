-- =============================================================================
-- CHG-128: a shift template can plan one break.
--
-- break_minutes  0 = no break, else 1 to 240 minutes.
-- break_start    wall-clock HH:MM the break starts; null exactly when there is no
--                break. For an overnight shift (end at or before start) a time at or
--                before the start is on the next day, as the shift's end is.
-- break_paid     true when the break counts as time worked (US rest breaks under
--                20 min, Mexico when the worker cannot leave, LFT art. 64); false,
--                the default, for an unpaid meal break (Peru's refrigerio, Chile's
--                colación).
--
-- The break lies strictly inside the shift: it starts after the shift starts and
-- ends before it ends. The same rule is in utils/shiftBreak.ts (breakOffset), which
-- the forms and the proxy apply first; this check is the database's own guard, and
-- the integration test compares the two on the same cases.
--
-- add_shift_templates (20261130000116) is recreated to store the break of each
-- playbook template. Its duplicate rule is unchanged: a template with the same
-- name, role and hours as a stored one is a duplicate whatever its break, and the
-- stored template is answered, so re-applying a playbook never adds a second
-- template that differs only in its break.
-- Idempotent: safe to re-run.
-- =============================================================================

alter table public.shift_templates
  add column if not exists break_minutes smallint not null default 0,
  add column if not exists break_start text,
  add column if not exists break_paid boolean not null default false;

-- The check is written out in place rather than as a function: the service role,
-- which the proxy writes with, has no access to schema private, and a function in
-- schema public would be callable through the API for no reason. Minutes of the
-- day: s = start, e = end (+1440 when at or before s), b = break start (+1440 when
-- at or before s); the break fits when b + minutes < e (b > s always holds). A
-- break that starts with the shift has b = s + 1440 >= e, so it never fits.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'shift_templates_break_inside') then
    alter table public.shift_templates
      add constraint shift_templates_break_inside
      check (
        (break_minutes = 0 and break_start is null)
        or (
          break_minutes between 1 and 240
          and break_start is not null
          and case
            when break_start !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
              or start_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
              or end_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then false
            else
              (split_part(break_start, ':', 1)::int * 60 + split_part(break_start, ':', 2)::int
                + case when split_part(break_start, ':', 1)::int * 60 + split_part(break_start, ':', 2)::int
                            <= split_part(start_time, ':', 1)::int * 60 + split_part(start_time, ':', 2)::int
                       then 1440 else 0 end
                + break_minutes)
              < (split_part(end_time, ':', 1)::int * 60 + split_part(end_time, ':', 2)::int
                + case when split_part(end_time, ':', 1)::int * 60 + split_part(end_time, ':', 2)::int
                            <= split_part(start_time, ':', 1)::int * 60 + split_part(start_time, ':', 2)::int
                       then 1440 else 0 end)
          end
        )
      );
  end if;
end $$;

comment on column public.shift_templates.break_minutes is
  'Planned break in minutes (CHG-128); 0 = none, at most 240.';
comment on column public.shift_templates.break_start is
  'Wall-clock HH:MM the break starts, strictly inside the shift; null when there is no break.';
comment on column public.shift_templates.break_paid is
  'True when the break counts as time worked; false (default) for an unpaid break.';

-- ── Playbook templates, all or none, with their break ────────────────────────

-- p_rows: an array of {id, name, role, start_time, end_time, coverage,
-- break_minutes?, break_start?, break_paid?}, 1 to 50. Returns one entry per input
-- row, in input order:
--   {"id": <requested id>, "outcome": "added" | "already_saved" | "duplicate", "template": <stored row>}
-- An id stored by another account fails the insert on the primary key (23505),
-- which undoes the whole call; a break outside its shift fails the check (23514).
create or replace function public.add_shift_templates(p_account_id text, p_rows jsonb)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  added_ids uuid[];
  answer jsonb;
begin
  if p_account_id is null or p_account_id = '' then
    raise exception 'add_shift_templates: account is required' using errcode = '22023';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 50 then
    raise exception 'add_shift_templates: 1 to 50 templates are required' using errcode = '22023';
  end if;

  -- One template batch per account at a time: the duplicate check below sees
  -- every template a request that held the lock committed.
  perform pg_advisory_xact_lock(hashtextextended('shift_templates:' || p_account_id, 0));

  with input as (
    select x.id, x.name, x.role, x.start_time, x.end_time, x.coverage,
           coalesce(x.break_minutes, 0) as break_minutes, x.break_start,
           coalesce(x.break_paid, false) as break_paid
    from jsonb_to_recordset(p_rows) as x(
      id uuid, name text, role text, start_time text, end_time text, coverage integer,
      break_minutes integer, break_start text, break_paid boolean
    )
  ), added as (
    insert into public.shift_templates (id, account_id, name, role, start_time, end_time, coverage, break_minutes, break_start, break_paid)
    select i.id, p_account_id, i.name, i.role, i.start_time, i.end_time, i.coverage, i.break_minutes, i.break_start, i.break_paid
    from input i
    where not exists (select 1 from public.shift_templates t where t.account_id = p_account_id and t.id = i.id)
      and not exists (
        select 1 from public.shift_templates t
        where t.account_id = p_account_id
          and lower(t.name) = lower(i.name) and t.role = i.role
          and t.start_time = i.start_time and t.end_time = i.end_time
      )
    returning id
  )
  select coalesce(array_agg(id), '{}') into added_ids from added;

  -- A new statement: it sees the rows inserted above.
  select jsonb_agg(
    jsonb_build_object(
      'id', i.id,
      'outcome', case when i.id = any(added_ids) then 'added' when by_id.id is not null then 'already_saved' else 'duplicate' end,
      'template', coalesce(to_jsonb(by_id), v.j)
    ) order by i.ord
  ) into answer
  from (
    select (e->>'id')::uuid as id, e->>'name' as name, e->>'role' as role,
           e->>'start_time' as start_time, e->>'end_time' as end_time, ord
    from jsonb_array_elements(p_rows) with ordinality as x(e, ord)
  ) i
  left join public.shift_templates by_id on by_id.account_id = p_account_id and by_id.id = i.id
  left join lateral (
    select to_jsonb(t) as j from public.shift_templates t
    where t.account_id = p_account_id
      and lower(t.name) = lower(i.name) and t.role = i.role
      and t.start_time = i.start_time and t.end_time = i.end_time
    order by t.created_at, t.id
    limit 1
  ) v on by_id.id is null;

  return answer;
end $$;

revoke all on function public.add_shift_templates(text, jsonb) from public, anon, authenticated;
grant execute on function public.add_shift_templates(text, jsonb) to service_role;
