import { NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { isScheduler } from '@/lib/cron-auth';

/**
 * Google Sheets push (Decision 4) — ONE WAY ONLY, app -> Sheets.
 *
 * Nothing is ever read back. The sheet is a report for people who still want to
 * look at a sheet; the ledger is the record. Reading back would make the
 * spreadsheet authoritative again, which is the problem this app exists to fix.
 *
 * Approved transactions are queued by a database trigger into
 * sheets_sync_queue, so a Sheets outage can never block an entry. This endpoint
 * drains the queue. Vercel Cron calls it (vercel.json) with GET and
 * `Authorization: Bearer $CRON_SECRET`; any other scheduler can POST with
 * `Authorization: Bearer $SYNC_SECRET`.
 *
 * One tab per plant, appended in the order the rows were approved.
 */
export const maxDuration = 60;

const SHEET_HEADER = [
  'Txn ID', 'Date', 'Side', 'Item', 'Category', 'Quantity', 'Rate', 'Amount',
  'Purchase For', 'Buyer / Party', 'Vendor', 'Payment Mode', 'PO Override', 'Legacy',
];

export async function GET(req: Request) {
  return sync(req);
}

export async function POST(req: Request) {
  return sync(req);
}

async function sync(req: Request) {
  if (!isScheduler(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;   // server only, never bundled
  const spreadsheetId = process.env.GOOGLE_SHEET_ID;
  if (!url || !serviceKey) {
    return NextResponse.json({ error: 'Supabase service credentials are not configured' }, { status: 500 });
  }

  const supabase = createServiceClient(url, serviceKey, {
    auth: { persistSession: false },
  });

  const { data: queue, error } = await supabase
    .from('sheets_sync_queue')
    .select('id, plant_code, payload')
    .is('synced_at', null)
    .order('id')
    .limit(500);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!queue?.length) return NextResponse.json({ ok: true, pushed: 0 });

  if (!spreadsheetId) {
    return NextResponse.json(
      { ok: false, pending: queue.length, error: 'GOOGLE_SHEET_ID is not configured' },
      { status: 500 },
    );
  }

  let token: string;
  try {
    token = await googleAccessToken();
  } catch (e) {
    return NextResponse.json(
      { ok: false, pending: queue.length, error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }

  const byPlant = new Map<string, typeof queue>();
  for (const row of queue) {
    const list = byPlant.get(row.plant_code) ?? [];
    list.push(row);
    byPlant.set(row.plant_code, list);
  }

  let pushed = 0;
  for (const [plant, rows] of byPlant) {
    const values = rows.map((r) => {
      const p = r.payload as Record<string, unknown>;
      return [
        p.txn_id, p.date, p.side, p.item, p.category, p.quantity ?? '', p.rate ?? '',
        p.amount, p.purchase_for ?? '', p.buyer_party ?? '', p.vendor ?? '',
        p.payment_mode ?? '', p.po_override ? 'YES' : '', p.legacy ? 'YES' : '',
      ];
    });

    const res = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/`
      + `${encodeURIComponent(plant)}!A1:append?valueInputOption=USER_ENTERED`
      + '&insertDataOption=INSERT_ROWS',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ values }),
      },
    );

    if (!res.ok) {
      const detail = await res.text();
      await supabase.from('sheets_sync_queue')
        .update({ last_error: detail.slice(0, 500) })
        .in('id', rows.map((r) => r.id));
      continue;
    }

    await supabase.from('sheets_sync_queue')
      .update({ synced_at: new Date().toISOString() })
      .in('id', rows.map((r) => r.id));
    pushed += rows.length;
  }

  return NextResponse.json({ ok: true, pushed, header: SHEET_HEADER });
}

/** Service-account JWT -> access token. No user consent, no interactive flow. */
async function googleAccessToken(): Promise<string> {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const key = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!email || !key) throw new Error('Google service account is not configured');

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
  if (!res.ok) throw new Error(`Google token exchange failed: ${res.status}`);
  return (await res.json()).access_token as string;
}

function b64url(s: string) {
  return b64urlBytes(new TextEncoder().encode(s));
}
function b64urlBytes(bytes: Uint8Array) {
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
