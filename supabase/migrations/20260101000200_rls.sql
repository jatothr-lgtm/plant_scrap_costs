-- Row Level Security on EVERY table (v1.1 review, defect 6).
-- A table with RLS off is readable by any authenticated user via the auto-generated API.

alter table plants              enable row level security;
alter table profiles            enable row level security;
alter table user_plants         enable row level security;
alter table categories          enable row level security;
alter table items               enable row level security;
alter table item_variants       enable row level security;
alter table category_thresholds enable row level security;
alter table transactions        enable row level security;
alter table invoices            enable row level security;
alter table invoice_line_items  enable row level security;
alter table notifications       enable row level security;
alter table audit_log           enable row level security;

-- ---------- shared master data: read by any active user, write by admin ----------
create policy plants_read on plants for select to authenticated
  using (exists (select 1 from profiles where id = auth.uid() and status = 'active'));
create policy plants_write on plants for all to authenticated
  using (is_admin()) with check (is_admin());

create policy cat_read on categories for select to authenticated
  using (exists (select 1 from profiles where id = auth.uid() and status = 'active'));
create policy cat_write on categories for all to authenticated
  using (is_admin()) with check (is_admin());

create policy items_read on items for select to authenticated
  using (exists (select 1 from profiles where id = auth.uid() and status = 'active'));
create policy items_write on items for all to authenticated
  using (is_admin()) with check (is_admin());

create policy variants_read on item_variants for select to authenticated
  using (exists (select 1 from profiles where id = auth.uid() and status = 'active'));
create policy variants_write on item_variants for all to authenticated
  using (is_admin()) with check (is_admin());

create policy thresholds_read on category_thresholds for select to authenticated
  using (exists (select 1 from profiles where id = auth.uid() and status = 'active'));
create policy thresholds_write on category_thresholds for all to authenticated
  using (is_admin()) with check (is_admin());

-- ---------- profiles: self and admin only ----------
create policy profiles_self on profiles for select to authenticated
  using (id = auth.uid() or is_admin());
create policy profiles_insert_self on profiles for insert to authenticated
  with check (id = auth.uid());          -- registration creates own pending row
create policy profiles_admin_write on profiles for update to authenticated
  using (is_admin()) with check (is_admin());

create policy user_plants_read on user_plants for select to authenticated
  using (user_id = auth.uid() or is_admin());
create policy user_plants_write on user_plants for all to authenticated
  using (is_admin()) with check (is_admin());

-- ---------- transactions: plant-scoped ----------
create policy txn_select on transactions for select to authenticated
  using (has_plant(plant_id));

create policy txn_insert on transactions for insert to authenticated
  with check (
    has_plant(plant_id)
    and created_by = auth.uid()
    and exists (select 1 from profiles p where p.id = auth.uid()
                and p.status = 'active'
                and p.role in ('admin','plant_head','data_entry'))
  );

-- creator may edit only their own draft; approvers act via the approve RPC
create policy txn_update_own_draft on transactions for update to authenticated
  using (has_plant(plant_id) and created_by = auth.uid() and status = 'draft')
  with check (has_plant(plant_id) and created_by = auth.uid());

create policy txn_update_approver on transactions for update to authenticated
  using (
    has_plant(plant_id)
    and exists (select 1 from profiles p where p.id = auth.uid()
                and p.status = 'active' and p.role in ('admin','plant_head'))
  )
  with check (has_plant(plant_id));

create policy txn_delete_own_draft on transactions for delete to authenticated
  using (created_by = auth.uid() and status = 'draft');

-- ---------- invoices: inherit the plant scope of the parent transaction ----------
create policy inv_select on invoices for select to authenticated
  using (exists (select 1 from transactions t
                 where t.id = invoices.transaction_id and has_plant(t.plant_id)));

create policy inv_insert on invoices for insert to authenticated
  with check (exists (select 1 from transactions t
                      where t.id = invoices.transaction_id
                        and has_plant(t.plant_id)
                        and t.created_by = auth.uid()
                        and t.status = 'draft'));

-- deliberately no update or delete: proof of payment is immutable

create policy inv_lines_select on invoice_line_items for select to authenticated
  using (exists (select 1 from invoices i join transactions t on t.id = i.transaction_id
                 where i.id = invoice_line_items.invoice_id and has_plant(t.plant_id)));

-- ---------- notifications: recipient and admin ----------
create policy notif_read on notifications for select to authenticated
  using (recipient_id = auth.uid() or is_admin());
create policy notif_update on notifications for update to authenticated
  using (recipient_id = auth.uid()) with check (recipient_id = auth.uid());

-- ---------- audit log: admin read only, append-only for everyone ----------
create policy audit_read on audit_log for select to authenticated using (is_admin());
-- no insert/update/delete policy: rows are written by SECURITY DEFINER triggers only
