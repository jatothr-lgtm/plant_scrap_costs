import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';

/**
 * Opens one invoice file. The Google Sheet's "Invoice link" column points
 * here, because the invoices bucket is private: a bare storage URL would not
 * open, and a long-lived signed URL in a shared sheet would hand the file to
 * anyone who got the link.
 *
 * The signed-in user's own session reads the invoice row and signs the URL,
 * so row-level security decides: an operator opens only their plants'
 * invoices, an Admin opens any. Someone not signed in is sent to the login
 * page first and brought back here (see middleware `next`).
 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return notFound();

  const supabase = await createClient();
  const { data: inv } = await supabase
    .from('invoices').select('storage_path').eq('id', id).maybeSingle();
  if (!inv) return notFound();

  const { data: signed } = await supabase.storage
    .from('invoices').createSignedUrl(inv.storage_path, 300);
  if (!signed?.signedUrl) return notFound();

  return NextResponse.redirect(signed.signedUrl, { headers: { 'cache-control': 'no-store' } });
}

function notFound() {
  return new Response(
    'Invoice not found, or you do not have access to this plant.\n',
    { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } },
  );
}
