-- Vehicle details, payment status, and the photo stamp.
--
-- Additive only: every existing rule keeps working. Two new columns on
-- transactions, and the cash-balance rule learns one more way of saying
-- "not paid yet".
--
--   * vehicle_details: free text (vehicle number, driver, transporter).
--   * payment_status:  'paid' or 'unpaid'. An unpaid entry may leave the
--     payment mode blank, and like a credit purchase it does not move the
--     cash balance. The legacy 'credit' mode still means unpaid: the trigger
--     below keeps the two in step, so old rows and old clients agree.
--
-- The invoice row already carries captured_at, gps_lat and gps_lng; the
-- app now fills them at the moment the photo is taken and stamps them onto
-- the image itself.

alter table transactions add column if not exists vehicle_details text;
alter table transactions add column if not exists payment_status text not null default 'paid';

do $$ begin
  alter table transactions add constraint transactions_payment_status_check
    check (payment_status in ('paid','unpaid'));
exception when duplicate_object then null; end $$;

do $$ begin
  alter table transactions add constraint transactions_vehicle_details_len
    check (vehicle_details is null or char_length(vehicle_details) <= 200);
exception when duplicate_object then null; end $$;

-- Rows bought on credit were unpaid all along.
update transactions set payment_status = 'unpaid'
 where payment_mode = 'credit' and payment_status <> 'unpaid';

create or replace function sync_payment_status() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.payment_mode = 'credit' then new.payment_status := 'unpaid'; end if;
  return new;
end $$;

drop trigger if exists trg_sync_payment_status on transactions;
create trigger trg_sync_payment_status
  before insert or update of payment_mode, payment_status on transactions
  for each row execute function sync_payment_status();

-- ---------- the cash balance: approved, paid, and not on credit ----------
create or replace view plant_balances as
select
  pl.id   as plant_id,
  pl.code,
  pl.name,
  coalesce(sum(t.amount) filter (
    where t.ledger_side = 'credit' and t.status = 'approved' and t.payment_status = 'paid'
      and coalesce(t.payment_mode,'cash') <> 'credit'), 0) as total_credit,
  coalesce(sum(t.amount) filter (
    where t.ledger_side = 'debit'  and t.status = 'approved' and t.payment_status = 'paid'
      and coalesce(t.payment_mode,'cash') <> 'credit'), 0) as total_debit,
  coalesce(sum(t.amount) filter (
    where t.ledger_side = 'credit' and t.status = 'approved' and t.payment_status = 'paid'
      and coalesce(t.payment_mode,'cash') <> 'credit'), 0)
  - coalesce(sum(t.amount) filter (
    where t.ledger_side = 'debit'  and t.status = 'approved' and t.payment_status = 'paid'
      and coalesce(t.payment_mode,'cash') <> 'credit'), 0) as balance,
  coalesce(sum(t.amount) filter (where t.status = 'submitted'), 0) as pending_amount
from plants pl
left join transactions t on t.plant_id = pl.id
group by pl.id, pl.code, pl.name;

create or replace view plant_month_flows as
select pl.code as plant_code, to_char(t.txn_date,'YYYY-MM') as month,
       coalesce(sum(t.amount) filter (where t.ledger_side='credit'),0) as money_in,
       coalesce(sum(t.amount) filter (where t.ledger_side='debit'),0)  as money_out
from transactions t join plants pl on pl.id = t.plant_id
where t.status = 'approved' and t.payment_status = 'paid'
  and coalesce(t.payment_mode,'cash') <> 'credit'
group by 1,2;

alter view plant_month_flows set (security_invoker = on);
alter view plant_balances    set (security_invoker = on);

-- ---------- the sheets queue carries the new fields too ----------
create or replace function queue_sheets_push() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status <> 'approved' or new.legacy then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'approved' then return new; end if;

  insert into sheets_sync_queue (transaction_id, plant_code, action, payload)
  select new.id, pl.code, 'approved',
         jsonb_build_object(
           'txn_id',          new.id,
           'date',            to_char(new.txn_date,'DD-MM-YYYY'),
           'side',            new.ledger_side,
           'item',            (select canonical_name from items where id = new.item_id),
           'category',        (select name from categories where id = new.category_id),
           'quantity',        new.quantity,
           'rate',            new.rate,
           'amount',          new.amount,
           'purchase_for',    new.purchase_for,
           'buyer_party',     new.buyer_party,
           'vendor',          new.vendor_name,
           'payment_mode',    new.payment_mode,
           'payment_status',  new.payment_status,
           'vehicle_details', new.vehicle_details,
           'po_override',     new.po_override,
           'legacy',          new.legacy)
  from plants pl where pl.id = new.plant_id;
  return new;
end $$;
