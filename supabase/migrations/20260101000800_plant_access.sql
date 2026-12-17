-- Open registration, approval per plant.
--
-- Anyone can register and sign in straight away. What needs an Admin is
-- access to a plant: the first time a user picks a plant they do not have,
-- they request it, and an Admin approves or rejects. Until then the user sees
-- no transactions, balances or invoices for that plant (has_plant() is false),
-- so nothing about a plant's money is visible without an Admin's say-so.
--
-- The Admin accounts are named in app_settings.admin_emails. An address on that
-- list becomes Admin, with every plant, once its email is confirmed.

insert into app_settings (key, value, description) values
  ('admin_emails', '["jatoth.r@farmley.com"]',
   'Accounts that become Admin, with every plant, once their email is confirmed')
on conflict (key) do nothing;

-- ---------------------------------------------------------------- requests --
create type access_request_status as enum ('pending', 'approved', 'rejected');

create table plant_access_requests (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references profiles(id) on delete cascade,
  plant_id     uuid not null references plants(id)   on delete cascade,
  status       access_request_status not null default 'pending',
  requested_at timestamptz not null default now(),
  decided_by   uuid references profiles(id),
  decided_at   timestamptz,
  unique (user_id, plant_id),                      -- asked once per plant
  constraint decision_recorded check (
    (status = 'pending') = (decided_by is null and decided_at is null))
);
create index on plant_access_requests (status, requested_at);

alter table plant_access_requests enable row level security;

create policy par_read on plant_access_requests for select to authenticated
  using (user_id = auth.uid() or is_admin());
-- A user asks for themselves, for a plant they do not already have.
create policy par_insert on plant_access_requests for insert to authenticated
  with check (
    user_id = auth.uid()
    and status = 'pending' and decided_by is null and decided_at is null
    and not exists (select 1 from user_plants up
                    where up.user_id = auth.uid() and up.plant_id = plant_access_requests.plant_id)
    and exists (select 1 from profiles p where p.id = auth.uid() and p.status = 'active'));
-- Only an Admin decides. Nobody deletes: the request is the record of who
-- asked and who said yes.
create policy par_decide on plant_access_requests for update to authenticated
  using (is_admin()) with check (is_admin());

grant select, insert, update on plant_access_requests to authenticated;

-- Deciding stamps who and when, and an approval grants the plant.
create or replace function on_access_decided() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status <> 'pending' and new.status <> old.status then
    raise exception 'This request was already %.', old.status;
  end if;
  if new.status <> 'pending' and old.status = 'pending' then
    new.decided_by := coalesce(auth.uid(), new.decided_by);
    new.decided_at := now();
  end if;
  if new.status = 'approved' then
    insert into user_plants (user_id, plant_id)
    values (new.user_id, new.plant_id) on conflict do nothing;
  end if;
  return new;
end $$;

create trigger trg_access_decided
  before update of status on plant_access_requests
  for each row execute function on_access_decided();

-- Tell the Admins someone is waiting.
create or replace function on_access_requested() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into notifications (kind, recipient_id, payload)
  select 'plant_access_request', p.id,
         jsonb_build_object('request_id', new.id, 'user_id', new.user_id,
                            'plant_id', new.plant_id)
  from profiles p where p.role = 'admin' and p.status = 'active';
  return new;
end $$;

create trigger trg_access_requested
  after insert on plant_access_requests
  for each row execute function on_access_requested();

-- ------------------------------------------------------------- new accounts --
create or replace function is_admin_email(p_email text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from app_settings s, jsonb_array_elements_text(s.value) e
    where s.key = 'admin_emails' and lower(e) = lower(p_email));
$$;

create or replace function promote_listed_admin(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update profiles set role = 'admin', status = 'active',
         approved_at = coalesce(approved_at, now())
   where id = p_user;
  insert into user_plants (user_id, plant_id)
  select p_user, id from plants on conflict do nothing;
end $$;

-- Registration: active at once, data entry, no plants.
create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, full_name, email, role, status)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
             split_part(new.email, '@', 1)),
    new.email, 'data_entry', 'active')
  on conflict (id) do nothing;

  -- A listed Admin address is promoted only once the address is confirmed,
  -- so nobody can claim it by registering it first.
  if new.email_confirmed_at is not null and is_admin_email(new.email) then
    perform promote_listed_admin(new.id);
  end if;
  return new;
end $$;

create or replace function handle_user_confirmed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.email_confirmed_at is null and new.email_confirmed_at is not null
     and is_admin_email(new.email) then
    perform promote_listed_admin(new.id);
  end if;
  return new;
end $$;

drop trigger if exists on_auth_user_confirmed on auth.users;
create trigger on_auth_user_confirmed
  after update of email_confirmed_at on auth.users
  for each row execute function handle_user_confirmed();

-- Accounts left pending under the old flow can sign in now.
update profiles set status = 'active' where status = 'pending';

-- A self-inserted profile (fallback only) is a plain data-entry account.
drop policy if exists profiles_insert_self on profiles;
create policy profiles_insert_self on profiles for insert to authenticated
  with check (
    id = auth.uid() and role = 'data_entry'
    and status in ('pending', 'active')
    and approved_by is null and approved_at is null);

-- None of these are for calling over the API.
revoke execute on function on_access_decided(), on_access_requested(),
  is_admin_email(text), promote_listed_admin(uuid), handle_new_user(),
  handle_user_confirmed() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function on_access_decided(), on_access_requested(),
      is_admin_email(text), promote_listed_admin(uuid), handle_new_user(),
      handle_user_confirmed() from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke execute on function on_access_decided(), on_access_requested(),
      is_admin_email(text), promote_listed_admin(uuid), handle_new_user(),
      handle_user_confirmed() from authenticated';
  end if;
end $$;
