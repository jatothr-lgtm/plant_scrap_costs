-- Hardening, from the Supabase security advisor run on the hosted project.
--
-- 1. Pin search_path on the trigger functions that did not set one, so a
--    caller cannot shadow a table or function through their own schema.
alter function enforce_invoice_required() set search_path = public;
alter function enforce_po_gate()          set search_path = public;
alter function sync_category_from_item()  set search_path = public;

-- 2. SECURITY DEFINER functions. Postgres grants EXECUTE to PUBLIC by
--    default, which on Supabase means anonymous callers through
--    /rest/v1/rpc. Take that away from everyone, then give back only what
--    signed-in users need:
--      * is_admin / has_plant / current_profile are called inside RLS
--        policies, which run as the signed-in user;
--      * request_item is the "item not in the list" button.
--    Trigger functions need no EXECUTE grant to fire, and purge_stale_drafts
--    runs from the scheduler with the service role.
revoke execute on function current_profile()                 from public;
revoke execute on function is_admin()                        from public;
revoke execute on function has_plant(uuid)                   from public;
revoke execute on function request_item(text, ledger_side)   from public;
revoke execute on function write_audit()                     from public;
revoke execute on function notify_on_override()              from public;
revoke execute on function queue_sheets_push()               from public;
revoke execute on function purge_stale_drafts()              from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function current_profile(), is_admin(), has_plant(uuid),
             request_item(text, ledger_side), write_audit(), notify_on_override(),
             queue_sheets_push(), purge_stale_drafts() from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke execute on function write_audit(), notify_on_override(),
             queue_sheets_push(), purge_stale_drafts() from authenticated';
    execute 'grant execute on function current_profile(), is_admin(), has_plant(uuid),
             request_item(text, ledger_side) to authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function purge_stale_drafts() to service_role';
  end if;
end $$;
