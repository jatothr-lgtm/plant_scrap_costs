import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { checkAmount } from '@/lib/types';
import { loadSettings } from '@/lib/settings';

/**
 * FR-4 — read the fields off the captured invoice.
 *
 * Runs server-side so the OCR key never reaches the browser. Deliberately
 * fails soft: if the document cannot be read, the invoice is marked for the
 * manual-entry path (FR-4.1) rather than blocking the user. Failure to read
 * must never mean failure to record.
 */
export async function POST(req: Request) {
  const { invoiceId, storagePath } = await req.json();
  if (!invoiceId || !storagePath) {
    return NextResponse.json({ error: 'invoiceId and storagePath are required' }, { status: 400 });
  }

  const supabase = await createClient();

  const { data: invoice } = await supabase
    .from('invoices').select('id, transaction_id').eq('id', invoiceId).single();
  if (!invoice) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });

  // The invoice proves the whole bill: compare it with the sum of its lines.
  const { data: billRows } = await supabase
    .from('transactions')
    .select('amount, ledger_side')
    .or(`id.eq.${invoice.transaction_id},bill_id.eq.${invoice.transaction_id}`);
  const txn = billRows?.length
    ? { amount: billRows.reduce((s, r) => s + Number(r.amount), 0), ledger_side: billRows[0].ledger_side }
    : null;

  const settings = await loadSettings();

  try {
    const { data: file } = await supabase.storage.from('invoices').download(storagePath);
    if (!file) throw new Error('Image could not be read from storage');

    const base64 = Buffer.from(await file.arrayBuffer()).toString('base64');
    const extracted = await extractFields(base64, file.type);

    const typed = Number(txn?.amount ?? 0);
    const { verdict, variance } = checkAmount(
      typed, extracted.grand_total, settings.ocr_tolerance);

    const common = {
      ocr_confidence: extracted.confidence,
      ocr_payload: extracted,
      vendor_name: extracted.vendor_name,
      vendor_gstin: extracted.vendor_gstin,
      invoice_number: extracted.invoice_number,
      invoice_date: extracted.invoice_date,
      taxable_value: extracted.taxable_value,
      cgst: extracted.cgst, sgst: extracted.sgst, igst: extracted.igst,
    };

    if (verdict === 'block') {
      // The database refuses a grand_total this far from the typed amount, so it
      // is kept in the payload rather than written to the column, and the user is
      // shown both figures side by side. Nothing is silently accepted.
      await supabase.from('invoices').update({
        ...common, ocr_status: 'amount_mismatch', ocr_verified: false,
      }).eq('id', invoiceId);

      return NextResponse.json({
        ok: false,
        verdict,
        variance,
        typedAmount: typed,
        invoiceTotal: extracted.grand_total,
        message: `The invoice reads ₹${extracted.grand_total} but ₹${typed} was entered. `
          + 'Correct the amount, or capture the invoice that matches this payment.',
      });
    }

    await supabase.from('invoices').update({
      ...common,
      ocr_status: extracted.confidence < 60 ? 'low_confidence' : 'done',
      ocr_verified: extracted.confidence >= 60,
      grand_total: extracted.grand_total,
      // amount_matches and amount_variance are set by the database trigger,
      // which is the control; writing them here would only duplicate it.
    }).eq('id', invoiceId);

    if (extracted.line_items?.length) {
      // Fuzzy-match each line against the master, through the canonical names
      // and the 539 historical spellings. Below the configured score the line
      // goes to the awaiting-categorisation queue rather than guessing.
      const side = txn?.ledger_side ?? 'debit';
      const lines = await Promise.all(extracted.line_items.map(async (l) => {
        const { data: matchedItemId } = await supabase
          .rpc('match_item_best', { p_text: l.description ?? '', p_side: side });
        const { data: scored } = await supabase
          .rpc('match_item', { p_text: l.description ?? '', p_side: side });
        return {
          invoice_id: invoiceId,
          description: l.description,
          matched_item_id: (matchedItemId as string | null) ?? null,
          match_score: Array.isArray(scored) && scored.length
            ? Number((scored[0] as { score: number }).score) : null,
          quantity: l.quantity, rate: l.rate, amount: l.amount,
        };
      }));
      await supabase.from('invoice_line_items').insert(lines);
    }

    return NextResponse.json({ ok: true, verdict, variance, extracted });
  } catch (e) {
    // FR-4.1: hand-written slips and unreadable photos go to the manual path.
    await supabase.from('invoices').update({
      ocr_status: 'failed',
      ocr_verified: false,
      ocr_raw_text: e instanceof Error ? e.message : String(e),
    }).eq('id', invoiceId);

    return NextResponse.json({
      ok: false,
      manualEntry: true,
      message: 'This invoice could not be read automatically. Enter the figures by hand — the entry will need Plant Head approval.',
    });
  }
}

interface Extracted {
  confidence: number;
  vendor_name: string | null;
  vendor_gstin: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  taxable_value: number | null;
  cgst: number | null; sgst: number | null; igst: number | null;
  grand_total: number | null;
  payment_mode: string | null;
  paid_stamp_present: boolean | null;
  line_items: { description: string; quantity: number | null; rate: number | null; amount: number | null }[];
}

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[0-9A-Z]{1}Z[0-9A-Z]{1}$/;

const PROMPT = `You are reading an Indian plant purchase invoice or cash receipt.
Return ONLY JSON matching this shape, with null where a field is genuinely absent:
{"confidence":0-100,"vendor_name":str|null,"vendor_gstin":str|null,"invoice_number":str|null,
 "invoice_date":"YYYY-MM-DD"|null,"taxable_value":num|null,"cgst":num|null,"sgst":num|null,
 "igst":num|null,"grand_total":num|null,"payment_mode":"cash"|"upi"|"card"|"credit"|"cheque"|null,
 "paid_stamp_present":bool|null,
 "line_items":[{"description":str,"quantity":num|null,"rate":num|null,"amount":num|null}]}
Rules: grand_total is the final payable figure, usually the largest amount at the foot.
Never invent a number you cannot see. Set confidence low for a hand-written slip.
Do not wrap the JSON in markdown.`;

async function extractFields(base64: string, mime: string): Promise<Extracted> {
  const apiKey = process.env.OCR_API_KEY;
  if (!apiKey) throw new Error('OCR is not configured (OCR_API_KEY missing)');

  // Any file can be stored as proof; only photos and PDFs can be read. Anything
  // else (HEIC, Excel, Word...) is kept and goes to the approver unverified.
  const READABLE_IMAGES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
  const source = mime === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: mime, data: base64 } }
    : READABLE_IMAGES.includes(mime)
      ? { type: 'image', source: { type: 'base64', media_type: mime, data: base64 } }
      : null;
  if (!source) throw new Error(`This file type (${mime || 'unknown'}) is stored but cannot be read automatically`);

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: 'claude-sonnet-5-5',
      max_tokens: 2000,
      messages: [{
        role: 'user',
        content: [
          source,
          { type: 'text', text: PROMPT },
        ],
      }],
    }),
  });

  if (!res.ok) throw new Error(`OCR provider returned ${res.status}`);

  const body = await res.json();
  const text: string = body?.content?.[0]?.text ?? '';
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  const parsed = JSON.parse(json) as Extracted;

  // never trust a malformed GSTIN back into the uniqueness index
  if (parsed.vendor_gstin && !GSTIN.test(parsed.vendor_gstin.toUpperCase())) {
    parsed.vendor_gstin = null;
  }
  parsed.line_items ??= [];
  parsed.confidence = Number(parsed.confidence ?? 0);
  return parsed;
}
