# Scrap Ledger

Multi-plant scrap sale and petty expense tracking for Farmley, replacing the per-plant Excel workbook.

**Plants:** Kundli · Indore · Purnea · UD Foods · Rebela · Gajraula

Built to `docs/REQUIREMENTS.md` v1.2. Setup steps in `docs/SETUP.md`.

## What it enforces

Every one of these is a **database constraint or trigger**, not just a UI check — a bug in the
frontend cannot bypass them.

| Control | Where |
|---|---|
| No entry submits without an invoice image — credit *and* debit | `trg_invoice_required` |
| Assets and spare parts cannot be paid from scrap cash | `trg_po_gate` |
| An override needs a Plant Head, a timestamp and a 20-character reason | `override_needs_reason` |
| Nobody overrides their own entry | `override_not_self` |
| Nobody approves their own entry | `approver_not_creator` |
| An approved transaction cannot be edited | `trg_immutable_approved` |
| A debit must say what it was purchased for | `debit_needs_purchase_for` |
| An item awaiting categorisation cannot be used | `trg_sync_category` |
| The same invoice image cannot be reused | `unique (image_hash)` |
| The same invoice number from one vendor cannot be paid twice | `unique (vendor_gstin, invoice_number)` |
| Each plant sees only its own data | RLS on every table |

## Verifying the rules

```bash
psql -f supabase/test/00_shim.sql -f supabase/migrations/*.sql -f supabase/test/01_rules_test.sql
```

`supabase/test/01_rules_test.sql` asserts all 20 behaviours above — each expected block and each
permitted path. Run it against a scratch database after any schema change.

## Seeded master data

From the Kundli workbook categorisation: **27 categories, 490 canonical items, 539 spelling
variants**. Person names were removed; near-identical spellings collapsed. Loaded by
`supabase/migrations/20260101000400_seed_master.sql`.

## Layout

```
src/
  app/(auth)/        login · register · pending-approval
  app/(app)/         dashboard · credit · debit · approvals · admin
  app/api/ocr/       invoice field extraction (server-side, key never in the browser)
  components/        invoice-capture · entry-form · approval-list · admin-users · ui
  lib/               actions (server) · queries · types · validation · supabase clients
supabase/
  migrations/        schema · triggers · RLS · storage · seed
  test/              shim + the 20-assertion rule suite
```

## Running locally

```bash
cp .env.example .env.local
```

Fill in the Supabase values, then:

```bash
npm install && npm run dev
```

## Still to build

- Google Sheets one-way sync (`supabase/functions/sync-gsheet`) — spec in SETUP.md Part 4
- Kundli historical migration of the 808 legacy rows
- Override notification delivery (rows are written to `notifications`; nothing sends them yet)
- Offline queueing
