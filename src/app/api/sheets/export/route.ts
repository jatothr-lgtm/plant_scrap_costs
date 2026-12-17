import { timingSafeEqual } from 'node:crypto';
import { buildLedgerTabs, toCsv } from '@/lib/sheets';

/**
 * One tab of the ledger as CSV, for the Google Sheet's IMPORTDATA formulas:
 *
 *   =IMPORTDATA("https://<app>/api/sheets/export?tab=kundli&key=<SHEETS_EXPORT_KEY>")
 *
 * `tab` is "summary" or a plant code in lower case. Google re-fetches the
 * formula on its own (about hourly), so the sheet follows the ledger with no
 * Google credentials in the app. Read-only; without the right key nothing is
 * returned.
 */
export const maxDuration = 30;

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const expected = process.env.SHEETS_EXPORT_KEY;
  const key = params.get('key') ?? '';
  if (!expected || !same(key, expected)) {
    return new Response('Unauthorized\r\n', { status: 401, headers: { 'content-type': 'text/plain' } });
  }

  const built = await buildLedgerTabs(new URL(req.url).origin);
  if (!built.ok) {
    return new Response(`Error,${built.error.replace(/[,\r\n]/g, ' ')}\r\n`, {
      status: 500, headers: { 'content-type': 'text/csv; charset=utf-8' },
    });
  }
  const want = (params.get('tab') ?? 'summary').toLowerCase();
  const tab = built.tabs.find((t) => t.key === want);
  if (!tab) {
    return new Response(`Unknown tab,${built.tabs.map((t) => t.key).join(' ')}\r\n`, {
      status: 404, headers: { 'content-type': 'text/csv; charset=utf-8' },
    });
  }
  return new Response(toCsv(tab.values), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function same(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
