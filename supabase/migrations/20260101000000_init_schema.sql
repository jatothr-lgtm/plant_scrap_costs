-- Scrap Sale & Expense Management — initial schema
-- Order matters: profiles must exist before any table referencing it (v1.1 review, defect 1).

create extension if not exists pg_trgm;
create extension if not exists pgcrypto;

-- ============ REFERENCE ============
create table plants (
  id         uuid primary key default gen_random_uuid(),
  code       text unique not null,
  name       text not null,
  is_active  boolean not null default true,
  created_at timestamptz not null default now()
);

-- ============ USERS ============
create type user_status as enum ('pending','active','suspended','rejected');
create type user_role   as enum ('admin','plant_head','data_entry','viewer');

create table profiles (
  id                   uuid primary key references auth.users(id) on delete cascade,
  full_name            text not null,
  email                text not null,
  phone                text,
  role                 user_role   not null default 'data_entry',
  status               user_status not null default 'pending',
  requested_plant_code text,
  approved_by          uuid references profiles(id),
  approved_at          timestamptz,
  created_at           timestamptz not null default now()
);

create table user_plants (
  user_id  uuid references profiles(id) on delete cascade,
  plant_id uuid references plants(id)   on delete cascade,
  primary key (user_id, plant_id)
);

-- ============ ITEM MASTER ============
create type ledger_side  as enum ('credit','debit');
create type payment_rule as enum ('CASH_ALLOWED','PO_IF_ASSET','PO_REQUIRED','INCOME');

create table categories (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  ledger_side    ledger_side  not null,
  payment_rule   payment_rule not null,
  erp_item_group text,
  is_active      boolean not null default true,
  unique (name, ledger_side)
);

create table items (
  id             uuid primary key default gen_random_uuid(),
  category_id    uuid not null references categories(id),
  canonical_name text not null,
  ledger_side    ledger_side not null,
  uom            text,
  is_active      boolean not null default true,
  approved_by    uuid references profiles(id),   -- null => awaiting categorisation
  created_at     timestamptz not null default now(),
  unique (canonical_name, ledger_side)
);

create table item_variants (
  id          uuid primary key default gen_random_uuid(),
  item_id     uuid not null references items(id) on delete cascade,
  raw_variant text not null,
  unique (raw_variant, item_id)
);

-- trigram indexes support the OCR fuzzy match (defect 11)
create index on item_variants using gin (raw_variant gin_trgm_ops);
create index on items using gin (canonical_name gin_trgm_ops);

-- ============ THRESHOLDS ============
create table category_thresholds (
  category_id     uuid primary key references categories(id) on delete cascade,
  threshold_inr   numeric(14,2) not null default 5000,
  tolerance_abs   numeric(14,2) not null default 1,      -- OCR amount tolerance, rupees
  tolerance_pct   numeric(5,2)  not null default 0.5,    -- OCR amount tolerance, percent
  updated_by      uuid references profiles(id),
  updated_at      timestamptz not null default now()
);

-- ============ TRANSACTIONS ============
create type txn_status   as enum ('draft','submitted','approved','rejected');
create type payment_mode as enum ('cash','upi','card','credit','cheque');

create table transactions (
  id                 uuid primary key default gen_random_uuid(),
  plant_id           uuid not null references plants(id),
  ledger_side        ledger_side not null,
  txn_date           date not null,
  item_id            uuid not null references items(id),
  category_id        uuid not null references categories(id),
  quantity           numeric(12,3),
  rate               numeric(12,2),
  -- three decimals: the workbook's qty x rate produces fractions of a rupee
  -- (1937.125 for used LD/panni), and the migrated balance must reconcile exactly.
  amount             numeric(14,3) not null check (amount > 0),

  purchase_for       text,
  payment_mode       payment_mode,
  vendor_name        text,
  buyer_party        text,

  status             txn_status not null default 'draft',
  created_by         uuid not null references profiles(id),
  approved_by        uuid references profiles(id),
  approved_at        timestamptz,
  rejection_reason   text,

  po_override        boolean not null default false,
  po_override_reason text,
  po_override_by     uuid references profiles(id),
  po_override_at     timestamptz,

  legacy             boolean not null default false,
  reverses_txn_id    uuid references transactions(id),
  reversed_by_txn_id uuid references transactions(id),

  notes              text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create index on transactions (plant_id, txn_date);
create index on transactions (plant_id, ledger_side, status);
create index on transactions (plant_id) where po_override;
create index on transactions (status) where status = 'submitted';

-- Decision 5: approver is never the creator. Legacy rows exempt (defect 3).
alter table transactions add constraint approver_not_creator
  check (legacy or approved_by is null or approved_by <> created_by);

-- Decision 2: an override needs an owner and a substantive reason
alter table transactions add constraint override_needs_reason
  check (
    not po_override
    or (po_override_by is not null
        and po_override_at is not null
        and char_length(trim(po_override_reason)) >= 20)
  );

alter table transactions add constraint override_not_self
  check (po_override_by is null or po_override_by <> created_by);

alter table transactions add constraint reversal_not_self
  check (reverses_txn_id is null or reverses_txn_id <> id);

-- A debit entry must say what it was for
alter table transactions add constraint debit_needs_purchase_for
  check (legacy or ledger_side <> 'debit' or char_length(trim(coalesce(purchase_for,''))) > 0);

-- ============ PROOF OF PAYMENT ============
create table invoices (
  id             uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references transactions(id) on delete cascade,
  storage_path   text not null,
  image_hash     text not null,
  captured_at    timestamptz,
  gps_lat        numeric(9,6),
  gps_lng        numeric(9,6),

  ocr_status     text not null default 'pending',
  ocr_verified   boolean not null default false,
  ocr_confidence numeric(5,2),
  ocr_raw_text   text,
  ocr_payload    jsonb,

  vendor_name     text,
  vendor_gstin    text,
  invoice_number  text,
  invoice_date    date,
  taxable_value   numeric(14,2),
  cgst            numeric(14,2),
  sgst            numeric(14,2),
  igst            numeric(14,2),
  grand_total     numeric(14,2),
  amount_matches  boolean,
  amount_variance numeric(14,2),
  created_at      timestamptz not null default now()
);

create unique index on invoices (image_hash);
create unique index on invoices (vendor_gstin, invoice_number)
  where vendor_gstin is not null and invoice_number is not null;
create index on invoices (transaction_id);

create table invoice_line_items (
  id              uuid primary key default gen_random_uuid(),
  invoice_id      uuid not null references invoices(id) on delete cascade,
  description     text,
  matched_item_id uuid references items(id),
  match_score     numeric(5,2),
  quantity        numeric(12,3),
  rate            numeric(12,2),
  amount          numeric(14,2)
);

-- ============ NOTIFICATIONS ============
create table notifications (
  id             uuid primary key default gen_random_uuid(),
  kind           text not null,
  transaction_id uuid references transactions(id) on delete cascade,
  recipient_id   uuid references profiles(id),
  payload        jsonb,
  sent_at        timestamptz,
  created_at     timestamptz not null default now()
);

-- ============ AUDIT ============
create table audit_log (
  id         bigserial primary key,
  table_name text not null,
  record_id  uuid not null,
  action     text not null,
  actor_id   uuid references profiles(id),
  old_value  jsonb,
  new_value  jsonb,
  created_at timestamptz not null default now()
);
