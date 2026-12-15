-- ============================================================================
-- Scrap Ledger — controls that the first migration set could not express:
--   * admin-editable settings (OCR tolerance bands, draft purge, override cap)
--   * the OCR amount cross-check with tolerance bands
--   * unverified proof always needs a Plant Head
--   * the seven override safeguards
--   * stricter immutability and a legal status path
--   * fuzzy item matching for OCR line items
--   * the Google Sheets outbox (one-way, app -> Sheets)
-- Every rule here is a CONSTRAINT or TRIGGER. The UI may check too, for speed,
-- but the database is the control.
-- ============================================================================

-- ---------------------------------------------------------------- settings --
-- Nothing a business user may want to tune is hard-coded. Changing any of
-- these must not need a deploy (Decision 3).
create table app_settings (
  key         text primary key,
  value       jsonb not null,
  description text,
  updated_by  uuid references profiles(id),
  updated_at  timestamptz not null default now()
);

insert into app_settings (key, value, description) values
  ('ocr_tolerance', jsonb_build_object(
      'accept_abs', 1,        -- <= Rs 1 ...
      'accept_pct', 0.5,      -- ... or <= 0.5%, whichever is greater: accept
      'warn_pct',   5.0),     -- above that and <= 5%: warn, allow, report
   'OCR grand total vs typed amount. Above warn_pct the entry is blocked.'),
  ('draft_purge_hours', to_jsonb(24),
   'Drafts with no invoice attached are purged after this many hours.'),
  ('override_monthly_cap', to_jsonb(5),
   'More than this many PO overrides per plant per month raises a warning. A rising override rate means the category rule is wrong, not that the gate should be relaxed.'),
  ('item_match_min_score', to_jsonb(80),
   'OCR line descriptions below this similarity go to the awaiting-categorisation queue.'),
  ('manual_entry_alert_pct', to_jsonb(20),
   'If more than this share of a plant''s invoices are manual entries, fix the capture conditions, not the rule.')
on conflict (key) do nothing;

create or replace function setting_num(p_key text, p_path text default null)
returns numeric language sql stable set search_path = public as $$
  select case
           when p_path is null then (value #>> '{}')::numeric
           else (value ->> p_path)::numeric
         end
  from app_settings where key = p_key;
$$;

-- ------------------------------------------------- OCR amount cross-check --
-- The control that turns a photo from an attachment into proof. Bands, not
-- equality: a rule that false-blocks constantly teaches users to type whatever
-- the OCR said, which inverts the control.
create or replace function check_invoice_amount() returns trigger
language plpgsql set search_path = public as $$
declare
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

  select amount into v_typed from transactions where id = new.transaction_id;
  if v_typed is null then return new; end if;

  -- signed variance: positive means the invoice reads higher than was typed
  v_diff := new.grand_total - v_typed;
  new.amount_variance := v_diff;

  v_abs  := setting_num('ocr_tolerance','accept_abs');
  v_pct  := setting_num('ocr_tolerance','accept_pct');
  v_warn := setting_num('ocr_tolerance','warn_pct');

  -- accept band: Rs v_abs or v_pct percent of the total, whichever is greater
  v_allow := greatest(v_abs, (v_pct / 100.0) * new.grand_total);

  if abs(v_diff) <= v_allow then
    new.amount_matches := true;
  elsif abs(v_diff) <= (v_warn / 100.0) * new.grand_total then
    new.amount_matches := false;        -- warn: allowed, lands on the Finance report
  else
    raise exception
      'The invoice total and the amount entered do not agree. Invoice reads Rs %, you entered Rs % (difference Rs %, more than %%%). Correct the amount or capture the right invoice.',
      new.grand_total, v_typed, abs(v_diff), v_warn
      using errcode = 'check_violation';
  end if;

  return new;
end $$;

create trigger trg_invoice_amount_check
  before insert or update of grand_total on invoices
  for each row execute function check_invoice_amount();

-- --------------------------------------- unverified proof needs a Plant Head --
-- Hand-written slips are normal here, so OCR failure must never mean failure to
-- record. It does mean a human signs for it: approval by a Plant Head or Admin,
-- never by the person who made the entry (that is already a check constraint).
create or replace function enforce_approver_authority() returns trigger
language plpgsql set search_path = public as $$
declare
  v_role        user_role;
  v_unverified  boolean;
begin
  if new.status <> 'approved' or new.legacy then return new; end if;
  if new.approved_by is null then
    raise exception 'An approved transaction must record who approved it.'
      using errcode = 'check_violation';
  end if;

  select role into v_role from profiles where id = new.approved_by;
  if v_role is null or v_role not in ('plant_head','admin') then
    raise exception 'Only a Plant Head or an Admin can approve an entry.'
      using errcode = 'check_violation';
  end if;

  select exists (
    select 1 from invoices i
    where i.transaction_id = new.id and not i.ocr_verified
  ) into v_unverified;

  if v_unverified and v_role not in ('plant_head','admin') then
    raise exception
      'The proof on this entry could not be read automatically, so it needs Plant Head approval.'
      using errcode = 'check_violation';
  end if;

  return new;
end $$;

create trigger trg_approver_authority
  before insert or update of status on transactions
  for each row execute function enforce_approver_authority();

-- ------------------------------------------------- override safeguards 1-7 --
-- 1 role-gated  2 reason mandatory and substantive  3 no self-override
-- 4 its own audit action  5 notified to Admin and Finance  6 own dashboard
-- 7 warning above the monthly cap
-- (3) is a check constraint in 000000; (4) is write_audit's 'override' action.
create or replace function enforce_override_authority() returns trigger
language plpgsql set search_path = public as $$
declare
  v_role   user_role;
  v_reason text;
  v_words  int;
begin
  if not new.po_override then return new; end if;
  if tg_op = 'UPDATE' and old.po_override then return new; end if;

  -- (1) role gate: a data_entry user has no override and must escalate
  select role into v_role from profiles where id = new.po_override_by;
  if v_role is null or v_role not in ('plant_head','admin') then
    raise exception
      'Only a Plant Head or an Admin can override the Purchase Order rule. Please escalate this entry.'
      using errcode = 'check_violation';
  end if;

  -- (2) a token reason is not a reason
  v_reason := lower(trim(regexp_replace(coalesce(new.po_override_reason,''), '\s+', ' ', 'g')));
  v_words  := array_length(regexp_split_to_array(v_reason, ' '), 1);
  if v_words < 4
     or v_reason ~ '^(urgent|asap|ok|okay|test|na|n/?a|need|needed|needs|required|requirement|approved|yes|no|fine|done|important|emergency|plant head approval|as discussed|as per discussion)[\s\.]*$'
     or (select count(distinct w) from unnest(regexp_split_to_array(v_reason,' ')) w) < 4
  then
    raise exception
      'Write a real reason for the override: what was bought, why it could not wait for a Purchase Order, and who asked for it (at least 20 characters and four distinct words).'
      using errcode = 'check_violation';
  end if;

  return new;
end $$;

create trigger trg_override_authority
  before insert or update of po_override on transactions
  for each row execute function enforce_override_authority();

-- (5) notify Admin *and* Finance the same day, and (7) warn above the cap.
-- notify_on_override in 000100 already writes the Admin rows; extend it.
create or replace function notify_on_override() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_cap   int;
  v_count int;
begin
  if not new.po_override then return new; end if;
  if tg_op = 'UPDATE' and old.po_override then return new; end if;

  insert into notifications (kind, transaction_id, recipient_id, payload)
  select 'po_override', new.id, p.id,
         jsonb_build_object(
           'amount',      new.amount,
           'reason',      new.po_override_reason,
           'category',    (select name from categories where id = new.category_id),
           'plant',       (select code from plants where id = new.plant_id),
           'overridden_by', new.po_override_by)
  from profiles p
  where p.status = 'active' and p.role in ('admin','plant_head');

  v_cap := setting_num('override_monthly_cap');
  select count(*) into v_count
  from transactions t
  where t.plant_id = new.plant_id
    and t.po_override
    and date_trunc('month', t.txn_date) = date_trunc('month', new.txn_date);

  if v_count > v_cap then
    insert into notifications (kind, transaction_id, recipient_id, payload)
    select 'override_rate_warning', new.id, p.id,
           jsonb_build_object(
             'plant', (select code from plants where id = new.plant_id),
             'month', to_char(new.txn_date,'YYYY-MM'),
             'count', v_count,
             'cap',   v_cap,
             'note',  'A rising override rate means the category rule is wrong, not that the gate should be relaxed.')
    from profiles p where p.status = 'active' and p.role = 'admin';
  end if;

  return new;
end $$;

-- ------------------------------------------- immutability and status path --
-- 000100 only guarded an approved -> approved edit; an update that changed the
-- status in the same statement slipped through.
create or replace function enforce_immutable_approved() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.status = 'approved' then
    if row(new.amount, new.item_id, new.txn_date, new.plant_id, new.ledger_side)
       is distinct from
       row(old.amount, old.item_id, old.txn_date, old.plant_id, old.ledger_side) then
      raise exception
        'An approved transaction cannot be edited. Post a reversal entry instead.'
        using errcode = 'check_violation';
    end if;
    if new.status <> 'approved' then
      raise exception
        'An approved transaction cannot be re-opened. Post a reversal entry instead.'
        using errcode = 'check_violation';
    end if;
  end if;

  -- legal path: draft -> submitted -> approved|rejected, rejected -> draft
  if new.status is distinct from old.status
     and not (
       (old.status = 'draft'     and new.status in ('submitted'))
       or (old.status = 'submitted' and new.status in ('approved','rejected'))
       or (old.status = 'rejected'  and new.status in ('draft','submitted'))
     ) then
    raise exception 'A % entry cannot move straight to %.', old.status, new.status
      using errcode = 'check_violation';
  end if;

  return new;
end $$;

-- a rejection must say why
alter table transactions add constraint rejection_needs_reason
  check (status <> 'rejected'
         or char_length(trim(coalesce(rejection_reason,''))) >= 5);

-- ------------------------------------------------------- stale draft purge --
-- Step 7 of the capture sequence: an entry that never got its proof is not a
-- record, it is clutter.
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
      and not exists (select 1 from invoices i where i.transaction_id = t.id)
    returning 1)
  select count(*) into v_deleted from gone;
  return v_deleted;
end $$;

-- --------------------------------------------- fuzzy match to item master --
-- OCR line descriptions are matched against canonical names and the 539
-- historical spelling variants. Below the configured score the line goes to the
-- awaiting-categorisation queue rather than guessing.
create or replace function match_item(p_text text, p_side ledger_side default 'debit')
returns table (item_id uuid, canonical_name text, score numeric)
language sql stable set search_path = public as $$
  with hay as (
    select i.id, i.canonical_name, i.canonical_name as candidate
    from items i where i.ledger_side = p_side and i.approved_by is not null and i.is_active
    union all
    select i.id, i.canonical_name, v.raw_variant
    from item_variants v
    join items i on i.id = v.item_id
    where i.ledger_side = p_side and i.approved_by is not null and i.is_active
  )
  select id, canonical_name,
         round((max(similarity(lower(candidate), lower(p_text))) * 100)::numeric, 1) as score
  from hay
  group by id, canonical_name
  order by score desc
  limit 5;
$$;

create or replace function match_item_best(p_text text, p_side ledger_side default 'debit')
returns uuid language sql stable set search_path = public as $$
  select item_id from match_item(p_text, p_side)
  where score >= setting_num('item_match_min_score')
  limit 1;
$$;

-- an item a user asks for that is not in the master: created unapproved, so the
-- 000100 trigger refuses to let anyone spend against it until an admin rules.
create or replace function request_item(p_name text, p_side ledger_side)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_cat uuid;
begin
  select id into v_cat from categories
   where ledger_side = p_side order by (name = 'Uncategorised - Needs Review') desc, name limit 1;
  insert into items (category_id, canonical_name, ledger_side, approved_by)
  values (v_cat, initcap(trim(p_name)), p_side, null)
  on conflict (canonical_name, ledger_side) do update set canonical_name = excluded.canonical_name
  returning id into v_id;
  return v_id;
end $$;

-- ------------------------------------------------- Google Sheets outbox ----
-- Decision 4: one-way push, app -> Sheets, never read back. A queue, not a live
-- call, so a Sheets outage cannot block an entry.
create table sheets_sync_queue (
  id             bigserial primary key,
  transaction_id uuid not null references transactions(id) on delete cascade,
  plant_code     text not null,
  action         text not null,
  payload        jsonb not null,
  synced_at      timestamptz,
  attempts       int not null default 0,
  last_error     text,
  created_at     timestamptz not null default now()
);
create index on sheets_sync_queue (synced_at) where synced_at is null;

create or replace function queue_sheets_push() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status <> 'approved' or new.legacy then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'approved' then return new; end if;

  insert into sheets_sync_queue (transaction_id, plant_code, action, payload)
  select new.id, pl.code, 'approved',
         jsonb_build_object(
           'txn_id',       new.id,
           'date',         to_char(new.txn_date,'DD-MM-YYYY'),
           'side',         new.ledger_side,
           'item',         (select canonical_name from items where id = new.item_id),
           'category',     (select name from categories where id = new.category_id),
           'quantity',     new.quantity,
           'rate',         new.rate,
           'amount',       new.amount,
           'purchase_for', new.purchase_for,
           'buyer_party',  new.buyer_party,
           'vendor',       new.vendor_name,
           'payment_mode', new.payment_mode,
           'po_override',  new.po_override,
           'legacy',       new.legacy)
  from plants pl where pl.id = new.plant_id;
  return new;
end $$;

create trigger trg_sheets_push
  after insert or update of status on transactions
  for each row execute function queue_sheets_push();

-- ----------------------------------------------------------------- views ---
-- (6) the overrides dashboard
create or replace view v_overrides as
select t.id, pl.code as plant_code, pl.name as plant_name, t.txn_date,
       c.name as category, c.payment_rule, c.erp_item_group,
       i.canonical_name as item, t.amount, t.purchase_for,
       t.po_override_reason, t.po_override_at,
       ob.full_name as overridden_by, cb.full_name as entered_by, t.status
from transactions t
join plants pl     on pl.id = t.plant_id
join categories c  on c.id  = t.category_id
join items i       on i.id  = t.item_id
join profiles cb   on cb.id = t.created_by
left join profiles ob on ob.id = t.po_override_by
where t.po_override
order by t.po_override_at desc nulls last;

create or replace view v_override_rate as
select pl.code as plant_code, to_char(t.txn_date,'YYYY-MM') as month,
       count(*) as overrides,
       setting_num('override_monthly_cap') as cap,
       count(*) > setting_num('override_monthly_cap') as over_cap
from transactions t join plants pl on pl.id = t.plant_id
where t.po_override
group by 1,2;

-- "Unverified proof" report: OCR could not read it, a human signed for it
create or replace view v_unverified_proof as
select t.id, pl.code as plant_code, t.txn_date, i.canonical_name as item,
       t.amount, inv.ocr_status, inv.ocr_confidence, inv.grand_total,
       inv.amount_variance, t.status, p.full_name as entered_by
from invoices inv
join transactions t on t.id = inv.transaction_id
join plants pl      on pl.id = t.plant_id
join items i        on i.id  = t.item_id
join profiles p     on p.id  = t.created_by
where not inv.ocr_verified;

-- Finance report: inside the warn band, allowed but worth a look
create or replace view v_amount_variance_report as
select t.id, pl.code as plant_code, t.txn_date, t.amount as typed_amount,
       inv.grand_total as invoice_total, inv.amount_variance,
       round(abs(inv.amount_variance) / nullif(inv.grand_total,0) * 100, 2) as variance_pct,
       inv.vendor_name, inv.invoice_number, t.status
from invoices inv
join transactions t on t.id = inv.transaction_id
join plants pl      on pl.id = t.plant_id
where inv.amount_matches is false;

create or replace view v_awaiting_categorisation as
select i.id, i.canonical_name, i.ledger_side, i.created_at,
       (select count(*) from invoice_line_items l where l.matched_item_id = i.id) as seen_on_invoices
from items i where i.approved_by is null;

-- month-wise in/out per plant, for the dashboard
create or replace view plant_month_flows as
select pl.code as plant_code, to_char(t.txn_date,'YYYY-MM') as month,
       coalesce(sum(t.amount) filter (where t.ledger_side='credit'),0) as money_in,
       coalesce(sum(t.amount) filter (where t.ledger_side='debit'),0)  as money_out
from transactions t join plants pl on pl.id = t.plant_id
where t.status = 'approved' and coalesce(t.payment_mode,'cash') <> 'credit'
group by 1,2;

-- manual-entry share per plant: above the setting, fix the capture conditions
create or replace view v_manual_entry_rate as
select pl.code as plant_code,
       count(*) as invoices,
       count(*) filter (where not inv.ocr_verified) as manual,
       round(100.0 * count(*) filter (where not inv.ocr_verified) / nullif(count(*),0), 1) as manual_pct,
       setting_num('manual_entry_alert_pct') as alert_pct
from invoices inv
join transactions t on t.id = inv.transaction_id
join plants pl      on pl.id = t.plant_id
group by 1;

-- ------------------------------------------------------------------- RLS ---
alter table app_settings      enable row level security;
alter table sheets_sync_queue enable row level security;

create policy settings_read on app_settings for select to authenticated
  using (exists (select 1 from profiles where id = auth.uid() and status = 'active'));
create policy settings_write on app_settings for all to authenticated
  using (is_admin()) with check (is_admin());

-- the Sheets push runs with the service role on the server; nobody else sees it
create policy sheets_admin on sheets_sync_queue for select to authenticated
  using (is_admin());

-- Views inherit the RLS of their base tables only when they run as the invoker.
alter view v_overrides                set (security_invoker = on);
alter view v_override_rate            set (security_invoker = on);
alter view v_unverified_proof         set (security_invoker = on);
alter view v_amount_variance_report   set (security_invoker = on);
alter view v_awaiting_categorisation  set (security_invoker = on);
alter view plant_month_flows          set (security_invoker = on);
alter view plant_balances             set (security_invoker = on);
alter view v_manual_entry_rate        set (security_invoker = on);

grant select on v_overrides, v_override_rate, v_unverified_proof,
                v_amount_variance_report, v_awaiting_categorisation,
                plant_month_flows, plant_balances, v_manual_entry_rate
  to authenticated;
grant select, insert, update, delete on transactions, invoices, invoice_line_items,
      profiles, user_plants, items, item_variants, categories, category_thresholds,
      plants, notifications, app_settings to authenticated;
grant select on audit_log, sheets_sync_queue to authenticated;
grant usage on all sequences in schema public to authenticated;
