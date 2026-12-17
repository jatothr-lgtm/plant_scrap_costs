-- One bill, many lines.
--
-- A single invoice often covers several things from different categories
-- (cartons and plastic film sold to one buyer; tea, a bearing and gloves from
-- one shop). Each thing stays its own transaction row, so every per-line rule
-- keeps working unchanged: the item comes from the master, the category is
-- derived from it, the PO gate looks at that line's category and amount, and
-- balances and reports add up rows as before.
--
-- The rows of one bill share bill_id = the id of the first row (the lead).
-- The invoice is attached to the lead and is the proof for every line on it:
-- no line of a bill can be submitted or approved until that invoice exists.

alter table transactions
  add column bill_id uuid references transactions(id) on delete cascade;
create index on transactions (bill_id);

-- Lines of a bill must agree with their lead on everything the invoice proves.
create or replace function enforce_bill_consistency() returns trigger
language plpgsql set search_path = public as $$
declare l transactions%rowtype;
begin
  if new.bill_id is null or new.bill_id = new.id then return new; end if;
  select * into l from transactions where id = new.bill_id;
  if not found then
    raise exception 'This line points at a bill that does not exist.' using errcode = 'check_violation';
  end if;
  if l.bill_id is distinct from l.id then
    raise exception 'A bill line must point at the first line of its bill.' using errcode = 'check_violation';
  end if;
  if (new.plant_id, new.ledger_side, new.txn_date, new.created_by)
     is distinct from (l.plant_id, l.ledger_side, l.txn_date, l.created_by) then
    raise exception 'Every line of a bill must have the same plant, side, date and author.'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger trg_bill_consistency
  before insert or update of bill_id, plant_id, ledger_side, txn_date on transactions
  for each row execute function enforce_bill_consistency();

-- Proof of payment: the line's own invoice, or its bill's.
create or replace function enforce_invoice_required() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status in ('submitted','approved') and not new.legacy then
    if not exists (
      select 1 from invoices i
      where i.transaction_id = new.id
         or (new.bill_id is not null and i.transaction_id = new.bill_id)
    ) then
      raise exception
        'Proof of payment is required: attach an invoice image before submitting.'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;

-- The OCR cross-check compares the invoice with the whole bill, not one line.
create or replace function check_invoice_amount() returns trigger
language plpgsql set search_path = public as $$
declare
  v_bill    uuid;
  v_typed   numeric(14,2);
  v_diff    numeric(14,2);
  v_abs     numeric;
  v_pct     numeric;
  v_warn    numeric;
  v_allow   numeric;
begin
  if new.grand_total is null then
    new.amount_matches  := null;
    new.amount_variance := null;
    return new;
  end if;

  select coalesce(bill_id, id) into v_bill from transactions where id = new.transaction_id;
  select sum(amount) into v_typed from transactions
   where id = v_bill or bill_id = v_bill;
  if v_typed is null then return new; end if;

  v_diff := new.grand_total - v_typed;
  new.amount_variance := v_diff;

  v_abs  := setting_num('ocr_tolerance','accept_abs');
  v_pct  := setting_num('ocr_tolerance','accept_pct');
  v_warn := setting_num('ocr_tolerance','warn_pct');
  v_allow := greatest(v_abs, (v_pct / 100.0) * new.grand_total);

  if abs(v_diff) <= v_allow then
    new.amount_matches := true;
  elsif abs(v_diff) <= (v_warn / 100.0) * new.grand_total then
    new.amount_matches := false;
  else
    raise exception
      'The invoice total and the amount entered do not agree. Invoice reads Rs %, you entered Rs % (difference Rs %, more than %%%). Correct the amount or capture the right invoice.',
      new.grand_total, v_typed, abs(v_diff), v_warn
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

-- Stale drafts: a bill line counts as proven if its bill has an invoice.
create or replace function purge_stale_drafts() returns integer
language plpgsql security definer set search_path = public as $$
declare v_hours int; v_deleted int;
begin
  v_hours := setting_num('draft_purge_hours');
  with gone as (
    delete from transactions t
    where t.status = 'draft'
      and not t.legacy
      and t.created_at < now() - make_interval(hours => v_hours)
      and not exists (select 1 from invoices i
                      where i.transaction_id = t.id
                         or (t.bill_id is not null and i.transaction_id = t.bill_id))
    returning 1)
  select count(*) into v_deleted from gone;
  return v_deleted;
end $$;

revoke execute on function purge_stale_drafts() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function purge_stale_drafts() from anon, authenticated';
  end if;
end $$;

-- The variance report shows what was typed for the whole bill.
create or replace view v_amount_variance_report as
select t.id, pl.code as plant_code, t.txn_date,
       (select sum(b.amount) from transactions b
         where coalesce(b.bill_id, b.id) = coalesce(t.bill_id, t.id))::numeric(14,3) as typed_amount,
       inv.grand_total as invoice_total, inv.amount_variance,
       round(abs(inv.amount_variance) / nullif(inv.grand_total,0) * 100, 2) as variance_pct,
       inv.vendor_name, inv.invoice_number, t.status
from invoices inv
join transactions t on t.id = inv.transaction_id
join plants pl      on pl.id = t.plant_id
where inv.amount_matches is false;
alter view v_amount_variance_report set (security_invoker = on);
