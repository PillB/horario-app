-- Catalog-wide privilege gate (pgTAP). Run with: supabase test db
--
-- The research audit of 2026-10-28 asked for a CI gate that fails when any
-- table has row level security off (the Moltbook breach of 2026-02: a
-- Supabase key in client code and tables without RLS). The per-table tests
-- check the tables their migration created; this file checks every relation
-- and SECURITY DEFINER function in the catalog, so a table added later
-- without RLS, without the tenant policy or with a stray grant fails here.
--
-- Each check compares the list of offenders with an empty list, so a failure
-- prints the names to fix. The rule for a new table is:
--   alter table public.x enable row level security;
--   revoke all on public.x from anon, authenticated;
--   grant select on public.x to authenticated;   -- only with the tenant policy
--   create policy "Tenant reads own rows" on public.x for select to authenticated
--     using (account_id = (select private.current_account_id()));
-- Writes go through the proxy with the service role (CLAUDE.md, Security).
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

-- 1. Row level security is on for every table in the exposed schema.
select is(
  array(select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity order by 1),
  '{}'::text[],
  'every public table has row level security on');

-- 2. The anon key is public: anon holds no privilege on any public relation.
select is(
  array(select format('%s:%s', c.relname, p.priv) from pg_class c join pg_namespace n on n.oid = c.relnamespace
        cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
        where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
          and has_table_privilege('anon', c.oid, p.priv) order by 1),
  '{}'::text[],
  'anon holds no privilege on any public table or view');

-- 3. Signed-in users only read: no write, truncate, trigger or foreign-key
--    privilege on any public relation (writes go through the proxy).
select is(
  array(select format('%s:%s', c.relname, p.priv) from pg_class c join pg_namespace n on n.oid = c.relnamespace
        cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
        where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
          and has_table_privilege('authenticated', c.oid, p.priv) order by 1),
  '{}'::text[],
  'authenticated holds only SELECT on public tables and views');

-- 4. Every policy is the tenant read policy: SELECT, permissive, for
--    authenticated, limited to the caller's account.
select is(
  array(select format('%s:%s', tablename, policyname) from pg_policies
        where schemaname = 'public'
          -- coalesce: a policy without USING has a null qual and allows every row,
          -- and a bare comparison with null would drop it from the list.
          and not coalesce(cmd = 'SELECT' and permissive = 'PERMISSIVE' and roles = '{authenticated}'
                   and qual = '(account_id = ( SELECT private.current_account_id() AS current_account_id))', false)
        order by 1),
  '{}'::text[],
  'every public policy is the tenant read policy on account_id');

-- 5. A table signed-in users may read has that tenant policy, so the grant
--    never exposes another tenant's rows.
select is(
  array(select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p')
          and has_table_privilege('authenticated', c.oid, 'SELECT')
          and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                          and p.cmd = 'SELECT' and p.roles = '{authenticated}'
                          and p.qual is not distinct from '(account_id = ( SELECT private.current_account_id() AS current_account_id))')
        order by 1),
  '{}'::text[],
  'every table readable by authenticated has the tenant read policy');

-- 6. A view runs with its owner's rights unless security_invoker is set, so a
--    readable view must be security_invoker or it bypasses row level security.
select is(
  array(select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'v'
          and (has_table_privilege('anon', c.oid, 'SELECT') or has_table_privilege('authenticated', c.oid, 'SELECT'))
          and not coalesce('security_invoker=true' = any (c.reloptions), false)
        order by 1),
  '{}'::text[],
  'every public view readable by anon or authenticated is security_invoker');

-- 7. A SECURITY DEFINER function runs with its owner's rights: only the
--    service role (the proxy) may call one.
select is(
  array(select format('%s.%s(%s):%s', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), r.rolname)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        cross join (values ('anon'), ('authenticated')) r(rolname)
        where n.nspname in ('public', 'private') and p.prosecdef
          and has_function_privilege(r.rolname, p.oid, 'EXECUTE') order by 1),
  '{}'::text[],
  'no SECURITY DEFINER function is executable by anon or authenticated');

-- 8. A SECURITY DEFINER function pins search_path, or a caller's objects can
--    shadow the ones it names (Supabase linter: function_search_path_mutable).
select is(
  array(select format('%s.%s(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid))
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'private') and p.prosecdef
          and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%')
        order by 1),
  '{}'::text[],
  'every SECURITY DEFINER function pins its search_path');

-- 9. Sequences: neither anon nor authenticated can draw or reset ids.
select is(
  array(select format('%s:%s:%s', c.relname, r.rolname, p.priv) from pg_class c join pg_namespace n on n.oid = c.relnamespace
        cross join (values ('anon'), ('authenticated')) r(rolname)
        cross join (values ('USAGE'), ('SELECT'), ('UPDATE')) p(priv)
        where n.nspname = 'public' and c.relkind = 'S'
          and has_sequence_privilege(r.rolname, c.oid, p.priv) order by 1),
  '{}'::text[],
  'anon and authenticated hold no privilege on public sequences');

-- 10–11. A table or sequence a later migration creates starts with no grant
--    to anon or authenticated, so forgetting a revoke fails closed.
create table public.catalog_privileges_probe (id bigserial primary key);
select is(
  array(select p.priv || ':' || r.rolname
        from (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
        cross join (values ('anon'), ('authenticated')) r(rolname)
        where has_table_privilege(r.rolname, 'public.catalog_privileges_probe'::regclass, p.priv) order by 1),
  '{}'::text[],
  'a new public table grants nothing to anon or authenticated by default');
select is(
  array(select p.priv || ':' || r.rolname
        from (values ('USAGE'), ('SELECT'), ('UPDATE')) p(priv)
        cross join (values ('anon'), ('authenticated')) r(rolname)
        where has_sequence_privilege(r.rolname, 'public.catalog_privileges_probe_id_seq'::regclass, p.priv) order by 1),
  '{}'::text[],
  'a new public sequence grants nothing to anon or authenticated by default');

select * from finish();
rollback;
