-- A Plant Head or Admin adds a missing item straight from the entry form.
--
-- The item goes into the category the user already picked, approved, so it
-- can be used at once. The ledger side comes from the category, never from
-- the caller. A name that already exists (as an item or as a known spelling
-- of one) is not duplicated: in the same category the existing item is
-- returned; in another category the caller is told where it lives.

create or replace function add_item(p_category uuid, p_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_role  user_role;
  v_side  ledger_side;
  v_name  text := initcap(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'));
  v_hit   record;
  v_id    uuid;
begin
  select role into v_role from profiles where id = auth.uid() and status = 'active';
  if v_role is null or v_role not in ('plant_head', 'admin') then
    raise exception 'Only a Plant Head or an Admin can add a new item.'
      using errcode = 'insufficient_privilege';
  end if;

  select ledger_side into v_side from categories where id = p_category and is_active;
  if v_side is null then
    raise exception 'Pick a category first.' using errcode = 'check_violation';
  end if;

  if char_length(v_name) < 2 or char_length(v_name) > 80 then
    raise exception 'An item name must be 2 to 80 characters.' using errcode = 'check_violation';
  end if;

  -- Already known? Match the name or any recorded spelling, case-insensitive,
  -- and resolve a merged duplicate to the item it was merged into.
  select i.id, i.category_id, i.canonical_name, i.is_active, i.approved_by, c.name as category
    into v_hit
    from items i join categories c on c.id = i.category_id
   where i.ledger_side = v_side
     and (lower(i.canonical_name) = lower(v_name)
          or exists (select 1 from item_variants v
                      where v.item_id = i.id and lower(v.raw_variant) = lower(v_name)))
   order by i.is_active desc, (i.approved_by is not null) desc
   limit 1;

  if v_hit.id is not null then
    if v_hit.is_active and v_hit.approved_by is not null then
      if v_hit.category_id = p_category then
        return v_hit.id;
      end if;
      raise exception '"%" already exists under %. Pick that category to use it.',
        v_hit.canonical_name, v_hit.category using errcode = 'unique_violation';
    end if;
    -- inactive or never approved: bring it back, in the chosen category
    update items
       set is_active = true, approved_by = auth.uid(), category_id = p_category
     where id = v_hit.id;
    return v_hit.id;
  end if;

  insert into items (category_id, canonical_name, ledger_side, approved_by)
  values (p_category, v_name, v_side, auth.uid())
  returning id into v_id;
  return v_id;
end $$;

revoke execute on function add_item(uuid, text) from public;
grant execute on function add_item(uuid, text) to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function add_item(uuid, text) from anon';
  end if;
end $$;
