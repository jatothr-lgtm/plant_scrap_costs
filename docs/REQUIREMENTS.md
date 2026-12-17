# Scrap Sale & Expense Management System — Requirements

**Version:** 1.2  — decisions resolved (§10); schema defects from the v1.1 review fixed (§11)
**Prepared for:** Farmley — multi-plant scrap sale and petty expense tracking
**Source of truth for data model:** `Kundli_Expenses.xlsx` and `Scrap_Item_Categorisation_and_Steps.xlsx`

---

## 1. Purpose & Problem Statement

Each plant sells its waste material and by-product (damaged cartons, used LD/panni, empty buckets and tins, waste wrapper, HDPE bags). That income forms a **cash pool held at the plant**. Petty expenses are then paid out of that same pool.

Today this is tracked in an Excel workbook per plant with two tables side by side in one sheet. The problems:

| Problem | Evidence from the Kundli workbook |
|---|---|
| **No proof of payment** | Not a single invoice image exists anywhere. This is the primary gap. |
| **Free-text item names** | 534 debit entries, 521 unique. `Cartons Damaged` / `carton damaged` / `damged carton` are three spellings of one item. |
| **Person names stored as items** | 17 entries are employee names (`jaiprakash`, `nitu`, `urmila`, `kavita`). |
| **No spend control** | Fixed assets and machine spare parts are being bought from petty cash instead of through a Purchase Order. |
| **Approval not captured** | `Approved By` has 2 blanks and 2 stray numbers across 735 rows. `Purchase For` is filled on roughly 8 rows. |
| **Inconsistent dates** | Three different date formats; several April rows tagged `Month = March`. |
| **Multi-item rows** | `air pipe connector 06, 02 broom, 02 dust pan` is three purchases on one line. |

### Goals

1. Replace the spreadsheet with a web application, one instance serving **six plants**.
2. Make an **invoice/receipt image mandatory on every entry — credit and debit alike**.
3. Run **OCR on the captured image**, pre-fill the form, and **cross-check the OCR total against the typed amount**.
4. Enforce a **controlled item master** with categories, so free-typing stops.
5. **Block cash payment** for Fixed Assets and Spare Parts, directing the user to raise a Purchase Order in ERP instead.
6. Track the **running cash balance** per plant.
7. **Admin-approved registration** — no self-serve access.
8. **Auto-sync to Google Sheets** so existing reporting keeps working.

---

## 2. Scope

### Plants (6)
`Indore` · `Purnea` · `Kundli` · `UD Foods` · `Rebela` · `Gajraula`

Categories and the item master are **shared across all plants**. Transactions, balances and users are **scoped per plant**.

### In scope
Scrap sale (credit) entry · Expense (debit) entry · Invoice capture + OCR · Category and item master · PO gate · Approval workflow · User registration with admin approval · Dashboards and running balance · Google Sheets sync · Historical data migration for Kundli.

### Out of scope (v1)
The `Acounts -`, `Daily Expenses Himanshu`, `License` and `Infra` sheets. Direct ERP write-back (the app only *tells* the user to raise a PO; it does not create one). Full accounting or GST return filing.

---

## 3. Roles & Permissions

| Role | Capabilities |
|---|---|
| **Admin** | Approve/reject new registrations; assign users to plants and roles; manage categories and item master; approve new items from the queue; set value thresholds; view all plants; export anything. |
| **Plant Head** | Approve expenses for their plant; **override the PO gate with a written reason** (never on their own entries); view their plant's data and balance; sign off category changes. |
| **Data Entry / Operator** | Create credit and debit entries for their assigned plant only. Cannot approve, cannot delete, and **cannot override the PO gate** — must escalate to a Plant Head. |
| **Viewer / Finance** | Read-only across assigned plants; full export; no entry. |

### Registration flow (mandatory)
1. User self-registers with name, email, phone, requested plant.
2. Account is created in a **`pending` state and cannot sign in**.
3. Admin sees the request in an **Approvals queue**, assigns role + plant(s), and approves or rejects.
4. Only on approval does the account become active. Rejection sends a notification and retains the record.
5. Admin can suspend or revoke access at any time.

---

## 4. Data Model (Supabase / PostgreSQL)

```sql
-- ============ REFERENCE ============
create table plants (
  id            uuid primary key default gen_random_uuid(),
  code          text unique not null,           -- KUNDLI, INDORE, PURNEA, UDFOODS, REBELA, GAJRAULA
  name          text not null,
  is_active     boolean not null default true,
  created_at    timestamptz not null default now()
);

-- ============ USERS ============
create type user_status as enum ('pending','active','suspended','rejected');
create type user_role   as enum ('admin','plant_head','data_entry','viewer');

create table profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  full_name     text not null,
  email         text not null,
  phone         text,
  role          user_role not null default 'data_entry',
  status        user_status not null default 'pending',
  requested_plant_code text,
  approved_by   uuid references profiles(id),
  approved_at   timestamptz,
  created_at    timestamptz not null default now()
);

create table user_plants (
  user_id   uuid references profiles(id) on delete cascade,
  plant_id  uuid references plants(id)  on delete cascade,
  primary key (user_id, plant_id)
);

create type ledger_side  as enum ('credit','debit');
create type payment_rule as enum ('CASH_ALLOWED','PO_IF_ASSET','PO_REQUIRED','INCOME');

create table categories (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  ledger_side     ledger_side not null,
  payment_rule    payment_rule not null,
  erp_item_group  text,                          -- Fixed Assets | Spare Parts | Consumable | Scrap / By-product
  is_active       boolean not null default true,
  unique (name, ledger_side)
);

create table items (
  id              uuid primary key default gen_random_uuid(),
  category_id     uuid not null references categories(id),
  canonical_name  text not null,
  ledger_side     ledger_side not null,
  uom             text,
  is_active       boolean not null default true,
  approved_by     uuid references profiles(id),  -- null => awaiting categorisation
  created_at      timestamptz not null default now(),
  unique (canonical_name, ledger_side)
);

-- maps every historical spelling to the canonical item, for migration + OCR matching
-- trigram index supports the OCR fuzzy match in FR-4
-- create extension if not exists pg_trgm;
create table item_variants (
  id            uuid primary key default gen_random_uuid(),
  item_id       uuid not null references items(id) on delete cascade,
  raw_variant   text not null,
  unique (raw_variant, item_id)
);
create index on item_variants using gin (raw_variant gin_trgm_ops);
create index on items using gin (canonical_name gin_trgm_ops);

-- ============ TRANSACTIONS ============
create type txn_status   as enum ('draft','submitted','approved','rejected');
create type payment_mode as enum ('cash','upi','card','credit','cheque');

create table transactions (
  id                uuid primary key default gen_random_uuid(),
  plant_id          uuid not null references plants(id),
  ledger_side       ledger_side not null,
  txn_date          date not null,                  -- single real date; month/year derived
  item_id           uuid not null references items(id),
  category_id       uuid not null references categories(id),
  quantity          numeric(12,3),
  rate              numeric(12,2),                  -- credit: rate per kg
  amount            numeric(14,2) not null check (amount > 0),

  -- debit-only
  purchase_for      text,                           -- MANDATORY on debit
  payment_mode      payment_mode,
  vendor_name       text,

  -- credit-only
  buyer_party       text,                           -- where a person's name belonged

  status            txn_status not null default 'draft',
  created_by        uuid not null references profiles(id),
  approved_by       uuid references profiles(id),   -- MANDATORY before 'approved'
  approved_at       timestamptz,
  rejection_reason  text,

  po_override        boolean not null default false,
  po_override_reason text,
  po_override_by     uuid references profiles(id),
  po_override_at     timestamptz,

  legacy            boolean not null default false,   -- migrated history, invoice-exempt
  reverses_txn_id   uuid references transactions(id),  -- correction entries point at the original
  reversed_by_txn_id uuid references transactions(id),

  notes             text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index on transactions (plant_id, txn_date);
create index on transactions (plant_id, ledger_side, status);
create index on transactions (plant_id) where po_override;

-- Decision 5: the approver can never be the creator.
-- Legacy rows are exempt: migrated history has one system user as both creator and approver.
alter table transactions add constraint approver_not_creator
  check (legacy or approved_by is null or approved_by <> created_by);

-- A reversal must point at a real original, and never at itself
alter table transactions add constraint reversal_not_self
  check (reverses_txn_id is null or reverses_txn_id <> id);

-- Decision 2: an override is incomplete without a substantive reason and an owner
alter table transactions add constraint override_needs_reason
  check (
    not po_override
    or (po_override_by is not null
        and po_override_at is not null
        and char_length(trim(po_override_reason)) >= 20)
  );

-- Decision 2: a Plant Head cannot wave through their own entry
alter table transactions add constraint override_not_self
  check (po_override_by is null or po_override_by <> created_by);

-- Decision 6: only migrated legacy rows may exist without an invoice
-- (enforced by trigger, since it spans two tables)
create or replace function enforce_invoice_required() returns trigger as $$
begin
  if new.status in ('submitted','approved') and not new.legacy then
    if not exists (select 1 from invoices i where i.transaction_id = new.id) then
      raise exception 'Proof of payment is required: attach an invoice image before submitting.';
    end if;
  end if;
  return new;
end $$ language plpgsql;

create trigger trg_invoice_required
  before insert or update of status on transactions
  for each row execute function enforce_invoice_required();

-- ============ PROOF OF PAYMENT ============
create table invoices (
  id                  uuid primary key default gen_random_uuid(),
  transaction_id      uuid not null references transactions(id) on delete cascade,
  storage_path        text not null,            -- Supabase Storage object path
  image_hash          text not null,            -- perceptual hash, duplicate detection
  captured_at         timestamptz,
  gps_lat             numeric(9,6),
  gps_lng             numeric(9,6),

  -- OCR output
  ocr_status          text not null default 'pending',  -- pending|done|failed|low_confidence
  ocr_confidence      numeric(5,2),
  ocr_raw_text        text,
  ocr_payload         jsonb,                    -- full structured extraction
  vendor_name         text,
  vendor_gstin        text,
  invoice_number      text,
  invoice_date        date,
  taxable_value       numeric(14,2),
  cgst                numeric(14,2),
  sgst                numeric(14,2),
  igst                numeric(14,2),
  grand_total         numeric(14,2),
  amount_matches      boolean,                  -- |grand_total - transactions.amount| <= tolerance
  amount_variance     numeric(14,2),            -- signed difference, for the mismatch report
  created_at          timestamptz not null default now()
);

create unique index on invoices (image_hash);                        -- same photo cannot be reused
create unique index on invoices (vendor_gstin, invoice_number)
  where vendor_gstin is not null and invoice_number is not null;     -- anti double-payment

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

-- ============ CONFIGURABLE THRESHOLDS (Decision 3) ============
create table category_thresholds (
  category_id   uuid primary key references categories(id) on delete cascade,
  threshold_inr numeric(14,2) not null default 5000,  -- at or above this, PO_IF_ASSET behaves as PO_REQUIRED
  updated_by    uuid references profiles(id),
  updated_at    timestamptz not null default now()
);
-- Admin-editable in the UI. Changing it must never require a deploy.

-- ============ NOTIFICATIONS (Decision 2) ============
create table notifications (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null,              -- po_override | registration_pending | ocr_mismatch
  transaction_id uuid references transactions(id) on delete cascade,
  recipient_id uuid references profiles(id),
  payload      jsonb,
  sent_at      timestamptz,
  created_at   timestamptz not null default now()
);

-- ============ AUDIT ============
create table audit_log (
  id          bigserial primary key,
  table_name  text not null,
  record_id   uuid not null,
  action      text not null,          -- insert|update|delete|approve|reject|override
  actor_id    uuid references profiles(id),
  old_value   jsonb,
  new_value   jsonb,
  created_at  timestamptz not null default now()
);
```

### Row Level Security (mandatory)

```sql
alter table transactions enable row level security;

-- a user sees only the plants they are assigned to; admins see everything
create policy txn_select on transactions for select using (
  exists (select 1 from profiles p where p.id = auth.uid()
          and p.status = 'active'
          and (p.role = 'admin'
               or exists (select 1 from user_plants up
                          where up.user_id = p.id and up.plant_id = transactions.plant_id)))
);

-- only data_entry/plant_head/admin on their own plant may insert
create policy txn_insert on transactions for insert with check (
  exists (select 1 from profiles p
          join user_plants up on up.user_id = p.id
          where p.id = auth.uid() and p.status = 'active'
            and up.plant_id = transactions.plant_id
            and p.role in ('admin','plant_head','data_entry'))
);
```

**Every table needs RLS, not just `transactions`.** A table with RLS left off is readable by any authenticated user through the auto-generated API, whatever the UI shows.

| Table | Policy |
|---|---|
| `transactions` | Plant-scoped, as above |
| `invoices`, `invoice_line_items` | Plant-scoped **via the parent transaction** — join through, do not leave open |
| `profiles` | Readable by self and admins only |
| `user_plants` | Readable by self and admins only |
| `categories`, `items`, `item_variants` | Readable by any active user (shared master); writable by admins only |
| `category_thresholds` | Readable by active users; writable by admins only |
| `notifications` | Readable by the recipient and admins only |
| `audit_log` | **Readable by admins only. No update or delete policy for anyone** — append-only |
| `plants` | Readable by active users; writable by admins only |

```sql
-- invoices must inherit the plant scope of their transaction
create policy inv_select on invoices for select using (
  exists (select 1 from transactions t where t.id = invoices.transaction_id)
);
-- the join above is itself filtered by the transactions policy, so plant isolation carries through
```

> **Verify by API, not by UI.** Sign in as a Kundli user and query every table directly. Anything that returns another plant's rows has a missing or wrong policy.

---

## 5. Functional Requirements

### FR-1 — Scrap Sale (Credit) Entry

**Fields:** Date · Item (dropdown from master, credit side) · Category (auto-filled, read-only) · Quantity · Rate per kg · Amount (auto = qty × rate, editable) · Buyer/Party · Payment mode · Notes · **Invoice image (mandatory)**

- `Items` is a **searchable dropdown only**. Free typing is disabled. A missing item goes through FR-7.
- Where a sale is to an employee, the name goes in **Buyer/Party** — never in the item field.
- Credit increases the plant's cash pool on approval.

### FR-2 — Expense (Debit) Entry

**Fields:** Date · Item (dropdown, debit side) · Category (auto-filled) · Quantity · Amount Paid · **Purchase For (mandatory)** · Vendor · Payment mode · **Approved By (mandatory)** · Notes · **Invoice image (mandatory)**

- `Purchase For` and `Approved By` are **hard-required** — the two fields that are currently near-empty.
- Debit reduces the cash pool on approval.
- `payment_mode = 'credit'` means not yet paid: **do not deduct from the pool**.
- One entry = one item. Multi-item purchases must be entered as separate lines.

### FR-3 — Invoice Capture & Proof of Payment ★ core requirement

**Applies to both credit and debit. No entry submits without it.**

1. **Capture** — camera on mobile (`capture="environment"`), or file upload on desktop. PDF accepted.
2. **Pre-OCR quality gates — reject before upload:**
   - Blur detection (Laplacian variance) → "Image is blurred, please retake."
   - All four document corners detected → "Full invoice not in frame."
   - Minimum resolution.
3. **Duplicate image check** — perceptual hash against `invoices.image_hash`. Reuse of the same photo is **blocked**.
4. **Store** in Supabase Storage at `invoices/{plant_code}/{yyyy}/{mm}/{txn_id}.{ext}`, private bucket, access only by signed URL.
5. Capture timestamp and GPS are recorded. Flag if GPS is far from the plant.
6. Submission is blocked until an invoice exists and OCR has returned.

**Order of operations matters.** `invoices.transaction_id` references the transaction, so the transaction must exist before its invoice can. The sequence is therefore fixed:

1. Create the transaction as `status = 'draft'` — the invoice trigger permits a draft with no invoice.
2. Upload the image and create the `invoices` row.
3. Run OCR; user reviews the pre-filled fields.
4. Only then move the transaction to `submitted`, at which point the trigger enforces that an invoice exists.

A draft older than 24 hours with no invoice attached should be auto-purged, so abandoned drafts do not accumulate.

### FR-4 — OCR Field Extraction ★

On upload, run OCR and extract — full field list in **Sheet 12** of the categorisation workbook:

| Group | Fields |
|---|---|
| Vendor | Vendor name, GSTIN (format-validated), phone |
| Document | Invoice/bill number, invoice date, document type (tax invoice / cash memo / receipt / hand-written slip) |
| Amounts | Taxable value, CGST, SGST, IGST, **grand total**, rounding/discount |
| Line items | Description, quantity, rate, amount (repeating) |
| Payment | Payment mode, PAID stamp or signature present, UPI/cheque reference |
| Quality | OCR confidence, blur, framing, duplicate hash, capture time + GPS |

**Behaviour:**
- OCR **pre-fills the form**; the user reviews and corrects. OCR is never silently trusted.
- **Critical control:** `invoices.grand_total` must agree with `transactions.amount`. On disagreement, **block submission** and show both figures side by side with the variance. This is what makes the photo genuine proof rather than a filed attachment.
- **Tolerance, not exact equality.** Real invoices carry round-off lines, and OCR misreads a digit occasionally. Exact equality would false-block constantly. Apply:
  - Difference **≤ ₹1 or ≤ 0.5% of the total, whichever is greater** → accept silently.
  - Difference **above that but ≤ 5%** → warn, allow submission, and record it on the OCR-mismatch report for Finance.
  - Difference **above 5%** → hard block. Either the wrong invoice is attached or the amount is wrong.
  - Store the signed difference in `amount_variance` regardless, so the report is possible.
- The tolerance band must be **admin-configurable**, in the same place as the PO thresholds.
- **Invoice number must be unique per vendor** — the anti-double-payment check.
- OCR confidence below 60% → reject the image and ask for a retake.
- Line-item descriptions are **fuzzy-matched to the canonical item master**; a match below 80% goes to the FR-7 queue.
- Suggested category is derived from the matched item and **drives the PO gate (FR-5)**.
- Store the full structured output in `ocr_payload` for audit even after user correction.

#### FR-4.1 When OCR cannot read the document

Many plant receipts are hand-written slips with no GSTIN and no printed total. OCR will fail on these, and the app must not become unusable because of it. **Failure to read must never mean failure to record.**

- `ocr_status = 'failed'` or `'low_confidence'` puts the entry on a **manual-entry path**, not a dead end.
- The user types the fields by hand. The image is still mandatory and still stored.
- A manual-path entry is **flagged** `ocr_verified = false` and always requires Plant Head approval, regardless of value.
- The amount cross-check cannot run, so these entries appear on a separate **"Unverified proof"** report for Finance.
- If the proportion of manual-path entries at a plant exceeds ~20%, that is a signal to improve capture (better lighting, a phone stand) rather than to loosen the rule.

Add to `invoices`: `ocr_verified boolean not null default false`.

**Implementation:** Supabase Edge Function triggered on storage upload, calling a vision model or OCR service. Must be asynchronous with a visible processing state, and must degrade to the manual path on timeout rather than blocking the user.

### FR-5 — The Purchase Order Gate ★

On selecting an item for a **debit** entry, look up its category's `payment_rule`:

| Rule | Behaviour |
|---|---|
| `CASH_ALLOWED` | Proceed normally. |
| `PO_IF_ASSET` | Allowed **below** the configured value threshold. At or above it, behave as `PO_REQUIRED`. |
| `PO_REQUIRED` | **Blocked by default.** Show: *"This item falls under {category} ({erp_item_group}). Raise a Purchase Order in ERP instead of paying from scrap cash."* |

- **159 items** currently carry a PO rule — see Sheet 7 of the categorisation workbook.
- `PO_REQUIRED` categories: Machine Spare Parts, Furniture/Fixtures & Equipment, Fans & Cooling/HVAC, IT & Electronics.
- `PO_IF_ASSET`: Tools & Instruments.

#### FR-5.1 Plant Head override — **DECIDED: override permitted**

A blocked entry may be forced through, but only under these controls:

1. **Role-gated.** Only `plant_head` and `admin` see the override option. A `data_entry` user sees the block with no way past it — they must escalate.
2. **Reason is mandatory.** Free text, minimum 20 characters, stored in `po_override_reason`. A blank or token reason ("ok", "urgent") must be rejected by validation.
3. **Self-approval is forbidden.** The overriding Plant Head cannot also be the entry's creator. If the Plant Head is entering it themselves, an Admin must approve.
4. **Logged as its own audit action.** Write `action = 'override'` to `audit_log` with the item, category, amount and reason — separately from the normal approve action.
5. **Notified.** On override, notify Admin and Finance by email the same day. An override must never be silent.
6. **Reported.** A dedicated "PO Overrides" dashboard lists every override by plant, category, value and reason, for the month. This is the report Finance uses to decide whether a category rule is wrong or a plant is abusing the escape hatch.
7. **Rate-limited and reviewed.** If one plant records more than 5 overrides in a calendar month, raise a warning to Admin — repeated overrides in a category mean the categorisation needs fixing, not that the control should be relaxed.

> **Design intent:** the override exists for a genuine line-down emergency at 2am, not as the normal path. Every control above is there to keep it exceptional and visible. If the override rate climbs, the correct response is to re-examine the category rule, not to widen the exception.

### FR-6 — Approval Workflow

**DECIDED: a real two-step approval, not just a recorded name.**

- Entry is created as `draft` → `submitted`. It is **not** a cash movement yet.
- A Plant Head reviews and sets `approved` or `rejected`. Rejection requires a reason.
- **Only `approved` transactions affect the cash balance.** A submitted entry shows in a "pending approval" figure, never in the balance.
- **The approver cannot be the creator.** Enforce in the database, not only the UI:
  ```sql
  alter table transactions add constraint approver_not_creator
    check (approved_by is null or approved_by <> created_by);
  ```
- `approved_by` and `approved_at` are mandatory before `status = 'approved'`.
- Approved transactions are **immutable**. A correction is a reversal entry referencing the original, never an edit.
- Where the Plant Head is the creator, approval escalates to Admin.
- All state changes land in `audit_log`.

### FR-7 — Item Master & "Awaiting Categorisation" Queue

- Seeded from `seed/items.csv` — **469 debit items in 21 categories, 21 credit items in 5 categories**.
- Users **cannot create items**. Requesting a new item creates an entry with `approved_by = null`, visible in the admin queue.
- Admin assigns a category, which sets the payment rule; only then is the item usable.
- Admin UI must support merging a duplicate item into an existing one, writing the old name into `item_variants`.
- **No transaction may reference an unapproved item.**

### FR-8 — Dashboards & Reporting

Per plant and consolidated:
- **DECIDED: the cash pool is per plant.** Running balance = Σ approved credit − Σ approved debit, **scoped to one plant**. Kundli's scrap income can only fund Kundli's expenses; there is no cross-plant transfer in v1. *(Kundli baseline: 905,874.955 − 729,789.900 = 176,085.055.)*
- A consolidated view sums the six plant balances for reporting, but it is **not** a spendable pool.
- Month-wise incoming vs outgoing (replaces the manual pivots in the sheet).
- Spend by category, with PO-rule breakdown.
- Entries missing an invoice (should always be zero), OCR mismatches, PO overrides used.
- Export to Excel/CSV.

### FR-9 — Google Sheets Sync

- **One-way push, app → Sheets.** The app is the system of record; Sheets is reporting only.
- One spreadsheet, one tab per plant, plus a consolidated tab — mirroring the existing layout so current reports keep working.
- Trigger: on approval, plus a scheduled full reconcile (hourly or nightly).
- Implemented as a Supabase Edge Function using a Google **service account** with the target sheet shared to it.
- Include a link to the invoice image (signed URL) in each row.
- **Confirm:** does anyone still need to *edit* in Sheets? If yes this becomes bidirectional and much harder — strongly recommend keeping it one-way.

### FR-9.1 — Opening Balances for the Other Five Plants

Kundli's balance comes from its migrated history. The other five plants have no history in this workbook, so each needs a **one-time opening balance entry** at go-live:

- Entered by Admin as a `credit` transaction against a reserved item `Opening Balance`, `legacy = true`, invoice-exempt.
- Requires the physical cash on hand at that plant to be **counted and signed off** by the Plant Head on the day of go-live.
- If a plant's figure is unknown, start it at zero and record that the opening position was not established — do not guess a number.

### FR-10 — Historical Migration (Kundli)

- 73 credit and 735 debit rows.
- Re-point item names via `seed/variant_map.csv` (538 mappings).
- Normalise the three date formats into one real date; correct rows where `Month` disagrees with the date.
- The 17 person-name entries go to an **exception list for manual re-booking** with the name moved to `buyer_party` — they are not discarded; the money is real.
- **DECIDED: migrate all 808 rows, flagged as legacy.** Import as `status='approved'`, `legacy=true`, **exempt from the invoice requirement**, and visibly marked in every list and export. All *new* entries are subject to the invoice rule with no exception.
- Add `legacy boolean not null default false` to `transactions`. The invoice-required constraint is conditional on `legacy = false`.
- After migration the Kundli balance must reconcile to **176,085.055**. Treat any variance as a migration defect, not a rounding artefact.

---

## 6. Non-Functional Requirements

| Area | Requirement |
|---|---|
| **Mobile-first** | Entry happens on the shop floor on a phone. Camera capture must be one tap. |
| **Offline tolerance** | Queue an entry with its image locally and sync when connectivity returns. The duplicate-image hash check runs **server-side on sync**, not on the device — a queued entry that turns out to duplicate another must surface as a sync conflict for the user to resolve, never be silently dropped. Give each queued entry a client-generated UUID so a retried sync is idempotent. |
| **Performance** | Item dropdown over ~500 items must filter instantly. |
| **Security** | RLS on every table. Private storage bucket, signed URLs only. No service-role key in the client. |
| **Audit** | Append-only `audit_log`. Approved transactions are immutable — correct by reversal, never edit. |
| **Localisation** | ₹ INR, Indian number format (1,76,085.06), DD-MM-YYYY. |
| **Retention** | Invoice images retained 8 years (statutory). |

---

## 7. Recommended Stack

| Layer | Choice |
|---|---|
| Frontend | Next.js 15 (App Router) + TypeScript + Tailwind + shadcn/ui |
| Backend | Supabase — Postgres, Auth, Storage, Edge Functions |
| OCR | Edge Function → vision model / OCR service |
| Hosting | Vercel |
| Sheets sync | Edge Function + Google Sheets API v4 (service account) |

---

## 8. Build Order

1. Supabase project, schema, RLS, seed the category and item master.
2. Auth + admin approval of registrations.
3. Credit entry with mandatory invoice capture.
4. Debit entry with mandatory invoice + `Purchase For` + `Approved By`.
5. OCR pipeline and the amount cross-check.
6. PO gate, including the override path, notifications and the overrides dashboard.
7. Approval workflow with the approver ≠ creator constraint.
8. Dashboards and running balance.
9. Google Sheets sync.
10. Kundli historical migration.
11. Roll out to the remaining five plants.

---

## 9. Acceptance Criteria

- [ ] A credit or debit entry **cannot** be submitted without an invoice image.
- [ ] Submission is blocked when the OCR grand total differs from the typed amount.
- [ ] The same invoice image cannot be attached to two transactions.
- [ ] The same invoice number from the same vendor cannot be entered twice.
- [ ] Selecting a Machine Spare Part or Fixed Asset on a debit entry blocks submission and shows the PO message.
- [ ] A `data_entry` user sees **no** override option on a blocked entry.
- [ ] A Plant Head can override, but only with a reason of 20+ characters.
- [ ] A Plant Head cannot override an entry they created themselves.
- [ ] Every override writes `action='override'` to `audit_log` and triggers a notification.
- [ ] The overrides dashboard lists each override with plant, category, value and reason.
- [ ] A debit entry cannot be submitted without `Purchase For`.
- [ ] A submitted-but-unapproved entry does **not** move the cash balance.
- [ ] The database rejects an approval where `approved_by = created_by`.
- [ ] An approved transaction cannot be edited; correction is by reversal only.
- [ ] Items can only be chosen from the master; free typing is impossible.
- [ ] No person's name can be stored as an item name.
- [ ] A new registration cannot sign in until an admin approves it.
- [ ] A user assigned to Kundli cannot see Indore's transactions (verified against RLS, not just the UI).
- [ ] The running balance equals Σ approved credit − Σ approved debit, **per plant**.
- [ ] Legacy rows are exempt from the invoice rule; non-legacy rows are not.
- [ ] After migration the Kundli balance reconciles to exactly 176,085.055.
- [ ] An approved transaction appears in Google Sheets within the agreed window.
- [ ] Every create, update, approve, reject and override is recorded in `audit_log`.

---

## 10. Decisions — Resolved

| # | Question | Decision | Consequence for the build |
|---|---|---|---|
| 1 | Cash pool scope | **Separate per plant** | Balance is always filtered by `plant_id`. No cross-plant funding in v1. A consolidated view is reporting only, not a spendable pool. |
| 2 | PO gate strictness | **Blocked, but a Plant Head may override with a written reason** | See FR-5.1. Needs the override UI, mandatory 20-char reason, same-day notification to Admin + Finance, an overrides dashboard, and a 5-per-month warning threshold. |
| 3 | `PO_IF_ASSET` value threshold | **₹5,000 to start, admin-configurable per category** | Stored in a `category_thresholds` table, never hard-coded. Finance confirms the final figure before go-live; changing it must not need a deploy. |
| 4 | Google Sheets direction | **One-way push, app → Sheets** | Sheets is reporting only. Never read back. Removes all conflict-resolution complexity. |
| 5 | `Approved By` | **A real two-step approval** | See FR-6. Database-level constraint that approver ≠ creator. Submitted entries do not touch the balance. |
| 6 | Historical data | **Migrate all 808 Kundli rows, flagged legacy** | Needs a `legacy` column and an invoice constraint conditional on it. Must reconcile to 176,085.055. |
| 7 | Employee scrap sales | **Keep the sale, move the name to `buyer_party`** | The 17 person-name rows are re-booked against the real scrap item with the employee recorded as the buyer. The money is real and stays in the ledger; only the item name changes. |

### Decision 2 — note on the override

The override was chosen over a hard block. That is a reasonable operational call — a line-down breakdown at 2am cannot wait for a PO — but it is the one decision that can quietly undo the control it sits inside. The seven safeguards in FR-5.1 exist for that reason, and two of them matter most:

- **Every override is notified and reported.** An override that nobody sees is the same as no control at all.
- **A rising override rate is a signal to fix the categorisation, not to widen the exception.** If `Machine Spare Parts` is overridden every week, the category or the threshold is wrong — that is the thing to change, not the gate.

Recommend Finance reviews the overrides dashboard monthly for the first quarter, then quarterly.

### Still to confirm with Finance before go-live

- The final ₹ threshold for `PO_IF_ASSET` (₹5,000 is a working placeholder).
- Whether `Tools & Instruments` (33 items) should be `PO_REQUIRED` outright rather than threshold-based.
- Who receives the override notifications — named Admin and Finance recipients.


---

## 11. v1.1 Review — Defects Found and Fixed

A review of v1.1 before building found eleven defects. All are fixed in v1.2. Two would have failed on the very first migration.

| # | Severity | Defect | Fix |
|---|---|---|---|
| 1 | **Blocker** | `items.approved_by` referenced `profiles(id)` seventeen lines before `profiles` was created. `supabase db push` fails immediately. | The users block now precedes the item master in §4. |
| 2 | **Security** | The storage policy was `with check (bucket_id = 'invoices')` — any authenticated user could read every invoice from all six plants, defeating plant isolation. | Policies now scope on the plant code in the object path. No update or delete policy at all. |
| 3 | **Blocker** | `approver_not_creator` would reject the legacy migration, where one system user is both creator and approver on all 808 rows. | Constraint now exempts `legacy` rows. |
| 4 | **High** | The amount cross-check demanded exact equality. Real invoices carry round-off and OCR misreads digits, so this would false-block constantly and users would route around it. | Three-band tolerance: ≤₹1 or 0.5% accept, ≤5% warn and report, >5% block. Admin-configurable. |
| 5 | **High** | No path when OCR cannot read a hand-written slip — a large share of plant receipts. The rule would have blocked legitimate expenses. | FR-4.1 adds a manual-entry path: image still mandatory, entry flagged `ocr_verified = false`, always needs approval, lands on an "Unverified proof" report. |
| 6 | **High** | RLS was specified only for `transactions`. Every other table was left readable through the auto-generated API. | §4 now carries a per-table policy matrix, including append-only `audit_log`. |
| 7 | Medium | FR-6 said "correct by reversal", but no schema supported it. | Added `reverses_txn_id` / `reversed_by_txn_id` with a self-reference check. |
| 8 | Medium | Invoice and transaction reference each other, so the creation order was ambiguous and the trigger could deadlock the flow. | FR-3 now fixes the sequence: draft → attach image → OCR → submit. Stale drafts auto-purge after 24h. |
| 9 | Medium | Only Kundli had an opening balance. The other five plants would have started at an implied zero with no sign-off. | FR-9.1 adds a counted, Plant-Head-signed opening balance per plant, or an explicit zero. |
| 10 | Medium | Offline queueing plus a unique image hash could silently drop a queued entry on sync. | Hash check runs server-side and surfaces as a resolvable sync conflict; client-generated UUIDs make retries idempotent. |
| 11 | Low | No index supporting the OCR fuzzy match against ~490 items and 539 variants. | Added `pg_trgm` GIN indexes on `items.canonical_name` and `item_variants.raw_variant`. |

### What I would still watch during the build

- **The tolerance band is the soft spot in the whole design.** Set it too tight and users learn to type whatever the OCR said, which inverts the control. Set it too loose and the cross-check stops meaning anything. Start at the figures above and tune from the real mismatch report, not from guesswork.
- **The manual-entry path is the second soft spot.** It exists because hand-written slips are real, but it is also the obvious way to bypass OCR entirely. Watch its share per plant; above roughly 20% the problem is capture quality, not the rule.
- **RLS must be tested by API.** Almost every data-leak in an app of this shape comes from a table where RLS was never switched on, because the UI looked correct throughout.
