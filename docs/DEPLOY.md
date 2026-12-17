# Deploy — Scrap Ledger

The database is already live. What remains is the Vercel side and a few
dashboard settings. Allow about 20 minutes.

| Piece | State |
|---|---|
| Supabase project `scrap-ledger` (ref `prrhmlrxbuuobfasbpzz`, Mumbai) | **Done**: every migration in `supabase/migrations/` applied, Kundli reconciled to 176,085.055 |
| Vercel project | To do: import the GitHub repo, set env vars (Part B) |
| Auth redirect URLs | To do after the first deploy (Part C) |
| First admin account | To do (Part D) |

---

## Part A — Supabase (already done; for reference and for a new environment)

To rebuild the database in a fresh project, apply the migrations **in filename
order**, either in the SQL Editor or with the CLI:

```bash
npx supabase link --project-ref <project-ref>
```

```bash
npx supabase db push
```

Then confirm:

```sql
select (select count(*) from plants)        as plants,      -- 6
       (select count(*) from categories)    as categories,  -- 28
       (select count(*) from items)         as items,       -- 491
       (select count(*) from item_variants) as variants,    -- 539
       (select balance from plant_balances where code = 'KUNDLI') as kundli; -- 176085.055
```

The Kundli migration refuses to finish unless that balance is exact.

### Keys to copy (Project Settings → API)

| Supabase key | Env var | Secret? |
|---|---|---|
| Project URL | `NEXT_PUBLIC_SUPABASE_URL` | No |
| `anon` / publishable key | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | No: RLS protects the data |
| `service_role` key | `SUPABASE_SERVICE_ROLE_KEY` | **Yes: server only** |

---

## Part B — Vercel

### B1. Import the repository

[vercel.com/new](https://vercel.com/new) → import `jatothr-lgtm/plant_scrap_costs`.
The framework is detected as Next.js; keep the defaults (build `npm run build`,
Node 20 or newer). `vercel.json` already pins the functions to **Mumbai
(`bom1`)**, next to the database, and declares the two scheduled jobs.

### B2. Environment variables

Project → Settings → Environment Variables. `.env.example` lists them all.

| Variable | Value | Environments | Required |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `https://prrhmlrxbuuobfasbpzz.supabase.co` | All | Yes |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | anon key | All | Yes |
| `SUPABASE_SERVICE_ROLE_KEY` | service_role key | Production | Yes |
| `CRON_SECRET` | a random string, 32+ characters | Production | Yes, for the scheduled jobs |
| `OCR_API_KEY` | Anthropic API key | Production | No: without it entries use the manual path |
| `GOOGLE_SHEET_ID` | target spreadsheet id | Production | Only for the Sheets push |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | service account email | Production | Only for the Sheets push |
| `GOOGLE_PRIVATE_KEY` | its private key, `\n` kept as written | Production | Only for the Sheets push |

**Google Sheet without Google credentials (in use):** set `SHEETS_EXPORT_KEY` to a long random
string. Each tab of the sheet holds one formula,
`=IMPORTDATA("https://<app>/api/sheets/export?tab=<summary|plant code>&key=<SHEETS_EXPORT_KEY>")`,
and Google refreshes it on its own (about hourly). Rotating the key means updating those formulas.

**Google Sheet setup (once):** create a Google Cloud service account with the Google Sheets API
enabled and download a JSON key. Put its `client_email` in `GOOGLE_SERVICE_ACCOUNT_EMAIL` and its
`private_key` in `GOOGLE_PRIVATE_KEY`. Create a blank Google Sheet, share it with that email as
**Editor**, and put the id from its URL (`/spreadsheets/d/<id>/edit`) in `GOOGLE_SHEET_ID`. The
nightly run, or **Reports → Update Google Sheet now**, creates the Summary and plant tabs.
| `SYNC_SECRET` | random string | Production | Only for a non-Vercel scheduler |

A random secret:

```bash
openssl rand -hex 32
```

The build itself needs only the two `NEXT_PUBLIC_*` values.

### B3. Deploy

Merging to `main` deploys to production once the repo is connected. Pull
requests get preview deployments.

### B4. Scheduled jobs

`vercel.json` registers two daily jobs (they fit the Hobby plan's once-a-day limit):

| Job | Path | When (IST) |
|---|---|---|
| Copy the whole ledger to Google Sheets (Summary + one tab per plant, rewritten each run) | `/api/sheets/sync` | 00:00 |
| Purge drafts with no proof after 24 h | `/api/cron/purge-drafts` | 00:30 |

Vercel calls them with `Authorization: Bearer $CRON_SECRET`; anything else gets
401. On a Pro plan the Sheets push can run more often: change its `schedule`, for
example `*/10 * * * *`.

Check a job by hand:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://<your-domain>/api/cron/purge-drafts
```

---

## Part C — Point Supabase Auth at the deployed URL

Supabase → Authentication → URL Configuration:

- **Site URL**: the production URL
- **Redirect URLs**: add `https://<your-domain>/**` and, for previews, `https://*-<team>.vercel.app/**`

Skipping this is the most common first-deploy failure: sign-in ends on a
redirect mismatch.

While there, Authentication → Settings → turn on **leaked password protection**
(the last open item from the security advisor).

---

## Part D — Admins and plant access

Anyone can register (**Register now**, email and password) and sign in straight away as data entry,
with no plants. The first time they pick a plant they don't have, the app asks the Admin for it; the
Admin approves or rejects under **Admin → Plant access**. Until then that plant's entries, balance and
invoices stay hidden from them.

Admins are listed in `app_settings.admin_emails` (seeded with `jatoth.r@farmley.com`). A listed address
becomes Admin, with every plant, as soon as its email is confirmed. To add another:

```sql
update app_settings
set value = value || '["someone@farmley.com"]'::jsonb
where key = 'admin_emails';
```

An account that already exists is promoted by hand:

```sql
update profiles set role = 'admin', status = 'active', approved_at = now()
where email = '<email>';
insert into user_plants (user_id, plant_id)
select p.id, pl.id from profiles p cross join plants pl
where p.email = '<email>' on conflict do nothing;
```

---

## Part E — Smoke test after deploy

1. Sign in: the dashboard shows six plants, with Kundli at ₹1,76,085.06 and the rest at zero.
2. Record an expense for **Workers Tea**, attach a receipt photo, submit. It appears in Approvals.
3. Start an expense for a spare part (for example **Bearing**). Submission is refused with the
   Purchase Order message.
4. Try to approve your own entry: refused. Approve it from a second Plant Head or Admin account.
5. Admin → Reports opens and lists the 3 Kundli legacy exceptions.

---

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request and on pushes to `main`:

- **Lint, typecheck, build** of the app.
- **Database rule tests**: a Postgres 16 service, every migration applied, the
  80-assertion suite in `supabase/test/01_rules_test.sql`.

Run the same checks locally:

```bash
npm run lint && npm run typecheck && npm run build
```

```bash
npm run test:db    # needs a local Postgres; set PGHOST / PGPORT / PGUSER
```

---

## Troubleshooting

| Symptom | Cause |
|---|---|
| Sign-in loops or ends on a blank page | Part C not done |
| Build fails on Vercel | `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` missing |
| Scheduled job returns 401 | `CRON_SECRET` not set in Production |
| Scheduled job returns 500 "service credentials" | `SUPABASE_SERVICE_ROLE_KEY` not set |
| Sheets sync returns "GOOGLE_SHEET_ID is not configured" | Sheets variables missing. Nothing is lost: the next run copies everything |
| Sheets sync returns "Google Sheets 403" | Share the sheet with the service-account email as **Editor** |
| Dashboard shows no plants | Your user has no `user_plants` rows (Part D) |
| "Proof of payment is required" | Working as designed: attach the invoice first |
| OCR never fills the form | `OCR_API_KEY` missing; manual entry is the intended fallback |
