import { NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { isScheduler } from '@/lib/cron-auth';

/**
 * Deletes drafts that never got proof of payment, after the number of hours
 * set in app_settings.draft_purge_hours (default 24). The rule itself lives in
 * the database function purge_stale_drafts(); this only calls it on schedule.
 *
 *   GET /api/cron/purge-drafts   Authorization: Bearer $CRON_SECRET
 */
export async function GET(req: Request) {
  if (!isScheduler(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    return NextResponse.json({ error: 'Supabase service credentials are not configured' }, { status: 500 });
  }
  const supabase = createServiceClient(url, serviceKey, { auth: { persistSession: false } });
  const { data, error } = await supabase.rpc('purge_stale_drafts');
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, purged: data ?? 0 });
}
