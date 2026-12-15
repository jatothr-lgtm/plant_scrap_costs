# Deploy — Supabase, then Vercel

Do these in order. Supabase first: Vercel needs its keys.

---

# Part A — Supabase (about 15 minutes)

## A1. Create the project

1. [supabase.com/dashboard](https://supabase.com/dashboard) → **New project**
2. Name `scrap-expense-tracker`
3. Region **South Asia (Mumbai)** — closest to the plants, lowest latency
4. Generate a database password and **save it in a password manager**. You cannot retrieve it later.
5. Wait ~2 minutes while it provisions.

## A2. Copy the three keys

**Project Settings → API**:

| Key | Where it goes | Secret? |
|---|---|---|
| Project URL | `NEXT_PUBLIC_SUPABASE_URL` | No |
| `anon` `public` | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | No — safe in the browser, RLS protects the data |
| `service_role` | `SUPABASE_SERVICE_ROLE_KEY` | **Yes — server only, never in the browser** |

## A3. Run the migrations

Easiest route, no CLI needed — **SQL Editor → New query**. Paste and run each file **in this order**:

1. `supabase/migrations/20260101000000_init_schema.sql` — 12 tables
2. `supabase/migrations/20260101000100_triggers.sql` — the business rules
3. `supabase/migrations/20260101000200_rls.sql` — row level security
4. `supabase/migrations/20260101000300_storage.sql` — the private invoice bucket
5. `supabase/migrations/20260101000400_seed_master.sql` — 6 plants, 27 categories, 490 items

Order matters: each depends on the one before.

**Or with the CLI:**

```bash
npx supabase link --project-ref <your-project-ref>
```

```bash
npx supabase db push
```

## A4. Confirm the seed loaded

SQL Editor:

```sql
select (select count(*) from plants)      as plants,
       (select count(*) from categories)  as categories,
       (select count(*) from items)       as items,
       (select count(*) from item_variants) as variants;
```

Expect exactly: **6, 27, 490, 539**. Anything else means a migration did not finish — re-run it.

## A5. Create your admin account

Sign up through the app once it is running, then promote yourself. **This is the only account created by hand**; everyone else goes through the approval queue:

```sql
update profiles
set role = 'admin', status = 'active', approved_at = now()
where email = 'jatoth.r@farmley.com';
```

Then give yourself every plant:

```sql
insert into user_plants (user_id, plant_id)
select p.id, pl.id from profiles p cross join plants pl
where p.email = 'jatoth.r@farmley.com'
on conflict do nothing;
```

## A6. Approve the seeded items

Items ship uncategorised-by-approval so nothing is usable before a human signs off. Once the Plant
Heads have reviewed the categorisation workbook:

```sql
update items set approved_by = (select id from profiles where role = 'admin' limit 1)
where approved_by is null;
```

---

# Part B — Vercel (about 5 minutes)

The project already exists: **`scrap-expense-tracker`**, id `prj_9BBPHlnhgOt8zdHOSvMUXTWiF10J`,
team `jatothr-lgtms-projects`.

## B1. Replace the placeholder environment variables

**Project → Settings → Environment Variables.** Two already exist with placeholder values — edit, do
not duplicate:

| Variable | Value | Environments |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | your Project URL | All |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | your `anon` key | All |
| `SUPABASE_SERVICE_ROLE_KEY` | your `service_role` key | **Production only** |
| `OCR_API_KEY` | an Anthropic API key | **Production only** |

Leave `OCR_API_KEY` out and everything still works — invoices simply take the manual-entry path
(FR-4.1) instead of being read automatically.

## B2. Deploy

**If the GitHub repo is connected** (Settings → Git), push to `main` and it deploys itself.

**Otherwise**, from the repo:

```bash
npx vercel link --project scrap-expense-tracker
```

```bash
npx vercel --prod
```

## B3. Point Supabase at the deployed URL

**Supabase → Authentication → URL Configuration**:

- **Site URL**: your production URL
- **Redirect URLs**: add `https://<your-url>/**`

Skip this and sign-in fails with a redirect mismatch. It is the most common first-deploy problem.

## B4. Leave Vercel Auth on

The project was created with Vercel Auth enabled, so deployment URLs need a Vercel login. For plant
financial data that is the right default. Turn it off only when you attach a real domain and are
relying on the app's own authentication.

---

# Part C — First run

1. Open the production URL → you land on `/login`
2. **Request access**, fill the form → your account is created `pending`
3. Run the A5 SQL to make yourself admin
4. Sign in → the dashboard shows six plants, all at zero
5. Record one real expense end to end:
   - Pick **Workers Tea** → category fills in, badge reads `CASH ALLOWED`
   - Enter an amount and what it was for
   - Save the draft → capture a photo of a real receipt
   - Submit → it goes to Approvals
6. **Test the PO gate**: start another expense and pick **Bearing**. Submission must be refused with
   the Purchase Order message. If it is not, something is wrong — stop and check the triggers ran.
7. Approve the first entry from a second account. Your own account cannot approve it — that is the
   `approver_not_creator` constraint doing its job.

---

# Part D — Still to build

| Item | Notes |
|---|---|
| Google Sheets sync | Spec in SETUP.md Part 4. One-way push, service account. |
| Kundli history migration | 808 rows, `legacy = true`, must reconcile to 176,085.055 |
| Override notifications | Rows are written to `notifications`; nothing sends them yet |
| Offline queueing | Entry works online only today |

---

# Troubleshooting

| Symptom | Cause |
|---|---|
| Sign-in redirects to a blank page | B3 not done — redirect URL missing |
| "Proof of payment is required" on submit | Working as designed. Attach the invoice first. |
| "This item is awaiting categorisation" | A6 not run |
| Item dropdown is empty | Seed migration did not run, or A6 not run |
| Dashboard shows no plants | Your user has no rows in `user_plants` — run A5 |
| OCR never completes | `OCR_API_KEY` missing. Entries fall back to manual, which is intended. |
| Build fails on Vercel | Env vars missing — the build needs `NEXT_PUBLIC_*` present |
