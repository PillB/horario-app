-- =============================================================================
-- CHG-134: signed-in users read their tenant's rows and nothing more.
--
-- Supabase grants ALL on every new table and sequence in public to anon and
-- authenticated (default privileges of the postgres role). Each migration then
-- revoked what it did not want. Most revoked INSERT, UPDATE and DELETE but
-- kept TRUNCATE, REFERENCES and TRIGGER for authenticated on 20 tables, and
-- left USAGE, SELECT and UPDATE on six id sequences to anon and authenticated.
-- None of these is used: every write goes through the proxy with the service
-- role, and reads use only SELECT under the tenant policy. A role with TRIGGER
-- can attach a trigger to a table, and UPDATE on a sequence lets setval() move
-- ids, so both are removed rather than left to row level security, which does
-- not cover them.
--
-- The default privileges change as well: a table or sequence that a later
-- migration creates starts with no grant to anon or authenticated, so a
-- forgotten revoke fails closed. Such a migration grants SELECT to
-- authenticated together with the tenant policy (see
-- supabase/tests/database/catalog_privileges.test.sql, which checks the whole
-- catalog). Function defaults are unchanged; every SECURITY DEFINER function
-- already revokes EXECUTE from anon and authenticated, and the catalog test
-- fails if one does not.
--
-- service_role keeps its grants. Idempotent: safe to re-run.
-- =============================================================================

revoke truncate, references, trigger on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
