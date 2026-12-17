import { NextResponse } from 'next/server';
import { isScheduler } from '@/lib/cron-auth';
import { syncLedgerToSheet } from '@/lib/sheets';

/**
 * Daily copy of the whole ledger into Google Sheets (see src/lib/sheets.ts):
 * a Summary tab plus one tab per plant, rewritten on every run.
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
  return NextResponse.json(result, { status: result.ok ? 200 : 500 });
}
