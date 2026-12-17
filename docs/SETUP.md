# Setup Guide — GitHub, Supabase, Vercel, Google Sheets

Follow in order. Every command is copy-paste ready. Replace `<...>` placeholders.

---

## Part 1 — GitHub Repository

### 1.1 Create the repo

On github.com → **New repository**:
- Name: `scrap-expense-tracker`
- Visibility: **Private** (it will hold plant financial data)
- Do **not** initialise with a README — the scaffold provides one.

### 1.2 Scaffold locally

```bash
npx create-next-app@latest scrap-expense-tracker --typescript --tailwind --app --src-dir --use-npm
```

```bash
cd scrap-expense-tracker
```

```bash
npm install @supabase/supabase-js @supabase/ssr zod react-hook-form @hookform/resolvers date-fns
```

```bash
npx shadcn@latest init
```

```bash
npx shadcn@latest add button input select table dialog form card badge toast tabs calendar popover
```

### 1.3 Project structure

```
src/
  app/
    (auth)/login, (auth)/register
    (app)/dashboard
    (app)/credit          # scrap sale entry + list
    (app)/debit           # expense entry + list
    (app)/approvals
    (app)/admin/users     # registration approval queue
    (app)/admin/items     # item master + awaiting-categorisation queue
    api/
  components/
  lib/supabase/{client,server,middleware}.ts
  lib/validation/
supabase/
  migrations/
  functions/ocr-invoice/
  functions/sync-gsheet/
  seed/{categories,items,variant_map}.csv
docs/
  REQUIREMENTS.md
```

### 1.4 Protect secrets before the first commit

```bash
printf '\n.env\n.env.local\n*.key\nservice-account*.json\n' >> .gitignore
```

### 1.5 First commit and push

```bash
git add . && git commit -m "chore: scaffold scrap expense tracker"
```

```bash
git branch -M main && git remote add origin https://github.com/<org>/scrap-expense-tracker.git && git push -u origin main
```

### 1.6 Branch protection

Settings → Branches → add a rule for `main`: require a pull request, require status checks. Work on `feat/<name>` branches.

---

## Part 2 — Supabase

### 2.1 Create the project

1. supabase.com → **New project**.
2. Name `scrap-expense-tracker`, region **Mumbai (ap-south-1)** — closest to the plants.
3. Save the generated database password in a password manager.
4. From **Project Settings → API**, copy:
   - Project URL
   - `anon` public key
   - `service_role` key — **server-side only, never in the browser**

### 2.2 Local CLI

```bash
npm install -g supabase
```

```bash
supabase login
```

```bash
supabase init
```

```bash
supabase link --project-ref <project-ref>
```

### 2.3 Environment variables

Create `.env.local` (already git-ignored):

```bash
NEXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon-key>
SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
GOOGLE_SHEET_ID=<sheet-id>
GOOGLE_SERVICE_ACCOUNT_EMAIL=<svc>@<project>.iam.gserviceaccount.com
GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
OCR_API_KEY=<key>
```

### 2.4 Schema migration

```bash
supabase migration new init_schema
```

Paste the full DDL from `REQUIREMENTS.md` §4 into the generated file in `supabase/migrations/`, then:

```bash
supabase db push
```

### 2.5 Enable RLS — do this before any data goes in

```bash
supabase migration new enable_rls
```

Add the policies from `REQUIREMENTS.md` §4 for `transactions`, `invoices`, `invoice_line_items`, `profiles`, `user_plants`, then `supabase db push` again.

> **Verify RLS actually works.** Sign in as a Kundli user and query Indore rows directly through the API — not just the UI. If rows come back, the policy is wrong.

### 2.6 Storage bucket

SQL editor:

```sql
insert into storage.buckets (id, name, public)
values ('invoices', 'invoices', false);
```

> **The naive policy is wrong.** `with check (bucket_id = 'invoices')` lets **any authenticated user read every invoice across all six plants**, which defeats the plant isolation you just built into the tables. The object path starts with the plant code, so scope on it:

```sql
-- path layout: invoices/{PLANT_CODE}/{yyyy}/{mm}/{txn_id}.{ext}
-- (storage.foldername(name))[1] is the plant code

create policy "read invoices of my plants"
on storage.objects for select to authenticated
using (
  bucket_id = 'invoices'
  and (
    exists (select 1 from profiles p
            where p.id = auth.uid() and p.status = 'active' and p.role = 'admin')
    or exists (select 1 from profiles p
               join user_plants up on up.user_id = p.id
               join plants pl      on pl.id = up.plant_id
               where p.id = auth.uid() and p.status = 'active'
                 and pl.code = (storage.foldername(name))[1])
  )
);

create policy "upload invoices to my plants"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'invoices'
  and exists (select 1 from profiles p
              join user_plants up on up.user_id = p.id
              join plants pl      on pl.id = up.plant_id
              where p.id = auth.uid() and p.status = 'active'
                and p.role in ('admin','plant_head','data_entry')
                and pl.code = (storage.foldername(name))[1])
);

-- no update or delete policy: an uploaded invoice is immutable
```

The bucket is **private**. Serve images only via short-lived signed URLs. Deliberately grant no update or delete policy — proof of payment that can be replaced is not proof.

### 2.7 Seed the plants

```sql
insert into plants (code, name) values
  ('KUNDLI','Kundli'), ('INDORE','Indore'), ('PURNEA','Purnea'),
  ('UDFOODS','UD Foods'), ('REBELA','Rebela'), ('GAJRAULA','Gajraula');
```

### 2.8 Seed categories and items

Upload the three CSVs from `seed/` via **Table Editor → Import CSV**, into staging tables, then:

```sql
-- categories
insert into categories (name, ledger_side, payment_rule, erp_item_group)
select category_name,
       ledger_side::ledger_side,
       replace(payment_rule,' ','_')::payment_rule,
       erp_item_group
from staging_categories
on conflict (name, ledger_side) do nothing;

-- items
insert into items (category_id, canonical_name, ledger_side, approved_by)
select c.id, s.canonical_item_name, s.ledger_side::ledger_side, null
from staging_items s
join categories c
  on c.name = s.category_name and c.ledger_side = s.ledger_side::ledger_side
on conflict (canonical_name, ledger_side) do nothing;

-- variant map
insert into item_variants (item_id, raw_variant)
select i.id, s.raw_variant
from staging_variant_map s
join items i
  on i.canonical_name = s.canonical_item_name
 and i.ledger_side = s.ledger_side::ledger_side
on conflict do nothing;
```

Then have the admin bulk-approve the seeded items (set `approved_by`) once Plant Heads have signed off the categorisation.

### 2.9 First admin user

Register through the app, then promote manually — this is the only account created by hand:

```sql
update profiles
set role = 'admin', status = 'active', approved_at = now()
where email = '<your-email>';
```

---

## Part 3 — OCR Edge Function

```bash
supabase functions new ocr-invoice
```

The function must:
1. Receive the storage object path.
2. Download the image using the service-role key.
3. Send it to the OCR/vision provider with a prompt requesting **structured JSON** for the fields in §FR-4.
4. Write the result to `invoices` (`ocr_payload`, plus the flattened columns).
5. Set `amount_matches = (grand_total = transactions.amount)`.
6. Set `ocr_status`, and `low_confidence` where confidence < 60.
7. Fuzzy-match each line description against `items` + `item_variants`; store `match_score`.

```bash
supabase secrets set OCR_API_KEY=<key>
```

```bash
supabase functions deploy ocr-invoice
```

Trigger it from the client immediately after upload, or via a database webhook on insert into `invoices`.

---

## Part 4 — Google Sheets Auto-Sync

### 4.1 Google Cloud service account

1. console.cloud.google.com → create project `scrap-expense-sync`.
2. **APIs & Services → Library** → enable **Google Sheets API**.
3. **Credentials → Create credentials → Service account** → name `sheet-writer`.
4. On the service account → **Keys → Add key → JSON**. Download it. **Never commit this file.**
5. Note the service account email: `sheet-writer@<project>.iam.gserviceaccount.com`.

### 4.2 Prepare the spreadsheet

1. Create a Google Sheet named `Scrap Sale & Expenses — All Plants`.
2. Add one tab per plant (`Kundli`, `Indore`, `Purnea`, `UD Foods`, `Rebela`, `Gajraula`) plus `Consolidated`.
3. **Share the sheet with the service account email as Editor.** Sync fails silently without this.
4. The sheet ID is the long string in the URL between `/d/` and `/edit`.

### 4.3 Sync function

```bash
supabase functions new sync-gsheet
```

```bash
supabase secrets set GOOGLE_SERVICE_ACCOUNT_EMAIL=<svc-email> GOOGLE_PRIVATE_KEY="<private-key>" GOOGLE_SHEET_ID=<sheet-id>
```

```bash
supabase functions deploy sync-gsheet
```

Behaviour:
- Authenticate as the service account (JWT → access token).
- Read approved transactions changed since the last watermark.
- Write to the plant's tab via `spreadsheets.values.update`, mirroring the existing column order so current reports keep working.
- Include a signed URL to the invoice image per row.
- **One-way only.** Never read Sheets back into the database.

### 4.4 Schedule it

```sql
select cron.schedule(
  'sync-gsheet-hourly',
  '0 * * * *',
  $$ select net.http_post(
       url := 'https://<project-ref>.supabase.co/functions/v1/sync-gsheet',
       headers := '{"Authorization":"Bearer <service-role-key>"}'::jsonb
     ) $$
);
```

Enable `pg_cron` and `pg_net` under **Database → Extensions** first. Also call the function on approval so urgent rows appear immediately, with cron as the reconcile safety net.

---

## Part 5 — Vercel Deployment

1. vercel.com → **Add New → Project** → import the GitHub repo.
2. Add every variable from `.env.local` under **Settings → Environment Variables**.
   - `NEXT_PUBLIC_*` → all environments.
   - `SUPABASE_SERVICE_ROLE_KEY`, `GOOGLE_PRIVATE_KEY`, `OCR_API_KEY` → **Production only**, never exposed to the browser.
3. Deploy. Add the production URL to Supabase **Authentication → URL Configuration → Redirect URLs**.
4. `main` auto-deploys to production; pull requests get preview URLs.

---

## Part 6 — Go-Live Checklist

- [ ] RLS verified by direct API call on **every** table, not just `transactions` and not just the UI
- [ ] `audit_log` has no update or delete policy for any role
- [ ] Storage bucket confirmed private; images load only via signed URL
- [ ] A Kundli user **cannot** fetch an Indore invoice object by guessing its path
- [ ] No update or delete policy exists on `storage.objects` for the invoices bucket
- [ ] Service-role key absent from all client bundles (`grep -r "service_role" .next/`)
- [ ] Service-account JSON not in git history
- [ ] Categories and items seeded and signed off by Plant Heads
- [ ] First admin promoted; a test registration correctly blocked until approved
- [ ] OCR returning structured fields on a real plant invoice
- [ ] Amount-mismatch block verified with a deliberately wrong amount
- [ ] PO gate verified on a Machine Spare Part
- [ ] Override hidden from a `data_entry` user; available to a Plant Head
- [ ] Override rejected with a reason under 20 characters
- [ ] Override rejected when the Plant Head is also the creator
- [ ] Override notification actually arrives at Admin and Finance
- [ ] `category_thresholds` editable in the UI without a redeploy
- [ ] Approval rejected by the database when `approved_by = created_by`
- [ ] Duplicate-image and duplicate-invoice-number blocks verified
- [ ] Google Sheet receiving rows on approval
- [ ] Kundli history migrated as `legacy=true` and the balance reconciles to exactly 176,085.055
- [ ] A non-legacy entry without an invoice is refused by the database trigger, not just the UI
- [ ] Tested on an actual phone on the plant floor, on mobile data

---

## Part 7 — Deploying to the existing Vercel project

A Vercel project already exists and is pre-configured:

| Setting | Value |
|---|---|
| Project | `scrap-expense-tracker` |
| Project ID | `prj_9BBPHlnhgOt8zdHOSvMUXTWiF10J` |
| Team | `jatothr-lgtms-projects` (`team_J8kCc56brJAcwFKwwTpeowrg`) |
| Framework | Next.js (auto-detected) |
| Vercel Auth | **On** — deployment URLs require a Vercel login, which is what you want for plant financial data |

It has **placeholder** environment variables so a first build succeeds. Replace them with the real
Supabase values before the app can do anything:

```bash
vercel env rm NEXT_PUBLIC_SUPABASE_URL production
```

```bash
vercel env add NEXT_PUBLIC_SUPABASE_URL production
```

Do the same for `NEXT_PUBLIC_SUPABASE_ANON_KEY`, then add the three that must never reach the
browser, **Production only**: `SUPABASE_SERVICE_ROLE_KEY`, `OCR_API_KEY`, `GOOGLE_PRIVATE_KEY`.

### Option A — connect the GitHub repo (recommended)

Once the repository exists and the Claude GitHub App can see it, link it in the Vercel dashboard
under **Project → Settings → Git**. Every push to `main` then deploys automatically, and pull
requests get preview URLs.

### Option B — deploy from your machine

```bash
npx vercel link --project scrap-expense-tracker
```

```bash
npx vercel --prod
```

### After the first deployment

Add the production URL to Supabase under **Authentication → URL Configuration → Redirect URLs**,
or sign-in will fail with a redirect mismatch.
