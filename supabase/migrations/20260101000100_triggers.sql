-- Business rules enforced in the database, not only the UI.

-- ---------- helper: the caller's active profile ----------
create or replace function current_profile()
returns profiles language sql stable security definer set search_path = public as $$
  select * from profiles where id = auth.uid() and status = 'active';
$$;

create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles
                 where id = auth.uid() and status = 'active' and role = 'admin');
$$;

create or replace function has_plant(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select is_admin() or exists (
    select 1 from user_plants up join profiles pr on pr.id = up.user_id
    where up.user_id = auth.uid() and up.plant_id = p and pr.status = 'active');
$$;

-- ---------- FR-3: proof of payment is mandatory (defect 8 sequencing) ----------
-- A draft may exist without an invoice; submitting or approving may not.
create or replace function enforce_invoice_required() returns trigger
language plpgsql as $$
begin
  if new.status in ('submitted','approved') and not new.legacy then
    if not exists (select 1 from invoices i where i.transaction_id = new.id) then
      raise exception
        'Proof of payment is required: attach an invoice image before submitting.'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;

create trigger trg_invoice_required
  before insert or update of status on transactions
  for each row execute function enforce_invoice_required();

-- ---------- FR-5: the Purchase Order gate ----------
-- PO_REQUIRED blocks unless a Plant Head has recorded an override.
-- PO_IF_ASSET blocks at or above the category threshold, same escape.
create or replace function enforce_po_gate() returns trigger
language plpgsql as $$
declare
  v_rule      payment_rule;
  v_group     text;
  v_cat       text;
  v_threshold numeric(14,2);
begin
  if new.ledger_side <> 'debit' or new.legacy then return new; end if;
  if new.status not in ('submitted','approved') then return new; end if;

  select c.payment_rule, c.erp_item_group, c.name,
         coalesce(t.threshold_inr, 5000)
    into v_rule, v_group, v_cat, v_threshold
  from categories c
  left join category_thresholds t on t.category_id = c.id
  where c.id = new.category_id;

  if new.po_override then return new; end if;  -- override already validated by constraint

  if v_rule = 'PO_REQUIRED' then
    raise exception
      'This item falls under % (%). Raise a Purchase Order in ERP instead of paying from scrap cash.',
      v_cat, coalesce(v_group,'asset') using errcode = 'check_violation';
  end if;

  if v_rule = 'PO_IF_ASSET' and new.amount >= v_threshold then
    raise exception
      'This item falls under % and the amount is at or above the Rs % threshold. Raise a Purchase Order in ERP instead of paying cash.',
      v_cat, v_threshold using errcode = 'check_violation';
  end if;

  return new;
end $$;

create trigger trg_po_gate
  before insert or update on transactions
  for each row execute function enforce_po_gate();

-- ---------- FR-6: approved transactions are immutable ----------
create or replace function enforce_immutable_approved() returns trigger
language plpgsql as $$
begin
  if old.status = 'approved' and new.status = 'approved' then
    if row(new.amount, new.item_id, new.txn_date, new.plant_id, new.ledger_side)
       is distinct from
       row(old.amount, old.item_id, old.txn_date, old.plant_id, old.ledger_side) then
      raise exception
        'An approved transaction cannot be edited. Post a reversal entry instead.'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;

create trigger trg_immutable_approved
  before update on transactions
  for each row execute function enforce_immutable_approved();

-- ---------- category is always derived from the item ----------
create or replace function sync_category_from_item() returns trigger
language plpgsql as $$
declare v_cat uuid; v_side ledger_side; v_approved uuid;
begin
  select category_id, ledger_side, approved_by into v_cat, v_side, v_approved
  from items where id = new.item_id;

  if v_approved is null then
    raise exception 'This item is awaiting categorisation by an administrator and cannot be used yet.'
      using errcode = 'check_violation';
  end if;
  if v_side <> new.ledger_side then
    raise exception 'Item does not belong to the % side of the ledger.', new.ledger_side
      using errcode = 'check_violation';
  end if;

  new.category_id := v_cat;
  new.updated_at  := now();
  return new;
end $$;

create trigger trg_sync_category
  before insert or update of item_id on transactions
  for each row execute function sync_category_from_item();

-- ---------- audit trail ----------
create or replace function write_audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_action text;
begin
  v_action := lower(tg_op);
  if tg_op = 'UPDATE' then
    if new.po_override and not old.po_override then v_action := 'override';
    elsif new.status is distinct from old.status then v_action := new.status::text;
    end if;
  end if;

  insert into audit_log (table_name, record_id, action, actor_id, old_value, new_value)
  values (tg_table_name,
          coalesce(new.id, old.id),
          v_action,
          auth.uid(),
          case when tg_op = 'INSERT' then null else to_jsonb(old) end,
          case when tg_op = 'DELETE' then null else to_jsonb(new) end);
  return coalesce(new, old);
end $$;

create trigger trg_audit_transactions
  after insert or update or delete on transactions
  for each row execute function write_audit();

create trigger trg_audit_items
  after insert or update or delete on items
  for each row execute function write_audit();

-- ---------- notify on override (Decision 2, safeguard 5) ----------
create or replace function notify_on_override() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.po_override and (tg_op = 'INSERT' or not old.po_override) then
    insert into notifications (kind, transaction_id, recipient_id, payload)
    select 'po_override', new.id, p.id,
           jsonb_build_object('amount', new.amount,
                              'reason', new.po_override_reason,
                              'category_id', new.category_id)
    from profiles p where p.role = 'admin' and p.status = 'active';
  end if;
  return new;
end $$;

create trigger trg_notify_override
  after insert or update of po_override on transactions
  for each row execute function notify_on_override();

-- ---------- running balance, per plant (Decision 1) ----------
create or replace view plant_balances as
select
  pl.id   as plant_id,
  pl.code,
  pl.name,
  coalesce(sum(t.amount) filter (
    where t.ledger_side = 'credit' and t.status = 'approved'
      and coalesce(t.payment_mode,'cash') <> 'credit'), 0) as total_credit,
  coalesce(sum(t.amount) filter (
    where t.ledger_side = 'debit'  and t.status = 'approved'
      and coalesce(t.payment_mode,'cash') <> 'credit'), 0) as total_debit,
  coalesce(sum(t.amount) filter (
    where t.ledger_side = 'credit' and t.status = 'approved'
      and coalesce(t.payment_mode,'cash') <> 'credit'), 0)
  - coalesce(sum(t.amount) filter (
    where t.ledger_side = 'debit'  and t.status = 'approved'
      and coalesce(t.payment_mode,'cash') <> 'credit'), 0) as balance,
  coalesce(sum(t.amount) filter (where t.status = 'submitted'), 0) as pending_amount
from plants pl
left join transactions t on t.plant_id = pl.id
group by pl.id, pl.code, pl.name;
