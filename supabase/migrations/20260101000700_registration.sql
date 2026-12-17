-- Self-registration with email and password.
--
-- The profile row is created by the database when Supabase Auth creates the
-- user, not by the browser. That works whether or not email confirmation is
-- switched on (with it on, the browser has no session yet and could not insert
-- anything), and it means the role and status of a new account are decided
-- here: always data_entry / pending, whatever the client sends.

create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, full_name, email, role, status)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
             split_part(new.email, '@', 1)),
    new.email,
    'data_entry',
    'pending'
  )
  on conflict (id) do nothing;
  return new;
end $$;

revoke execute on function handle_new_user() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function handle_new_user() from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke execute on function handle_new_user() from authenticated';
  end if;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- Close the self-insert hole: the old policy only checked id = auth.uid(), so
-- a new user could insert their own row as an active admin. A self-inserted
-- row (kept only as a fallback; the trigger normally gets there first) must
-- now be a pending data-entry account with no approval on it.
drop policy if exists profiles_insert_self on profiles;
create policy profiles_insert_self on profiles for insert to authenticated
  with check (
    id = auth.uid()
    and role = 'data_entry'
    and status = 'pending'
    and approved_by is null
    and approved_at is null
  );
