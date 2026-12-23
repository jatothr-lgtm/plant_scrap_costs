import { NextResponse } from 'next/server';
import { isScheduler } from '@/lib/cron-auth';
import { syncLedgerToSheet } from '@/lib/sheets';

/**
 * Nightly refresh of the Google Sheet (see syncLedgerToSheet in
 * src/lib/sheets.ts): makes every tab's IMPORTDATA formula fetch again.
 *
 * Vercel Cron calls this once a day (vercel.json: 18:30 UTC = midnight IST)
 * with GET and `Authorization: Bearer $CRON_SECRET`; any other scheduler can
 * POST with `Authorization: Bearer $SYNC_SECRET`. Admins can also run it
 * from the Reports screen.
 */
export const maxDuration = 60;

export async function GET(req: Request) {
  return run(req);
}

export async function POST(req: Request) {
  return run(req);
}

async function run(req: Request) {
  if (!isScheduler(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const result = await syncLedgerToSheet();
  // No service account: the sheet still refreshes itself, so this is not a failure.
  const fine = result.ok || ('notConfigured' in result && result.notConfigured);
  return NextResponse.json(result, { status: fine ? 200 : 500 });
}
