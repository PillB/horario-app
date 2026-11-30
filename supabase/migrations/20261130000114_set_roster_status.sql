-- =============================================================================
-- Publish or unpublish many shifts at once (CHG-110)
--
-- Publishing a week was one request per shift (updateShiftStatus): a 20-shift
-- week was 20 requests, and a failure in the middle left half the week posted.
-- set_roster_status() sets the status of a list of the account's shifts in one
-- transaction, all or none:
--
-- * every id must be a shift of p_account_id; another account's id, or one
--   removed meanwhile, refuses the whole call (P0002, 404 in the proxy) and
--   nothing changes. The rows are locked (FOR UPDATE) before they are counted,
--   so a delete cannot slip in between the check and the update;
-- * shifts that already have the status are left as they are (a retry after a
--   lost answer changes nothing and keeps "told" on a shift already published);
-- * the others change in ONE UPDATE with notified = false, so the existing
--   rules apply as for a single shift: trigger roster_published_at sets or
--   clears published_at, the CHECK roster_notified_needs_published holds, and
--   roster_updated_at bumps updated_at. roster_no_overlap does not fire (it
--   watches date, worker and template only; a status change moves nothing).
--
-- Returns every requested row as stored after the call (changed or not).
-- Service role only (the proxy checks manager and plan first). Idempotent.
-- =============================================================================

create or replace function public.set_roster_status(p_account_id text, p_ids uuid[], p_status text)
returns setof public.roster
language plpgsql
volatile
set search_path = ''
as $$
declare
  wanted integer;
  found_rows integer;
begin
  if p_account_id is null or p_account_id = '' then
    raise exception 'set_roster_status: account is required' using errcode = '22023';
  end if;
  if p_status is null or p_status not in ('Draft', 'Published') then
    raise exception 'set_roster_status: status must be Draft or Published' using errcode = '22023';
  end if;
  select count(distinct id) into wanted from unnest(p_ids) as id where id is not null;
  if wanted = 0 or wanted > 1000 or wanted <> coalesce(cardinality(p_ids), 0) then
    raise exception 'set_roster_status: 1 to 1000 different shift ids are required' using errcode = '22023';
  end if;

  perform 1 from public.roster r
   where r.account_id = p_account_id and r.id = any (p_ids)
   for update;
  get diagnostics found_rows = row_count;
  if found_rows <> wanted then
    raise exception 'set_roster_status: no such shift' using errcode = 'P0002';
  end if;

  update public.roster r
     set status = p_status, notified = false
   where r.account_id = p_account_id and r.id = any (p_ids) and r.status <> p_status;

  return query
    select r.* from public.roster r
     where r.account_id = p_account_id and r.id = any (p_ids)
     order by r.date, r.id;
end $$;

revoke all on function public.set_roster_status(text, uuid[], text) from public, anon, authenticated;
grant execute on function public.set_roster_status(text, uuid[], text) to service_role;
