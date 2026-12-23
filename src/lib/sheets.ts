import { createClient as createServiceClient } from '@supabase/supabase-js';

/**
 * Daily copy of the ledger into Google Sheets — ONE WAY ONLY, app -> Sheets.
 *
 * Each run rewrites the whole spreadsheet from the database:
 *   * a "Summary" tab: every plant's scrap income, spending, balance, pending
 *   * one tab per plant, named after the plant, with every entry (submitted,
 *     approved, rejected) in date order and the plant's running cash balance
 *
 * Rewriting rather than appending means the sheet always matches the ledger:
 * an approval, rejection or correction made after the last run shows up on
 * the next one, and a deleted or renamed tab is simply recreated. Nothing is
 * ever read back: the ledger is the record, the sheet is a copy to look at.
 *
 * Values are written RAW, so text typed into the app (a vendor called
 * "=IMPORTXML(...)") is stored as text and never runs as a formula.
 */

export type SheetSyncResult =
  | { ok: true; plants: number; rows: number; syncedAt: string }
  | { ok: false; error: string; notConfigured?: boolean };

const HEADER = [
  'Date', 'Type', 'Category', 'Item', 'Quantity', 'Rate', 'Amount',
  'Running balance', 'Status', 'Purchase for', 'Buyer / Party', 'Vendor',
  'Payment mode', 'Invoice', 'Invoice link', 'PO override', 'Override reason',
  'Entered by', 'Approved by', 'Approved at', 'Rejection reason', 'Notes',
  'Legacy', 'Bill ID', 'Entry ID',
  // Added at the end, so every earlier column keeps its place.
  'Payment status', 'Vehicle details', 'Photo captured at (IST)', 'Photo location (lat, long)', 'Photo map link',
];

const SUMMARY_HEADER = [
  'Plant', 'Code', 'Scrap income', 'Spent', 'Balance', 'Awaiting approval',
  'Entries', 'Last synced (IST)',
];

type Txn = {
  id: string; bill_id: string | null; plant_id: string; ledger_side: 'credit' | 'debit';
  txn_date: string; quantity: number | null; rate: number | null; amount: number;
  purchase_for: string | null; payment_mode: string | null; vendor_name: string | null;
  payment_status: string | null; vehicle_details: string | null;
  buyer_party: string | null; status: string; created_by: string | null;
  approved_by: string | null; approved_at: string | null; rejection_reason: string | null;
  po_override: boolean | null; po_override_reason: string | null; legacy: boolean;
  notes: string | null; created_at: string;
  items: { canonical_name: string } | null;
  categories: { name: string } | null;
};

export type LedgerTab = { title: string; key: string; values: (string | number)[][] };
type BuiltTabs =
  | { ok: true; tabs: LedgerTab[]; plants: number; rows: number; syncedAt: string }
  | { ok: false; error: string };

/**
 * The spreadsheet's contents, read fresh from the database: the Summary tab
 * first, then one tab per active plant. `key` is "summary" or the plant code
 * in lower case (used by the CSV export link).
 */
export async function buildLedgerTabs(origin?: string): Promise<BuiltTabs> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;   // server only, never bundled
  if (!url || !serviceKey) return { ok: false, error: 'Supabase service credentials are not configured' };

  const db = createServiceClient(url, serviceKey, { auth: { persistSession: false } });

  // ---------------------------------------------------------------- read --
  const [{ data: plants, error: pErr }, { data: balances }, { data: people }] = await Promise.all([
    db.from('plants').select('id, code, name').eq('is_active', true).order('name'),
    db.from('plant_balances').select('*'),
    db.from('profiles').select('id, full_name, email'),
  ]);
  if (pErr || !plants) return { ok: false, error: pErr?.message ?? 'Could not read plants' };

  const txns: Txn[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('transactions')
      .select('id, bill_id, plant_id, ledger_side, txn_date, quantity, rate, amount, purchase_for, '
        + 'payment_mode, payment_status, vehicle_details, vendor_name, buyer_party, status, created_by, approved_by, approved_at, '
        + 'rejection_reason, po_override, po_override_reason, legacy, notes, created_at, '
        + 'items(canonical_name), categories(name)')
      .neq('status', 'draft')
      .order('txn_date').order('created_at').order('id')
      .range(from, from + 999);
    if (error) return { ok: false, error: error.message };
    txns.push(...((data ?? []) as unknown as Txn[]));
    if (!data || data.length < 1000) break;
  }

  // transaction id -> its invoice (the first one, if re-captured)
  type Inv = { id: string; captured_at: string | null; gps_lat: number | null; gps_lng: number | null };
  const invoiceOf = new Map<string, Inv>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('invoices')
      .select('id, transaction_id, captured_at, gps_lat, gps_lng')
      .order('created_at').range(from, from + 999);
    if (error) return { ok: false, error: error.message };
    (data ?? []).forEach((r) => {
      if (!invoiceOf.has(r.transaction_id)) invoiceOf.set(r.transaction_id, r);
    });
    if (!data || data.length < 1000) break;
  }
  const site = appOrigin(origin);

  const who = new Map((people ?? []).map((p) => [p.id, p.full_name || p.email || '']));
  const name = (id: string | null) => (id ? who.get(id) ?? '' : '');
  const syncedAt = new Date().toISOString();
  const syncedIst = new Date(Date.now() + 5.5 * 3600_000).toISOString().replace('T', ' ').slice(0, 16);

  // ------------------------------------------------------------- shape --
  const tabs: LedgerTab[] = [];
  const summary: (string | number)[][] = [SUMMARY_HEADER];
  const usedTitles = new Set(['Summary']);

  for (const plant of plants) {
    let title = sheetTitle(plant.name);
    if (usedTitles.has(title)) title = sheetTitle(`${plant.name} (${plant.code})`);
    usedTitles.add(title);

    let running = 0;
    const rows = txns.filter((t) => t.plant_id === plant.id).map((t) => {
      // Same rule as plant_balances: approved, paid, and not bought on credit.
      if (t.status === 'approved' && (t.payment_status ?? 'paid') === 'paid'
          && (t.payment_mode ?? 'cash') !== 'credit') {
        running += t.ledger_side === 'credit' ? Number(t.amount) : -Number(t.amount);
      }
      // A bill's invoice hangs off its lead line; every line links to it.
      const ownInvoice = invoiceOf.get(t.id);
      const billInvoice = t.bill_id ? invoiceOf.get(t.bill_id) : undefined;
      const invoice = ownInvoice ? 'Yes' : billInvoice ? 'Yes (on bill)'
        : t.legacy ? 'Legacy' : 'No';
      const inv = ownInvoice ?? billInvoice;
      // Opens through the app, which checks sign-in and plant access.
      const invoiceLink = inv && site ? `${site}/invoice/${inv.id}` : '';
      const hasGps = inv?.gps_lat != null && inv?.gps_lng != null;
      const unpaid = t.payment_status === 'unpaid' || t.payment_mode === 'credit';
      return [
        t.txn_date,
        t.ledger_side === 'credit' ? 'Scrap sale' : 'Expense',
        t.categories?.name ?? '',
        t.items?.canonical_name ?? '',
        t.quantity ?? '',
        t.rate ?? '',
        Number(t.amount),
        round3(running),
        cap(t.status),
        t.purchase_for ?? '',
        t.buyer_party ?? '',
        t.vendor_name ?? '',
        t.payment_mode ? cap(t.payment_mode) : '',
        invoice,
        invoiceLink,
        t.po_override ? 'Yes' : '',
        t.po_override_reason ?? '',
        name(t.created_by),
        name(t.approved_by),
        t.approved_at ? istTime(t.approved_at) : '',
        t.rejection_reason ?? '',
        t.notes ?? '',
        t.legacy ? 'Yes' : '',
        t.bill_id ?? '',
        t.id,
        unpaid ? 'Not paid' : 'Paid',
        t.vehicle_details ?? '',
        inv?.captured_at ? istTime(inv.captured_at) : '',
        hasGps ? `${Number(inv!.gps_lat).toFixed(6)}, ${Number(inv!.gps_lng).toFixed(6)}` : '',
        hasGps ? `https://www.google.com/maps?q=${inv!.gps_lat},${inv!.gps_lng}` : '',
      ];
    });
    tabs.push({ title, key: plant.code.toLowerCase(), values: [HEADER, ...rows] });

    const b = (balances ?? []).find((x) => x.plant_id === plant.id);
    summary.push([
      plant.name, plant.code,
      Number(b?.total_credit ?? 0), Number(b?.total_debit ?? 0),
      Number(b?.balance ?? 0), Number(b?.pending_amount ?? 0),
      rows.length, syncedIst,
    ]);
  }
  tabs.unshift({ title: 'Summary', key: 'summary', values: summary });
  return { ok: true, tabs, plants: plants.length, rows: txns.length, syncedAt };
}

/** Write the ledger into GOOGLE_SHEET_ID with the service account (nightly job). */
/**
 * The app's public address, for links written into the sheet: the request's
 * own origin when there is one, else the configured site URL, else Vercel's
 * production domain.
 */
function appOrigin(origin?: string): string {
  const raw = origin
    || process.env.NEXT_PUBLIC_SITE_URL
    || (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '');
  return raw.replace(/\/+$/, '');
}

/**
 * Refresh the Google Sheet now (the "Update Google Sheet now" button and the
 * nightly job).
 *
 * The sheet fills itself: cell A1 of every tab is an IMPORTDATA formula that
 * pulls that tab from /api/sheets/export. Google re-fetches it on its own,
 * roughly hourly, so a new entry can take up to an hour to appear. This makes
 * it immediate: it rewrites each A1 formula with a new `v=` number, which
 * makes Google fetch the tab again at once. It never clears or overwrites
 * the data itself, so the formulas stay in charge.
 *
 * A tab the sheet does not have yet (a new plant) is added with its formula.
 *
 * It needs a Google service account with edit access to the sheet. Without
 * one, nothing breaks: the sheet keeps refreshing itself on Google's schedule.
 */
export async function syncLedgerToSheet(origin?: string): Promise<SheetSyncResult> {
  const spreadsheetId = process.env.GOOGLE_SHEET_ID;
  if (!spreadsheetId) return { ok: false, error: 'GOOGLE_SHEET_ID is not configured' };
  if (!process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || !process.env.GOOGLE_PRIVATE_KEY) {
    return {
      ok: false, notConfigured: true,
      error: 'The sheet updates itself from the app about once an hour (the Summary tab shows "Last synced"), '
        + 'so new entries can take up to an hour to appear. An instant refresh from this button needs a Google '
        + 'service account: add GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_PRIVATE_KEY in Vercel and share the sheet '
        + 'with that account as Editor.',
    };
  }
  const exportKey = process.env.SHEETS_EXPORT_KEY;
  const site = appOrigin(origin);
  const built = await buildLedgerTabs(origin);
  if (!built.ok) return built;
  const { tabs, syncedAt } = built;

  let token: string;
  try { token = await googleAccessToken(); } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  const api = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}`;
  const call = async (path: string, init?: RequestInit) => {
    const res = await fetch(`${api}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    });
    if (!res.ok) throw new Error(`Google Sheets ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.json();
  };

  try {
    // 1. Make sure every tab exists, wide enough for every column.
    const meta = await call('?fields=sheets.properties(sheetId,title)');
    const existing = new Map<string, number>(
      (meta.sheets ?? []).map((s: { properties: { title: string; sheetId: number } }) =>
        [s.properties.title, s.properties.sheetId]),
    );
    const missing = tabs.filter((t) => !existing.has(t.title));
    if (missing.length) {
      const added = await call(':batchUpdate', {
        method: 'POST',
        body: JSON.stringify({
          requests: missing.map((t) => ({
            addSheet: { properties: t.title === 'Summary' ? { title: t.title, index: 0 } : { title: t.title } },
          })),
        }),
      });
      for (const r of added.replies ?? []) {
        const p = r.addSheet?.properties;
        if (p) existing.set(p.title, p.sheetId);
      }
    }
    await call(':batchUpdate', {
      method: 'POST',
      body: JSON.stringify({
        requests: tabs.map((t) => ({
          updateSheetProperties: {
            properties: {
              sheetId: existing.get(t.title),
              gridProperties: { frozenRowCount: 1, rowCount: Math.max(t.values.length + 50, 1000), columnCount: Math.max(26, HEADER.length) },
            },
            fields: 'gridProperties.frozenRowCount,gridProperties.rowCount,gridProperties.columnCount',
          },
        })),
      }),
    });

    // 2. Read each tab's A1 formula and give it a new v= number.
    const ranges = tabs.map((t) => `ranges=${encodeURIComponent(`${quote(t.title)}!A1`)}`).join('&');
    const current = await call(`/values:batchGet?${ranges}&valueRenderOption=FORMULA`);
    const version = String(Date.now());
    const data = tabs.map((t, i) => {
      const formula = String(current.valueRanges?.[i]?.values?.[0]?.[0] ?? '');
      return { range: `${quote(t.title)}!A1`, values: [[refreshedFormula(formula, t.key, site, exportKey, version)]] };
    }).filter((d) => d.values[0][0]);
    if (!data.length) return { ok: false, error: 'No tab has an IMPORTDATA formula, and SHEETS_EXPORT_KEY is not set to add one.' };
    await call('/values:batchUpdate', {
      method: 'POST',
      body: JSON.stringify({ valueInputOption: 'USER_ENTERED', data }),
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  const db = createServiceClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } });
  await db.from('sheets_sync_queue').update({ synced_at: syncedAt }).is('synced_at', null);

  return { ok: true, plants: built.plants, rows: built.rows, syncedAt };
}

/**
 * The tab's IMPORTDATA formula with a fresh cache-busting `v=`. An existing
 * formula keeps its address and key; a tab without one gets a new formula
 * (empty string when it cannot be made: no export key or site address).
 */
export function refreshedFormula(
  formula: string, tabKey: string, site: string, exportKey: string | undefined, version: string,
): string {
  if (/IMPORTDATA\(/i.test(formula)) {
    return /([?&])v=[^&"]*/.test(formula)
      ? formula.replace(/([?&])v=[^&"]*/, `$1v=${version}`)
      : formula.replace(/"\s*\)\s*$/, `&v=${version}")`);
  }
  if (!exportKey || !site) return '';
  return `=IMPORTDATA("${site}/api/sheets/export?tab=${encodeURIComponent(tabKey)}&key=${encodeURIComponent(exportKey)}&v=${version}")`;
}

/** Service-account JWT -> access token. No user consent, no interactive flow. */
async function googleAccessToken(): Promise<string> {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const key = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!email || !key) throw new Error('Google service account is not configured (GOOGLE_SERVICE_ACCOUNT_EMAIL, GOOGLE_PRIVATE_KEY)');

  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: email,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }));

  const pem = key.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5', cryptoKey, new TextEncoder().encode(`${header}.${claim}`),
  );
  const jwt = `${header}.${claim}.${b64urlBytes(new Uint8Array(signature))}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });
  if (!res.ok) throw new Error(`Google sign-in for the service account failed: ${res.status}`);
  return (await res.json()).access_token as string;
}

/** Sheet titles cannot contain [ ] : * ? / \ and are at most 100 characters. */
function sheetTitle(s: string) {
  return s.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 100) || 'Plant';
}
/** A1 notation needs the title in single quotes, with quotes doubled. */
function quote(title: string) {
  return `'${title.replace(/'/g, "''")}'`;
}
function cap(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function round3(n: number) {
  return Math.round(n * 1000) / 1000;
}
function istTime(iso: string) {
  return new Date(new Date(iso).getTime() + 5.5 * 3600_000).toISOString().replace('T', ' ').slice(0, 16);
}
function b64url(s: string) {
  return b64urlBytes(new TextEncoder().encode(s));
}
function b64urlBytes(bytes: Uint8Array) {
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** One tab as CSV (RFC 4180), for Google Sheets' IMPORTDATA. */
export function toCsv(values: (string | number)[][]) {
  return values.map((row) => row.map((v) => {
    // Text that starts like a formula gets a leading space, so the sheet
    // always shows it as text and never evaluates it.
    let t = String(v ?? '');
    if (typeof v === 'string' && /^[=+@]/.test(t)) t = ` ${t}`;
    return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  }).join(',')).join('\r\n') + '\r\n';
}
