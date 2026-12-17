-- One dropdown entry per real item.
--
-- The legacy import brought spelling, plural and word-order variants in as
-- separate items ("Carton Damaged", "Cartons Damaged", "Damaged Carton").
-- merge_item folds a duplicate into the item it means:
--   * its name and spelling variants become variants of the kept item, so OCR
--     and search still recognise the old wording;
--   * drafts, submitted and rejected entries move to the kept item;
--   * the duplicate is deactivated, so it leaves every dropdown.
-- Approved entries keep their original item: they are immutable by rule, and
-- the history shows what was actually recorded at the time.

-- write_audit is shared by transactions and items, but it read transaction-only
-- fields (po_override, status) on every UPDATE, so any item update failed with
-- 'record "new" has no field "po_override"'. Read them through jsonb instead.
create or replace function write_audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_action text; v_new jsonb; v_old jsonb;
begin
  v_action := lower(tg_op);
  if tg_op <> 'INSERT' then v_old := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then v_new := to_jsonb(new); end if;
  if tg_op = 'UPDATE' then
    if coalesce((v_new->>'po_override')::boolean, false)
       and not coalesce((v_old->>'po_override')::boolean, false) then
      v_action := 'override';
    elsif (v_new->>'status') is distinct from (v_old->>'status') then
      v_action := v_new->>'status';
    end if;
  end if;

  insert into audit_log (table_name, record_id, action, actor_id, old_value, new_value)
  values (tg_table_name, coalesce(v_new->>'id', v_old->>'id')::uuid,
          v_action, auth.uid(), v_old, v_new);
  return coalesce(new, old);
end $$;

create or replace function merge_item(p_side ledger_side, p_dup text, p_keep text)
returns void language plpgsql set search_path = public as $$
declare v_dup items; v_keep items;
begin
  select * into v_dup  from items where ledger_side = p_side and canonical_name = p_dup;
  select * into v_keep from items where ledger_side = p_side and canonical_name = p_keep;
  if v_dup.id is null or v_keep.id is null or v_dup.id = v_keep.id then
    return;   -- nothing to merge in this database
  end if;
  if v_dup.category_id <> v_keep.category_id then
    raise exception 'merge_item: % and % are in different categories', p_dup, p_keep;
  end if;

  insert into item_variants (item_id, raw_variant)
  select v_keep.id, x from (
    select v_dup.canonical_name as x
    union select raw_variant from item_variants where item_id = v_dup.id
  ) s
  on conflict do nothing;

  update transactions set item_id = v_keep.id
   where item_id = v_dup.id and status <> 'approved';
  update invoice_line_items set matched_item_id = v_keep.id
   where matched_item_id = v_dup.id;

  update items set is_active = false where id = v_dup.id;
end $$;

revoke execute on function merge_item(ledger_side, text, text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function merge_item(ledger_side, text, text) from anon, authenticated';
  end if;
end $$;

do $$
declare m text[];
begin
  foreach m slice 1 in array array[
    -- ---------------------------------------------------- scrap sales --
    ['credit','Carton Damaged',               'Damaged Carton'],
    ['credit','Cartons Damaged',              'Damaged Carton'],
    ['credit','Bucket',                       'Empty Bucket'],
    ['credit','Empty Cashew Bucket',          'Cashew Empty Bucket'],
    ['credit','Dates Used Ld',                'Used Ld Panni Dates'],
    -- ---------------------------------------------------- expenses -----
    ['debit','Board',                         'Electric Board'],
    ['debit','Pipe Ac Water Outlet',          'Ac Water Outlet Pipe'],
    ['debit','Aluminium Fan Blade',           'Fan Blade'],
    ['debit','Fan Pankhudi',                  'Fan Blade'],
    ['debit','Fan Pati',                      'Fan Blade'],
    ['debit','Weighing Balance',              'Weighing Scale'],
    ['debit','Big Small Wt Scale',            'Weighing Scale'],
    ['debit','Hardware Inventory',            'Hardware'],
    ['debit','Lock Backyard Gate',            'Lock'],
    ['debit','Nut Bolt Canteen',              'Nut Bolt'],
    ['debit','Fastner Bolt',                  'Nut Bolt'],
    ['debit','Mm Lnk',                        'Lnk'],
    ['debit','Full Zadu',                     'Jhadu Full'],
    ['debit','Shik Jhadu',                    'Sik Broom'],
    ['debit','Sik Jhadu',                     'Sik Broom'],
    ['debit','Cartridge Fill',                'Printer Cartridge Refill'],
    ['debit','Printer Cartridge Fill',        'Printer Cartridge Refill'],
    ['debit','Laptop Cord',                   'Laptop Charger'],
    ['debit','Def Coolent Cash',              'Def Coolent Dg'],
    ['debit','Tarpolin Oil',                  'Tarpin Oil'],
    ['debit','Mincing Machine Belt',          'Mincing Mc Belt'],
    ['debit','Roller Lining',                 'Lining Roller'],
    ['debit','Fist Aid Box Medical',          'Medical Fist Aid Box'],
    ['debit','Medical Tablet',                'Medicine'],
    ['debit','Smoke Gray',                    'Smoke Grey Paint'],
    ['debit','Brush',                         'Paint Brush'],
    ['debit','Small Plant Gamle',             'Plant Gamle'],
    ['debit','Metro Scre',                    'Metro Screw'],
    ['debit','Pipe Elbow',                    'Elbow'],
    ['debit','T',                             'Tee'],
    ['debit','Safety Tank Outer Sewage Water Discart', 'Safety Tank Emptied'],
    ['debit','Staff Birthday',                'Staff Birthday Cake'],
    ['debit','Diwali Lighting Cabel',         'Diwali Lighting'],
    ['debit','Tea A',                         'Tea'],
    ['debit','Tea B',                         'Tea'],
    ['debit','Tea A B',                       'Tea'],
    ['debit','Tea April May',                 'Tea'],
    ['debit','Workers Tea',                   'Tea'],
    ['debit','Chai Person',                   'Tea'],
    ['debit','Operator Main Lunch',           'Lunch Operators'],
    ['debit','Ro Water D',                    'Ro Water'],
    ['debit','Ro Water D Shift',              'Ro Water'],
    ['debit','Ro Water Night Shift',          'Ro Water'],
    ['debit','Tea Cup Disposal Crafted',      'Disposal Chai Cup'],
    ['debit','A4 Paper Rim',                  'A4 Paper'],
    ['debit','A4 Size Paper',                 'A4 Paper'],
    ['debit','Paper Rim',                     'A4 Paper'],
    ['debit','Marker Pen',                    'Marker'],
    ['debit','Permanent Markers',             'Permanent Marker'],
    ['debit','Permanent Marker Ink',          'Marker Ink'],
    ['debit','Marking Roll Tape',             'Marking Tape'],
    ['debit','Stationery Item',               'Stationery'],
    ['debit','Hot Glue Gun',                  'Glue Gun'],
    ['debit','Glue Gun Assorted',             'Glue Gun'],
    ['debit','Glue Gun Extension Board Re Orderd', 'Glue Gun Extension Board'],
    ['debit','Cutting Wheel Blade',           'Cutting Wheel'],
    ['debit','Fatta Blade',                   'Patta Blade'],
    ['debit','Big Size Knife',                'Knife'],
    ['debit','Scissor Shim Cutting',          'Scissor'],
    ['debit','E Rickshaw',                    'E Rickshaw Rent'],
    ['debit','Rickshaw Rent',                 'E Rickshaw Rent'],
    ['debit','Rickshaw Rent Item',            'E Rickshaw Rent'],
    ['debit','Petrol Bike',                   'Bike Petrol'],
    ['debit','Mangla Sales Flat Belt Poreter','Mangla Sales Belt Porter Rent'],
    ['debit','Conveyor Belt Porter Rapido',   'Conveyor Belt Porter'],
    ['debit','Pista Motor Binding',           'Pista Garnishing Motor Repair Rewinding']
  ] loop
    perform merge_item(m[1]::ledger_side, m[2], m[3]);
  end loop;
end $$;
