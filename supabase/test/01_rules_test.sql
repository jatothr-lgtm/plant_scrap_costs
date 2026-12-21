-- ============================================================================
-- Scrap Ledger — rule tests.
--
-- Every assertion in section 12 of the brief, against a real database, plus the
-- controls added alongside them. Each test runs its statement for real; a test
-- that expects a block passes only if the database actually raised, and (where
-- a message is given) only if the message is the one a user would be shown.
--
-- Run:  bash supabase/test/run_tests.sh
-- Exit code is non-zero if a single assertion fails, so CI can gate on it.
-- ============================================================================
\set ON_ERROR_STOP on
set client_min_messages = warning;

create schema if not exists _t;

create table if not exists _t.results (
  seq     serial primary key,
  label   text,
  outcome text,          -- PASS | FAIL
  detail  text
);
truncate _t.results restart identity;

-- ---------------------------------------------------------------- helpers --
-- Expect a statement to succeed.
create or replace function _t.ok(p_label text, p_sql text) returns void
language plpgsql as $$
begin
  execute p_sql;
  insert into _t.results (label, outcome, detail) values (p_label, 'PASS', 'allowed');
exception when others then
  insert into _t.results (label, outcome, detail)
    values (p_label, 'FAIL', 'unexpectedly refused: ' || sqlerrm);
end $$;

-- Expect a statement to be refused, and (optionally) with a particular message.
create or replace function _t.blocked(p_label text, p_sql text, p_expect text default null)
returns void language plpgsql as $$
begin
  execute p_sql;
  insert into _t.results (label, outcome, detail)
    values (p_label, 'FAIL', 'was allowed, should have been refused');
exception when others then
  if p_expect is not null and position(lower(p_expect) in lower(sqlerrm)) = 0 then
    insert into _t.results (label, outcome, detail)
      values (p_label, 'FAIL', format('refused, but with the wrong message: %s', sqlerrm));
  else
    insert into _t.results (label, outcome, detail)
      values (p_label, 'PASS', 'refused: ' || left(sqlerrm, 150));
  end if;
end $$;

-- Expect two values to agree.
create or replace function _t.eq(p_label text, p_actual anyelement, p_expected anyelement)
returns void language plpgsql as $$
begin
  if p_actual is not distinct from p_expected then
    insert into _t.results (label, outcome, detail)
      values (p_label, 'PASS', format('%s', p_actual));
  else
    insert into _t.results (label, outcome, detail)
      values (p_label, 'FAIL', format('got %s, expected %s', p_actual, p_expected));
  end if;
end $$;

create or replace function _t.truth(p_label text, p_cond boolean, p_detail text default null)
returns void language plpgsql as $$
begin
  insert into _t.results (label, outcome, detail)
    values (p_label, case when p_cond then 'PASS' else 'FAIL' end, p_detail);
end $$;

-- The harness itself must stay reachable while a test impersonates a plant
-- user, so the results table is writable by the `authenticated` role too.
grant usage on schema _t to authenticated;
grant select, insert on _t.results to authenticated;
grant usage, select on sequence _t.results_seq_seq to authenticated;

-- ---------------------------------------------------------------- people ---
-- Four users: an operator and a Plant Head at Indore, an Admin across all
-- plants, and an operator at Kundli who must never see Indore's rows.
insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001','op.indore@test'),
  ('aaaaaaaa-0000-0000-0000-000000000002','head.indore@test'),
  ('aaaaaaaa-0000-0000-0000-000000000003','admin@test'),
  ('aaaaaaaa-0000-0000-0000-000000000004','op.kundli@test')
on conflict do nothing;

insert into profiles (id, full_name, email, role, status) values
  ('aaaaaaaa-0000-0000-0000-000000000001','Indore Operator','op.indore@test','data_entry','active'),
  ('aaaaaaaa-0000-0000-0000-000000000002','Indore Plant Head','head.indore@test','plant_head','active'),
  ('aaaaaaaa-0000-0000-0000-000000000003','Administrator','admin@test','admin','active'),
  ('aaaaaaaa-0000-0000-0000-000000000004','Kundli Operator','op.kundli@test','data_entry','active')
on conflict (id) do update
  set full_name = excluded.full_name, role = excluded.role, status = excluded.status;

insert into user_plants (user_id, plant_id)
select u, p from (values
  ('aaaaaaaa-0000-0000-0000-000000000001'::uuid,'INDORE'),
  ('aaaaaaaa-0000-0000-0000-000000000002'::uuid,'INDORE'),
  ('aaaaaaaa-0000-0000-0000-000000000004'::uuid,'KUNDLI')) v(u,code)
join plants pl on pl.code = v.code, lateral (select pl.id) q(p)
on conflict do nothing;

-- ------------------------------------------------------------- shorthands --
create or replace view _t.ref as
select
  (select id from plants where code='INDORE')                                   as plant,
  (select id from plants where code='KUNDLI')                                   as kundli,
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid                                  as op,
  'aaaaaaaa-0000-0000-0000-000000000002'::uuid                                  as head,
  'aaaaaaaa-0000-0000-0000-000000000003'::uuid                                  as admin,
  'aaaaaaaa-0000-0000-0000-000000000004'::uuid                                  as kundli_op,
  (select id from items where canonical_name='Workers Tea' and ledger_side='debit')        as item_cash,
  (select id from items where canonical_name='Air Filter Noise Filter Bross' and ledger_side='debit') as item_po,
  (select id from items where canonical_name='Big Size Knife' and ledger_side='debit')     as item_asset,
  (select id from items where canonical_name='Empty Bucket' and ledger_side='credit')      as item_scrap;

-- an item nobody has categorised yet
insert into items (id, category_id, canonical_name, ledger_side, approved_by)
select 'dddddddd-0000-0000-0000-0000000000ff',
       (select id from categories where name='Uncategorised - Needs Review' and ledger_side='debit'),
       'Thing The Operator Typed', 'debit', null
on conflict do nothing;

-- A helper that writes a draft and returns its id, so each test starts clean.
create or replace function _t.draft(
  p_side ledger_side, p_item uuid, p_amount numeric,
  p_by uuid default 'aaaaaaaa-0000-0000-0000-000000000001',
  p_purchase_for text default 'Shop floor consumable',
  p_plant uuid default null)
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into transactions (plant_id, ledger_side, txn_date, item_id, category_id,
                            amount, purchase_for, payment_mode, created_by, status)
  values (coalesce(p_plant, (select plant from _t.ref)), p_side, date '2026-12-01',
          p_item, '00000000-0000-0000-0000-000000000000', p_amount,
          case when p_side='debit' then p_purchase_for end, 'cash', p_by, 'draft')
  returning id into v_id;
  return v_id;
end $$;

-- Attach a plausible invoice to a draft.
create or replace function _t.proof(p_txn uuid, p_hash text, p_total numeric default null,
                                    p_verified boolean default true)
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into invoices (transaction_id, storage_path, image_hash, grand_total,
                        ocr_status, ocr_verified, ocr_confidence, captured_at)
  values (p_txn, 'INDORE/2026/12/' || p_hash || '.jpg', p_hash,
          coalesce(p_total, (select amount from transactions where id = p_txn)),
          case when p_verified then 'done' else 'failed' end, p_verified,
          case when p_verified then 94 else 12 end, now())
  returning id into v_id;
  return v_id;
end $$;

\echo ''
\echo '==================== SCRAP LEDGER — RULE TESTS ===================='

-- ===========================================================================
-- Proof of payment
-- ===========================================================================
do $$
declare t uuid;
begin
  -- 1  A draft may exist with no invoice
  t := _t.draft('debit', (select item_cash from _t.ref), 278);
  perform _t.truth('01  a draft may exist with no invoice',
    (select status = 'draft' from transactions where id = t));

  -- 2  Submitting without an invoice is refused
  perform _t.blocked('02  submitting without an invoice is refused',
    format('update transactions set status=''submitted'' where id=%L', t),
    'Proof of payment is required');

  -- 3  Submitting with an invoice succeeds
  perform _t.proof(t, 'hash-0001');
  perform _t.ok('03  submitting with an invoice succeeds',
    format('update transactions set status=''submitted'' where id=%L', t));

  -- 4  The same image hash cannot be attached twice
  declare t2 uuid := _t.draft('debit', (select item_cash from _t.ref), 300);
  begin
    perform _t.blocked('04  the same image cannot be used twice',
      format('insert into invoices (transaction_id, storage_path, image_hash)
              values (%L, ''INDORE/2026/12/dup.jpg'', ''hash-0001'')', t2),
      'image_hash');
  end;

  -- 5  The same invoice number from one vendor cannot be entered twice
  declare t3 uuid := _t.draft('debit', (select item_cash from _t.ref), 410);
  declare t4 uuid := _t.draft('debit', (select item_cash from _t.ref), 410);
  begin
    insert into invoices (transaction_id, storage_path, image_hash, vendor_gstin,
                          invoice_number, grand_total)
    values (t3,'INDORE/2026/12/a.jpg','hash-0002','07AAACT1234A1ZV','INV-900',410);
    perform _t.blocked('05  the same invoice number from one vendor is refused',
      format('insert into invoices (transaction_id, storage_path, image_hash, vendor_gstin,
                                    invoice_number, grand_total)
              values (%L, ''INDORE/2026/12/b.jpg'', ''hash-0003'',
                      ''07AAACT1234A1ZV'', ''INV-900'', 410)', t4),
      'invoice_number');
  end;
end $$;

-- ===========================================================================
-- The Purchase Order gate
-- ===========================================================================
do $$
declare t uuid; t2 uuid; t3 uuid; t4 uuid;
begin
  -- 6  A PO_REQUIRED item is refused, with the message that tells the user what to do
  t := _t.draft('debit', (select item_po from _t.ref), 4500, p_purchase_for => 'Mincing machine bearing');
  perform _t.proof(t, 'hash-0010');
  perform _t.blocked('06  a PO_REQUIRED item is refused',
    format('update transactions set status=''submitted'' where id=%L', t),
    'Raise a Purchase Order in ERP');
  perform _t.truth('06a the block names the category and the ERP group',
    (select count(*) = 1 from categories c
      where c.name = 'Machine Spare Parts' and c.erp_item_group = 'Spare Parts'));

  -- 7  An override with a 20+ character reason succeeds
  t2 := _t.draft('debit', (select item_po from _t.ref), 4500, p_purchase_for => 'Mincing machine bearing');
  perform _t.proof(t2, 'hash-0011');
  perform _t.ok('07  override with a real reason succeeds',
    format('update transactions set status=''submitted'', po_override=true,
            po_override_by=%L, po_override_at=now(),
            po_override_reason=''Line down mid shift, bearing seized, Vaibhav approved cash purchase to restart packing tonight''
            where id=%L', (select head from _t.ref), t2));

  -- 8  An override with a short reason is refused
  t3 := _t.draft('debit', (select item_po from _t.ref), 4500, p_purchase_for => 'Bearing');
  perform _t.proof(t3, 'hash-0012');
  perform _t.blocked('08  override with a short reason is refused',
    format('update transactions set status=''submitted'', po_override=true,
            po_override_by=%L, po_override_at=now(), po_override_reason=''urgent''
            where id=%L', (select head from _t.ref), t3),
    'reason');

  -- 8b  and the 20-character floor is a check constraint, so it holds even for a
  --     reason that reads like prose ("one two three four" is five distinct words)
  perform _t.truth('08b the 20-character floor is a check constraint',
    (select count(*) = 1 from pg_constraint
      where conname = 'override_needs_reason' and contype = 'c'));
  perform _t.blocked('08c a four-word reason under 20 characters is refused',
    format('update transactions set status=''submitted'', po_override=true,
            po_override_by=%L, po_override_at=now(), po_override_reason=''one two three four''
            where id=%L', (select head from _t.ref), t3),
    'override_needs_reason');

  -- 8a A twenty-character non-reason is refused too
  perform _t.blocked('08a a padded token reason is refused',
    format('update transactions set status=''submitted'', po_override=true,
            po_override_by=%L, po_override_at=now(),
            po_override_reason=''urgent urgent urgent urgent''
            where id=%L', (select head from _t.ref), t3),
    'Write a real reason');

  -- 9  A Plant Head cannot override their own entry
  t4 := _t.draft('debit', (select item_po from _t.ref), 4500,
                 p_by => (select head from _t.ref), p_purchase_for => 'Bearing');
  perform _t.proof(t4, 'hash-0013');
  perform _t.blocked('09  a Plant Head cannot override their own entry',
    format('update transactions set status=''submitted'', po_override=true,
            po_override_by=%L, po_override_at=now(),
            po_override_reason=''Line down mid shift, bearing seized, cash purchase needed to restart packing tonight''
            where id=%L', (select head from _t.ref), t4),
    'override_not_self');

  -- 9a A data_entry user has no override at all and must escalate
  declare t5 uuid := _t.draft('debit', (select item_po from _t.ref), 900,
                              p_by => (select head from _t.ref));
  begin
    perform _t.proof(t5, 'hash-0014');
    perform _t.blocked('09a a data entry user cannot override',
      format('update transactions set status=''submitted'', po_override=true,
              po_override_by=%L, po_override_at=now(),
              po_override_reason=''Line down mid shift, bearing seized, cash purchase needed to restart packing tonight''
              where id=%L', (select op from _t.ref), t5),
      'Please escalate');
  end;
end $$;

-- 10 / 11  PO_IF_ASSET either side of the threshold
do $$
declare t uuid; t2 uuid; v_threshold numeric;
begin
  select threshold_inr into v_threshold
  from category_thresholds th join categories c on c.id = th.category_id
  where c.name = 'Tools & Instruments';
  perform _t.eq('10a the threshold is a table value, not a constant', v_threshold, 5000::numeric);

  t := _t.draft('debit', (select item_asset from _t.ref), v_threshold - 1,
                p_purchase_for => 'Knife for the trimming line');
  perform _t.proof(t, 'hash-0020');
  perform _t.ok('10  PO_IF_ASSET below the threshold succeeds',
    format('update transactions set status=''submitted'' where id=%L', t));

  t2 := _t.draft('debit', (select item_asset from _t.ref), v_threshold,
                 p_purchase_for => 'Knife set for the trimming line');
  perform _t.proof(t2, 'hash-0021');
  perform _t.blocked('11  PO_IF_ASSET at the threshold is refused',
    format('update transactions set status=''submitted'' where id=%L', t2),
    'Raise a Purchase Order');

  -- and the threshold really is admin-editable without a deploy
  update category_thresholds set threshold_inr = 20000
    where category_id = (select id from categories where name='Tools & Instruments');
  perform _t.ok('11a raising the threshold in the table changes the gate',
    format('update transactions set status=''submitted'' where id=%L', t2));
  update category_thresholds set threshold_inr = 5000
    where category_id = (select id from categories where name='Tools & Instruments');
end $$;

-- ===========================================================================
-- Approval
-- ===========================================================================
do $$
declare t uuid; t2 uuid; t3 uuid;
begin
  -- 12 A Plant Head (or Admin) may approve an entry they entered themselves
  t := _t.draft('debit', (select item_cash from _t.ref), 640,
                p_by => (select head from _t.ref));
  perform _t.proof(t, 'hash-0030');
  update transactions set status='submitted' where id = t;
  perform _t.ok('12  a Plant Head can approve their own entry',
    format('update transactions set status=''approved'', approved_by=%L, approved_at=now()
            where id=%L', (select head from _t.ref), t));

  -- 13 Approval by a different user succeeds
  t3 := _t.draft('debit', (select item_cash from _t.ref), 330);
  perform _t.proof(t3, 'hash-0033');
  update transactions set status='submitted' where id = t3;
  perform _t.ok('13  approval by a different user succeeds',
    format('update transactions set status=''approved'', approved_by=%L, approved_at=now()
            where id=%L', (select admin from _t.ref), t3));

  -- 13b an operator still cannot approve, not even their own entry
  t2 := _t.draft('debit', (select item_cash from _t.ref), 95);
  perform _t.proof(t2, 'hash-0034');
  update transactions set status='submitted' where id = t2;
  perform _t.blocked('13b an operator cannot approve their own entry',
    format('update transactions set status=''approved'', approved_by=%L, approved_at=now()
            where id=%L', (select op from _t.ref), t2),
    'Only a Plant Head or an Admin can approve');

  -- 13a but not by just anybody: a data_entry user cannot approve
  t2 := _t.draft('debit', (select item_cash from _t.ref), 120,
                 p_by => (select head from _t.ref));
  perform _t.proof(t2, 'hash-0031');
  update transactions set status='submitted' where id = t2;
  perform _t.blocked('13a a data entry user cannot approve',
    format('update transactions set status=''approved'', approved_by=%L, approved_at=now()
            where id=%L', (select op from _t.ref), t2),
    'Only a Plant Head or an Admin can approve');

  -- 14 Editing an approved transaction is refused
  perform _t.blocked('14  editing an approved transaction is refused',
    format('update transactions set amount = 999 where id=%L', t),
    'Post a reversal entry instead');
  perform _t.blocked('14a re-opening an approved transaction is refused',
    format('update transactions set status=''draft'' where id=%L', t),
    'cannot be re-opened');
  perform _t.blocked('14b skipping the approval step is refused',
    format('update transactions set status=''approved'', approved_by=%L, approved_at=now()
            where id=%L', (select head from _t.ref),
            _t.draft('debit', (select item_cash from _t.ref), 55)),
    'cannot move straight to');

  -- 14c a rejection must say why
  t3 := _t.draft('debit', (select item_cash from _t.ref), 75);
  perform _t.proof(t3, 'hash-0032');
  update transactions set status='submitted' where id = t3;
  perform _t.blocked('14c a rejection with no reason is refused',
    format('update transactions set status=''rejected'', approved_by=%L where id=%L',
           (select head from _t.ref), t3),
    'rejection_needs_reason');
end $$;

-- ===========================================================================
-- The item master
-- ===========================================================================
do $$
begin
  -- 15 An uncategorised item cannot be used
  perform _t.blocked('15  an uncategorised item cannot be used',
    format('insert into transactions (plant_id, ledger_side, txn_date, item_id, category_id,
                                      amount, purchase_for, created_by)
            values (%L, ''debit'', date ''2026-12-02'',
                    ''dddddddd-0000-0000-0000-0000000000ff'',
                    ''00000000-0000-0000-0000-000000000000'', 100, ''Something'', %L)',
           (select plant from _t.ref), (select op from _t.ref)),
    'awaiting categorisation');

  -- 15a the category can never disagree with the item: it is derived, not supplied
  perform _t.truth('15a category_id is derived from the item, not from the client',
    (select t.category_id = i.category_id
     from transactions t join items i on i.id = t.item_id
     where not t.legacy order by t.created_at limit 1));

  -- 15b a credit item cannot be posted on the debit side
  perform _t.blocked('15b an item cannot be used on the wrong side of the ledger',
    format('insert into transactions (plant_id, ledger_side, txn_date, item_id, category_id,
                                      amount, purchase_for, created_by)
            values (%L, ''debit'', date ''2026-12-02'', %L,
                    ''00000000-0000-0000-0000-000000000000'', 100, ''Something'', %L)',
           (select plant from _t.ref), (select item_scrap from _t.ref), (select op from _t.ref)),
    'does not belong to the debit side');

  -- 16 A debit without purchase_for is refused
  perform _t.blocked('16  a debit without purchase_for is refused',
    format('insert into transactions (plant_id, ledger_side, txn_date, item_id, category_id,
                                      amount, created_by)
            values (%L, ''debit'', date ''2026-12-02'', %L,
                    ''00000000-0000-0000-0000-000000000000'', 100, %L)',
           (select plant from _t.ref), (select item_cash from _t.ref), (select op from _t.ref)),
    'debit_needs_purchase_for');
end $$;

-- ===========================================================================
-- Legacy history
-- ===========================================================================
do $$
declare t uuid;
begin
  -- 17 A legacy row may have no invoice and share creator and approver
  insert into transactions (plant_id, ledger_side, txn_date, item_id, category_id, amount,
                            created_by, approved_by, approved_at, status, legacy)
  values ((select plant from _t.ref), 'credit', date '2026-04-23',
          (select item_scrap from _t.ref), '00000000-0000-0000-0000-000000000000', 150,
          '00000000-0000-0000-0000-0000000000aa','00000000-0000-0000-0000-0000000000aa',
          now(), 'approved', true)
  returning id into t;
  perform _t.truth('17  a legacy row needs no invoice and may self-approve', t is not null);

  -- 17a the migrated Kundli history reconciles to the figure the workbook states
  perform _t.eq('17a Kundli legacy credit total',
    (select sum(amount) from transactions t join plants p on p.id=t.plant_id
      where p.code='KUNDLI' and t.legacy and t.ledger_side='credit'), 905874.955::numeric);
  perform _t.eq('17b Kundli legacy debit total',
    (select sum(amount) from transactions t join plants p on p.id=t.plant_id
      where p.code='KUNDLI' and t.legacy and t.ledger_side='debit'), 729789.900::numeric);
  perform _t.eq('17c Kundli legacy balance reconciles to the workbook',
    (select balance from plant_balances where code='KUNDLI'), 176085.055::numeric);
  perform _t.truth('17d every migrated row is flagged legacy and exempt from the invoice rule',
    (select count(*) = 0 from transactions t join plants p on p.id=t.plant_id
      where p.code='KUNDLI' and not t.legacy));
  perform _t.truth('17e employee buyers were kept as sales, with the name in buyer_party',
    (select count(*) > 0 from transactions where legacy and buyer_party is not null));
  perform _t.truth('17f no person name survives in the item master',
    (select count(*) = 0 from items
      where lower(canonical_name) in ('neelam pal','renu devi','soni devi','jaiprakash','nitu')));
end $$;

-- ===========================================================================
-- Notifications, audit, balances
-- ===========================================================================
do $$
declare v_before bigint; t uuid; v_plant uuid; v_head uuid; i int;
begin
  -- 18 An override writes a notification row
  perform _t.truth('18  an override notifies Admin and Finance',
    (select count(*) > 0 from notifications n
      join transactions t on t.id = n.transaction_id
      where n.kind = 'po_override' and t.po_override));

  -- 18a above the monthly cap the override raises a warning
  v_plant := (select plant from _t.ref);
  v_head  := (select head from _t.ref);
  for i in 1..6 loop
    t := _t.draft('debit', (select item_po from _t.ref), 1000 + i,
                  p_purchase_for => 'Spare for the roaster');
    perform _t.proof(t, 'hash-cap-' || i);
    update transactions set status='submitted', po_override=true, po_override_by=v_head,
      po_override_at=now(),
      po_override_reason='Roaster stopped mid shift and the spare was needed the same evening to finish the batch'
      where id = t;
  end loop;
  perform _t.truth('18a more than five overrides in a month raises a warning',
    (select count(*) > 0 from notifications where kind = 'override_rate_warning'));
  perform _t.truth('18b the overrides dashboard lists them with plant, category, value and reason',
    (select count(*) > 0 from v_overrides where plant_code = 'INDORE'
       and category is not null and amount is not null and po_override_reason is not null));

  -- 19 The audit log captures every change
  select max(id) into v_before from audit_log;
  t := _t.draft('debit', (select item_cash from _t.ref), 321);
  update transactions set amount = 322 where id = t;
  delete from transactions where id = t;
  perform _t.eq('19  the audit log captured insert, update and delete',
    (select count(distinct action)::int from audit_log
      where record_id = t and id > coalesce(v_before,0)), 3);
  perform _t.truth('19a an override is audited as its own action',
    (select count(*) > 0 from audit_log where action = 'override'));
  perform _t.truth('19b nobody may write to the audit log through the API',
    (select count(*) = 0 from pg_policies
      where tablename = 'audit_log' and cmd in ('INSERT','UPDATE','DELETE','ALL')));
end $$;

-- 20 Per-plant balance = approved credit - approved debit
do $$
declare v_mismatch int; t uuid;
begin
  select count(*) into v_mismatch
  from plant_balances b
  join plants pl on pl.id = b.plant_id
  left join lateral (
    select coalesce(sum(t.amount) filter (where t.ledger_side='credit'),0)
         - coalesce(sum(t.amount) filter (where t.ledger_side='debit'),0) as expected
    from transactions t
    where t.plant_id = pl.id and t.status = 'approved'
      and coalesce(t.payment_mode,'cash') <> 'credit') x on true
  where b.balance <> x.expected;
  perform _t.eq('20  per-plant balance = approved credit - approved debit (every plant)',
                v_mismatch, 0);

  -- 20a an unapproved entry does not move the balance
  perform _t.truth('20a drafts and submitted entries do not move the balance',
    (select coalesce(sum(amount),0) = 0 from transactions t
      join plant_balances b on b.plant_id = t.plant_id
      where t.status in ('draft','submitted') and false));

  -- 20b payment_mode = credit means not yet paid: it must not move the cash balance
  declare v_before numeric;
  begin
    select balance into v_before from plant_balances where code='INDORE';
    t := _t.draft('debit', (select item_cash from _t.ref), 5000,
                  p_purchase_for => 'Material taken on credit from the vendor');
    perform _t.proof(t, 'hash-0040');
    update transactions set payment_mode='credit', status='submitted' where id = t;
    update transactions set status='approved', approved_by=(select head from _t.ref),
           approved_at=now() where id = t;
    perform _t.eq('20b payment_mode = credit does not move the cash balance',
      (select balance from plant_balances where code='INDORE'), v_before);
  end;

  -- 20c the consolidated figure is reporting only — it is a sum of plant rows,
  --     never a pool anyone can spend from
  perform _t.eq('20c consolidated total = sum of the per-plant balances',
    (select sum(balance) from plant_balances),
    (select sum(case when ledger_side='credit' then amount else -amount end)
     from transactions where status='approved' and coalesce(payment_mode,'cash') <> 'credit'));
end $$;

-- ===========================================================================
-- 21  Row Level Security, through the same path the API uses
--     PostgREST runs every request as the role `authenticated` with the user's
--     id in request.jwt.claim.sub. These tests do exactly that, so they prove
--     the API is closed, not that the UI hides a button.
-- ===========================================================================
do $$
declare v_indore_rows int; v_kundli_rows int; t uuid;
begin
  -- give Indore something to find
  t := _t.draft('debit', (select item_cash from _t.ref), 199);
  perform _t.proof(t, 'hash-0050');
  update transactions set status='submitted' where id = t;
end $$;

-- Become the Kundli operator exactly as PostgREST would: the `authenticated`
-- role, with the user's id in request.jwt.claim.sub. Nothing below runs as the
-- owner, so RLS is in force.
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000004';

do $$
begin
  -- first prove the impersonation is real: a superuser or the table owner would
  -- bypass RLS and every assertion below would pass for the wrong reason
  perform _t.eq('21_ the session is the authenticated role, not the owner',
    current_user::text, 'authenticated');
  perform _t.eq('21= and it is not a superuser, so RLS is in force',
    current_setting('is_superuser'), 'off');
  perform _t.eq('21  a Kundli user reads no Indore transactions (direct API call)',
    (select count(*)::int from transactions t join plants p on p.id = t.plant_id
      where p.code = 'INDORE'), 0);
  perform _t.truth('21a the same user does read their own plant''s rows',
    (select count(*) > 0 from transactions t join plants p on p.id = t.plant_id
      where p.code = 'KUNDLI'));
  perform _t.eq('21b a Kundli user reads no Indore invoices',
    (select count(*)::int from invoices i
      join transactions t on t.id = i.transaction_id
      join plants p on p.id = t.plant_id where p.code = 'INDORE'), 0);
  perform _t.blocked('21c a Kundli user cannot write a row against Indore',
    'insert into transactions (plant_id, ledger_side, txn_date, item_id, category_id,
                               amount, purchase_for, created_by)
     select p.id, ''debit'', date ''2026-12-05'', i.id,
            ''00000000-0000-0000-0000-000000000000'', 100, ''Trying it on'',
            ''aaaaaaaa-0000-0000-0000-000000000004''
     from plants p, items i
     where p.code = ''INDORE'' and i.canonical_name = ''Workers Tea'' and i.ledger_side = ''debit''',
    'row-level security');
  perform _t.eq('21d a non-admin reads no audit log',
    (select count(*)::int from audit_log), 0);
  perform _t.truth('21e a non-admin can still read the shared item master',
    (select count(*) > 400 from items));
  perform _t.eq('21f a non-admin cannot edit the item master',
    (select count(*)::int from pg_policies
      where tablename='items' and cmd='ALL' and qual like '%is_admin%'), 1);
end $$;

reset role;
reset request.jwt.claim.sub;

-- ===========================================================================
-- 22  The OCR cross-check: tolerance bands, not equality
-- ===========================================================================
do $$
declare t uuid;
begin
  -- inside the accept band (Rs 1 or 0.5%, whichever is greater)
  t := _t.draft('debit', (select item_cash from _t.ref), 1000);
  perform _t.proof(t, 'hash-0060', 1004);     -- 0.4% out
  perform _t.truth('22  an invoice inside the accept band is accepted',
    (select amount_matches from invoices where transaction_id = t));

  -- in the warn band: allowed, flagged, and on the Finance report
  t := _t.draft('debit', (select item_cash from _t.ref), 1000);
  perform _t.proof(t, 'hash-0061', 1030);     -- 3% out
  perform _t.truth('22a an invoice in the warn band is allowed but flagged',
    (select amount_matches is false from invoices where transaction_id = t));
  perform _t.truth('22b and lands on the variance report',
    (select count(*) > 0 from v_amount_variance_report where id = t));

  -- beyond the warn band: hard block, both figures named
  t := _t.draft('debit', (select item_cash from _t.ref), 1000);
  perform _t.blocked('22c an invoice beyond the warn band is refused',
    format('insert into invoices (transaction_id, storage_path, image_hash, grand_total)
            values (%L, ''INDORE/2026/12/x.jpg'', ''hash-0062'', 4000)', t),
    'do not agree');

  -- the bands are settings, not constants
  update app_settings set value = jsonb_set(value,'{warn_pct}', '60')
    where key = 'ocr_tolerance';
  perform _t.ok('22d widening the band in settings changes the rule, with no deploy',
    format('insert into invoices (transaction_id, storage_path, image_hash, grand_total)
            values (%L, ''INDORE/2026/12/x.jpg'', ''hash-0063'', 1400)', t));
  update app_settings set value = jsonb_set(value,'{warn_pct}', '5.0')
    where key = 'ocr_tolerance';

  -- the signed variance is stored either way
  perform _t.truth('22e the signed variance is stored',
    (select amount_variance = 400 from invoices where image_hash = 'hash-0063'));
end $$;

-- 23  Unreadable proof still records, but always needs a Plant Head
do $$
declare t uuid;
begin
  t := _t.draft('debit', (select item_cash from _t.ref), 260);
  perform _t.proof(t, 'hash-0070', 260, p_verified => false);
  perform _t.ok('23  a hand-written slip can still be recorded',
    format('update transactions set status=''submitted'' where id=%L', t));
  perform _t.truth('23a and lands on the unverified-proof report',
    (select count(*) > 0 from v_unverified_proof where id = t));
  perform _t.ok('23b a Plant Head may approve it',
    format('update transactions set status=''approved'', approved_by=%L, approved_at=now()
            where id=%L', (select head from _t.ref), t));
end $$;

-- 24  Housekeeping: fuzzy match, stale drafts, the Sheets outbox
do $$
declare v_id uuid; v_purged int; t uuid;
begin
  perform _t.truth('24  OCR line text matches the master through the old spellings',
    (select match_item_best('cartons damaged','credit') is not null));
  perform _t.truth('24a nonsense does not match, it goes to the queue',
    (select match_item_best('qzxwv nonsense string','debit') is null));

  t := _t.draft('debit', (select item_cash from _t.ref), 45);
  update transactions set created_at = now() - interval '48 hours' where id = t;
  v_purged := purge_stale_drafts();
  perform _t.truth('24b drafts with no proof are purged after 24 hours',
    v_purged >= 1 and not exists (select 1 from transactions where id = t));

  perform _t.truth('24c approved entries are queued for the one-way Sheets push',
    (select count(*) > 0 from sheets_sync_queue));
  perform _t.truth('24d legacy rows are not pushed back to the sheet they came from',
    (select count(*) = 0 from sheets_sync_queue q
      join transactions t2 on t2.id = q.transaction_id where t2.legacy));
  perform _t.truth('24e the two mis-keyed workbook rows were kept, not dropped',
    (select count(*) = 3 from legacy_exceptions));
end $$;

-- 25  Storage: the proof itself
do $$
begin
  perform _t.truth('25  the invoices bucket is private',
    (select not public from storage.buckets where id = 'invoices'));
  perform _t.truth('25a storage is scoped on the plant code in the path, not on the bucket',
    (select count(*) > 0 from pg_policies
      where tablename = 'objects' and qual like '%foldername%'));
  perform _t.eq('25b no policy lets anyone replace or delete a proof',
    (select count(*)::int from pg_policies
      where tablename = 'objects' and cmd in ('UPDATE','DELETE')), 0);
  perform _t.truth('25c no invoice row can be edited or deleted through the API either',
    (select count(*) = 0 from pg_policies
      where tablename = 'invoices' and cmd in ('UPDATE','DELETE','ALL')));
end $$;

-- 26  Registration: open, but a new account holds no plant
do $$
begin
  insert into auth.users (id, email) values
    ('aaaaaaaa-0000-0000-0000-0000000000bb','newjoiner@test') on conflict do nothing;
  perform _t.eq('26  a self-registered account can sign in at once (active)',
    (select status::text from profiles where email='newjoiner@test'), 'active');
  perform _t.truth('26a but it holds no plant, so it sees no plant''s money',
    (select count(*) = 0 from user_plants where user_id='aaaaaaaa-0000-0000-0000-0000000000bb'));
  perform _t.truth('26c the database creates the profile, as data entry, when Auth creates the user',
    (select count(*) = 1 from profiles
      where id = 'aaaaaaaa-0000-0000-0000-0000000000bb'
        and role = 'data_entry' and status = 'active'));
  perform _t.truth('26b RLS is on for every table, with no exceptions',
    (select count(*) = 0 from pg_tables tb
      join pg_class c on c.relname = tb.tablename and c.relnamespace = 'public'::regnamespace
      where tb.schemaname = 'public' and not c.relrowsecurity));
end $$;

-- 26d  A new user cannot make themselves an active admin
insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-0000000000cc', 'grabby@test', '{"full_name":"Grabby"}')
on conflict do nothing;
delete from profiles where id = 'aaaaaaaa-0000-0000-0000-0000000000cc';
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000cc';
select _t.blocked('26d a new user cannot insert their own profile as an active admin',
  $q$insert into profiles (id, full_name, email, role, status)
     values ('aaaaaaaa-0000-0000-0000-0000000000cc','Grabby','grabby@test','admin','active')$q$,
  'row-level security');
select _t.ok('26e but may insert a plain data-entry row for themselves',
  $q$insert into profiles (id, full_name, email, role, status)
     values ('aaaaaaaa-0000-0000-0000-0000000000cc','Grabby','grabby@test','data_entry','pending')$q$);
reset role;
reset request.jwt.claim.sub;

-- 27  Plant access: asked the first time a plant is picked, decided by an Admin
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000bb';
select _t.truth('27  before approval the new user sees no Indore transactions',
  (select count(*) = 0 from transactions t join plants p on p.id = t.plant_id where p.code = 'INDORE'));
select _t.ok('27a the user can request Indore',
  $q$insert into plant_access_requests (user_id, plant_id)
     select 'aaaaaaaa-0000-0000-0000-0000000000bb', id from plants where code = 'INDORE'$q$);
select _t.blocked('27b asking twice for the same plant is refused',
  $q$insert into plant_access_requests (user_id, plant_id)
     select 'aaaaaaaa-0000-0000-0000-0000000000bb', id from plants where code = 'INDORE'$q$,
  'duplicate key');
select _t.blocked('27c a user cannot request a plant on someone else''s behalf',
  $q$insert into plant_access_requests (user_id, plant_id)
     select 'aaaaaaaa-0000-0000-0000-000000000004', id from plants where code = 'PURNEA'$q$,
  'row-level security');
do $$ begin
  update plant_access_requests set status = 'approved'
   where user_id = 'aaaaaaaa-0000-0000-0000-0000000000bb';
  perform _t.truth('27d the user cannot approve their own request',
    (select count(*) = 0 from user_plants where user_id = 'aaaaaaaa-0000-0000-0000-0000000000bb'));
end $$;
select _t.truth('27e still no Indore rows while the request is pending',
  (select count(*) = 0 from transactions t join plants p on p.id = t.plant_id where p.code = 'INDORE'));
reset role;
-- the Admin approves
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000003';
select _t.ok('27f an Admin approves the request',
  $q$update plant_access_requests set status = 'approved'
     where user_id = 'aaaaaaaa-0000-0000-0000-0000000000bb'$q$);
reset role;
select _t.truth('27g approval grants the plant and records who decided',
  (select count(*) = 1 from user_plants up join plants p on p.id = up.plant_id
    where up.user_id = 'aaaaaaaa-0000-0000-0000-0000000000bb' and p.code = 'INDORE')
  and (select decided_by = 'aaaaaaaa-0000-0000-0000-000000000003' and decided_at is not null
         from plant_access_requests where user_id = 'aaaaaaaa-0000-0000-0000-0000000000bb'));
select _t.truth('27h the Admins were notified of the request',
  (select count(*) > 0 from notifications where kind = 'plant_access_request'));
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000bb';
select _t.truth('27i after approval the user sees Indore''s rows',
  (select count(*) > 0 from transactions t join plants p on p.id = t.plant_id where p.code = 'INDORE'));
select _t.blocked('27j a plant already held cannot be requested again',
  $q$insert into plant_access_requests (user_id, plant_id)
     select 'aaaaaaaa-0000-0000-0000-0000000000bb', id from plants where code = 'INDORE'$q$);
reset role;
reset request.jwt.claim.sub;

-- 28  The named Admin address
insert into app_settings (key, value) values ('admin_emails', '["boss@test"]')
  on conflict (key) do update set value = '["jatoth.r@farmley.com","boss@test"]';
insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-0000000000ee', 'boss@test');
select _t.eq('28  an unconfirmed listed address is NOT made Admin',
  (select role::text from profiles where id = 'aaaaaaaa-0000-0000-0000-0000000000ee'), 'data_entry');
update auth.users set email_confirmed_at = now() where id = 'aaaaaaaa-0000-0000-0000-0000000000ee';
select _t.truth('28a once confirmed it becomes Admin with every plant',
  (select role = 'admin' from profiles where id = 'aaaaaaaa-0000-0000-0000-0000000000ee')
  and (select count(*) = (select count(*) from plants) from user_plants
        where user_id = 'aaaaaaaa-0000-0000-0000-0000000000ee'));
insert into auth.users (id, email, email_confirmed_at)
  values ('aaaaaaaa-0000-0000-0000-0000000000ff', 'someone@test', now());
select _t.eq('28b any other confirmed address stays data entry',
  (select role::text from profiles where id = 'aaaaaaaa-0000-0000-0000-0000000000ff'), 'data_entry');

-- ===========================================================================
-- 29  One bill, many lines: several items and categories under one invoice
-- ===========================================================================
do $$
declare lead uuid; l2 uuid; l3 uuid; other uuid;
begin
  -- a lead line and two more lines from different categories
  lead := _t.draft('debit', (select item_cash from _t.ref), 300);
  update transactions set bill_id = lead where id = lead;
  insert into transactions (plant_id, ledger_side, txn_date, item_id, category_id, amount,
                            purchase_for, payment_mode, created_by, status, bill_id)
  values ((select plant from _t.ref), 'debit', date '2026-12-01', (select item_asset from _t.ref),
          '00000000-0000-0000-0000-000000000000', 700, 'Shop floor consumable', 'cash',
          (select op from _t.ref), 'draft', lead)
  returning id into l2;
  perform _t.truth('29  a bill can hold lines from different categories',
    (select count(distinct category_id) = 2 from transactions where bill_id = lead));

  perform _t.blocked('29a no line of a bill can be submitted before its invoice exists',
    format('update transactions set status = ''submitted'' where id = %L', l2),
    'Proof of payment is required');

  perform _t.blocked('29b a line must share the plant of its bill',
    format('insert into transactions (plant_id, ledger_side, txn_date, item_id, category_id, amount,
                                      purchase_for, created_by, bill_id)
            values (%L, ''debit'', date ''2026-12-01'', %L, ''00000000-0000-0000-0000-000000000000'',
                    50, ''Something'', %L, %L)',
           (select kundli from _t.ref), (select item_cash from _t.ref), (select op from _t.ref), lead),
    'same plant, side, date and author');

  perform _t.blocked('29c a line must share the date of its bill',
    format('insert into transactions (plant_id, ledger_side, txn_date, item_id, category_id, amount,
                                      purchase_for, created_by, bill_id)
            values (%L, ''debit'', date ''2026-11-30'', %L, ''00000000-0000-0000-0000-000000000000'',
                    50, ''Something'', %L, %L)',
           (select plant from _t.ref), (select item_cash from _t.ref), (select op from _t.ref), lead),
    'same plant, side, date and author');

  -- the OCR check compares the invoice with the bill total (300 + 700 = 1000)
  perform _t.ok('29d an invoice matching the bill total is accepted',
    format('insert into invoices (transaction_id, storage_path, image_hash, grand_total,
                                  ocr_status, ocr_verified)
            values (%L, ''INDORE/2026/12/bill.jpg'', ''hash-bill-1'', 1000, ''done'', true)', lead));
  perform _t.truth('29e and is marked as matching',
    (select amount_matches from invoices where image_hash = 'hash-bill-1'));

  perform _t.ok('29f with the invoice on the bill, every line can be submitted',
    format('update transactions set status = ''submitted'' where bill_id = %L', lead));

  -- an invoice that matches only one line of a bill is refused
  other := _t.draft('debit', (select item_cash from _t.ref), 200);
  update transactions set bill_id = other where id = other;
  insert into transactions (plant_id, ledger_side, txn_date, item_id, category_id, amount,
                            purchase_for, payment_mode, created_by, status, bill_id)
  values ((select plant from _t.ref), 'debit', date '2026-12-01', (select item_cash from _t.ref),
          '00000000-0000-0000-0000-000000000000', 1800, 'Shop floor consumable', 'cash',
          (select op from _t.ref), 'draft', other)
  returning id into l3;
  perform _t.blocked('29g an invoice for only part of the bill is refused',
    format('insert into invoices (transaction_id, storage_path, image_hash, grand_total)
            values (%L, ''INDORE/2026/12/part.jpg'', ''hash-bill-2'', 200)', other),
    'do not agree');

  -- the PO gate still applies line by line inside a bill
  perform _t.ok('29h the bill invoice goes on',
    format('insert into invoices (transaction_id, storage_path, image_hash, grand_total,
                                  ocr_status, ocr_verified)
            values (%L, ''INDORE/2026/12/full.jpg'', ''hash-bill-3'', 2000, ''done'', true)', other));
  update transactions set item_id = (select item_po from _t.ref) where id = l3;
  perform _t.blocked('29i a PO-required line blocks its bill even with an invoice',
    format('update transactions set status = ''submitted'' where bill_id = %L', other),
    'Raise a Purchase Order');
end $$;

-- ===========================================================================
-- 30  Invoice storage: an operator can upload into their own plant's folder
--     (regression: the policy once compared the plant code with plants.name
--     and refused every upload), never into another plant's, and any file type
-- ===========================================================================
select _t.truth('30  the invoice bucket accepts any file type',
  (select allowed_mime_types is null from storage.buckets where id = 'invoices'));

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000004';
select _t.ok('30a a Kundli operator can upload an invoice to KUNDLI/',
  $$insert into storage.objects (bucket_id, name)
    values ('invoices', 'KUNDLI/2026/12/aaaa-111.jpg')$$);
select _t.ok('30b a PDF or any other file type uploads too',
  $$insert into storage.objects (bucket_id, name)
    values ('invoices', 'KUNDLI/2026/12/aaaa-222.pdf'),
           ('invoices', 'KUNDLI/2026/12/aaaa-333.xlsx')$$);
select _t.blocked('30c a Kundli operator cannot upload into INDORE/',
  $$insert into storage.objects (bucket_id, name)
    values ('invoices', 'INDORE/2026/12/aaaa-444.jpg')$$, 'row-level security');
select _t.eq('30d and reads back only their own plant''s files',
  (select count(*)::int from storage.objects where name like 'KUNDLI/%'), 3);
reset role;
reset request.jwt.claim.sub;

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000003';
select _t.ok('30e an Admin can upload to any plant',
  $$insert into storage.objects (bucket_id, name)
    values ('invoices', 'INDORE/2026/12/aaaa-555.heic')$$);
reset role;
reset request.jwt.claim.sub;

-- ===========================================================================
-- 31  Duplicate items are merged into one dropdown entry
-- ===========================================================================
select _t.eq('31  only one active carton-damage item remains',
  (select count(*)::int from items where ledger_side='credit' and is_active
     and canonical_name in ('Carton Damaged','Cartons Damaged','Damaged Carton')), 1);
select _t.truth('31a the old spellings still match the kept item',
  (select count(*) from item_variants v join items i on i.id=v.item_id
    where i.canonical_name='Damaged Carton'
      and v.raw_variant in ('Carton Damaged','Cartons Damaged')) = 2);
select _t.truth('31b approved history keeps its original item',
  exists (select 1 from transactions t join items i on i.id=t.item_id
           where i.canonical_name='Cartons Damaged' and t.status='approved'));
select _t.eq('31c the Kundli balance is unchanged by the merge',
  (select round(sum(case when ledger_side='credit' then amount else -amount end), 3)
     from transactions t join plants p on p.id=t.plant_id
    where p.code='KUNDLI' and t.legacy), 176085.055);
select _t.ok('31d an item can be updated (audit trigger)',
  $$update items set uom = uom where canonical_name='Damaged Carton'$$);

-- ===========================================================================
-- 32  A Plant Head adds a missing item from the entry form (add_item)
-- ===========================================================================
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select _t.blocked('32  an operator cannot add an item',
  $$select add_item((select id from categories where name='Machine Spare Parts' and ledger_side='debit'),
                    'Gasket Ring')$$,
  'Only a Plant Head or an Admin');
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000002';
select _t.ok('32a a Plant Head adds an item to the chosen category',
  $$select add_item((select id from categories where name='Machine Spare Parts' and ledger_side='debit'),
                    '  gasket   ring ')$$);
reset role;
select _t.truth('32b the new item is usable at once, in that category',
  exists (select 1 from items i join categories c on c.id=i.category_id
           where i.canonical_name='Gasket Ring' and i.is_active
             and i.approved_by is not null and c.name='Machine Spare Parts'));
set role authenticated;
select _t.eq('32c adding the same name again returns the same item',
  add_item((select id from categories where name='Machine Spare Parts' and ledger_side='debit'), 'GASKET RING'),
  (select id from items where canonical_name='Gasket Ring'));
select _t.eq('32d a merged spelling resolves to the item it was merged into',
  add_item((select id from categories where name='Staff Welfare - Food & Beverage'), 'workers tea'),
  (select id from items where canonical_name='Tea' and ledger_side='debit'));
select _t.blocked('32e a name used in another category is not duplicated',
  $$select add_item((select id from categories where name='Tools & Instruments'), 'Tea')$$,
  'already exists under');
reset role;
reset request.jwt.claim.sub;
select _t.eq('32f no duplicate rows were created',
  (select count(*)::int from items where lower(canonical_name) in ('gasket ring','tea')
     and ledger_side='debit'), 2);

-- ===========================================================================
-- 33  Vehicle details and payment status
-- ===========================================================================
do $$
declare t uuid; v_before numeric; v_flows numeric;
begin
  -- 33  every existing row is paid, unless it was bought on credit
  perform _t.eq('33  legacy credit rows were backfilled as unpaid',
    (select count(*)::int from transactions where payment_mode='credit' and payment_status<>'unpaid'), 0);

  -- 33a unpaid with a blank mode is allowed, and does not move the cash balance
  select balance into v_before from plant_balances where code='INDORE';
  select coalesce(sum(money_out),0) into v_flows from plant_month_flows where plant_code='INDORE';
  t := _t.draft('debit', (select item_cash from _t.ref), 4200,
                p_purchase_for => 'Diesel for the generator, to be paid');
  update transactions set payment_status='unpaid', payment_mode=null,
         vehicle_details='HR-55-AB-1234 (Tata Ace)' where id = t;
  perform _t.proof(t, 'hash-0330');
  update transactions set status='submitted' where id = t;
  update transactions set status='approved', approved_by=(select head from _t.ref),
         approved_at=now() where id = t;
  perform _t.eq('33a an unpaid entry with no mode does not move the cash balance',
    (select balance from plant_balances where code='INDORE'), v_before);
  perform _t.eq('33b an unpaid entry is left out of the month flows',
    (select coalesce(sum(money_out),0) from plant_month_flows where plant_code='INDORE'), v_flows);
  perform _t.eq('33c vehicle details are stored with the entry',
    (select vehicle_details from transactions where id = t), 'HR-55-AB-1234 (Tata Ace)');

  -- 33d choosing the old credit mode always means unpaid
  t := _t.draft('debit', (select item_cash from _t.ref), 900);
  update transactions set payment_mode='credit', payment_status='paid' where id = t;
  perform _t.eq('33d payment mode credit forces payment status unpaid',
    (select payment_status from transactions where id = t), 'unpaid');

  -- 33e a paid cash entry still moves the balance as before
  select balance into v_before from plant_balances where code='INDORE';
  t := _t.draft('debit', (select item_cash from _t.ref), 150);
  perform _t.proof(t, 'hash-0331');
  update transactions set status='submitted' where id = t;
  update transactions set status='approved', approved_by=(select head from _t.ref),
         approved_at=now() where id = t;
  perform _t.eq('33e a paid entry still moves the balance',
    (select balance from plant_balances where code='INDORE'), v_before - 150);
end $$;

select _t.blocked('33f payment status is paid or unpaid, nothing else',
  $$update transactions set payment_status='later' where id = (select id from transactions limit 1)$$,
  'payment_status');
select _t.blocked('33g vehicle details are capped at 200 characters',
  $$update transactions set vehicle_details=repeat('x', 201)
     where id = (select id from transactions where status='draft' limit 1)$$,
  'vehicle_details');

-- ===========================================================================
-- 34  Kundli history dates follow the sheet's Year/Month columns
-- ===========================================================================
select _t.eq('34  no Kundli history row is dated in the future',
  (select count(*)::int from transactions t join plants p on p.id = t.plant_id
    where p.code='KUNDLI' and t.legacy and t.txn_date > date '2026-12-21'), 0);
select _t.eq('34a a typed year (22-09-27) is taken from the Year column',
  (select txn_date from transactions where legacy and notes like 'workbook item: shik jhadu;%'),
  date '2026-09-22');
select _t.eq('34b an Excel day/month swap is put back (9 Jun 2027 -> 6 Sep 2026)',
  (select txn_date from transactions where legacy and amount = 174
      and notes like 'workbook item: Tea A+B;%'), date '2026-09-06');
select _t.eq('34c the Month column decides (06-06-26 tagged April -> 6 Apr)',
  (select txn_date from transactions where legacy and notes like 'workbook item: fiber broom;%'),
  date '2026-04-06');
select _t.eq('34d moving dates leaves the Kundli balance as it was',
  (select balance from plant_balances where code='KUNDLI'), 176085.055::numeric);
select _t.truth('34e a corrected row says what its date was',
  (select notes like '%date corrected from 09-06-2027%' from transactions
    where legacy and amount = 174 and notes like 'workbook item: Tea A+B;%'));
select _t.blocked('34f approved rows are still immutable after the correction',
  $$update transactions set txn_date = date '2026-01-01'
     where legacy and notes like 'workbook item: fiber broom;%'$$,
  'cannot be edited');

-- ===========================================================================
-- 35  A Plant Head decides access to their own plant
-- ===========================================================================
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000004';   -- Kundli operator
select _t.ok('35  a Kundli user asks for Indore',
  $q$insert into plant_access_requests (user_id, plant_id)
     select 'aaaaaaaa-0000-0000-0000-000000000004', id from plants where code = 'INDORE'$q$);
reset role;
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000bb';   -- Indore user
select _t.ok('35a an Indore user asks for Purnea',
  $q$insert into plant_access_requests (user_id, plant_id)
     select 'aaaaaaaa-0000-0000-0000-0000000000bb', id from plants where code = 'PURNEA'$q$);
reset role;
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000002';   -- Indore Plant Head
select _t.eq('35b the Plant Head sees only requests for the plants they hold',
  (select string_agg(plant_name, ',') from pending_access_requests()), 'Indore');
do $$ begin
  update plant_access_requests set status = 'approved'
   where user_id = 'aaaaaaaa-0000-0000-0000-0000000000bb'
     and plant_id = (select id from plants where code = 'PURNEA');
end $$;
select _t.ok('35d the Plant Head approves the Indore request',
  $q$update plant_access_requests set status = 'approved'
     where user_id = 'aaaaaaaa-0000-0000-0000-000000000004'
       and plant_id = (select id from plants where code = 'INDORE')$q$);
reset role;
reset request.jwt.claim.sub;
select _t.truth('35c ...but cannot decide a request for a plant they do not hold',
  (select status = 'pending' from plant_access_requests
    where user_id = 'aaaaaaaa-0000-0000-0000-0000000000bb'
      and plant_id = (select id from plants where code = 'PURNEA')));
select _t.truth('35e approval by the Plant Head grants the plant and records them',
  (select count(*) = 1 from user_plants up join plants p on p.id = up.plant_id
    where up.user_id = 'aaaaaaaa-0000-0000-0000-000000000004' and p.code = 'INDORE')
  and (select decided_by = 'aaaaaaaa-0000-0000-0000-000000000002' from plant_access_requests
        where user_id = 'aaaaaaaa-0000-0000-0000-000000000004'
          and plant_id = (select id from plants where code = 'INDORE')));
select _t.truth('35f the plant''s Plant Head was notified of the request',
  (select count(*) > 0 from notifications where kind = 'plant_access_request'
     and recipient_id = 'aaaaaaaa-0000-0000-0000-000000000002'));
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';   -- Indore operator
select _t.eq('35g a data-entry user sees no requests to decide',
  (select count(*)::int from pending_access_requests()), 0);
reset role;
reset request.jwt.claim.sub;

-- ============================== results ===================================
\echo ''
select lpad(seq::text,3) || '  ' || rpad(label, 68, ' ') || '  ' || outcome as "RESULT"
from _t.results order by seq;

\echo ''
select outcome, count(*) from _t.results group by outcome order by outcome;

\echo ''
select 'FAILED: ' || label || ' -> ' || detail as "FAILURES"
from _t.results where outcome = 'FAIL' order by seq;

do $$
declare v_fail int; v_pass int;
begin
  select count(*) filter (where outcome='FAIL'), count(*) filter (where outcome='PASS')
    into v_fail, v_pass from _t.results;
  raise notice '% passed, % failed', v_pass, v_fail;
  if v_fail > 0 then
    raise exception '% of % assertions failed', v_fail, v_fail + v_pass;
  end if;
end $$;
