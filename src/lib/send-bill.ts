'use client';

import { createClient } from '@/lib/supabase/client';
import { attachInvoice, createDraft, submitTransaction } from '@/lib/actions';
import { invoicePath, capturePosition } from '@/lib/utils';

export interface BillToSend {
  /** The lead line's id: the bill's id. Made on the device. */
  id: string;
  side: 'credit' | 'debit';
  plantCode: string;
  payload: Record<string, unknown>;
  image: Blob;
  imageHash: string;
  imageExt: string;
  capturedAt?: number;
  /** Where a camera photo was taken; null if location was refused. Unset for uploads. */
  gps?: { lat: number; lng: number } | null;
  override?: { reason: string; lineIds: string[] };
}

export type SendResult = { ok: true } | { ok: false; error: string; conflict?: boolean; stage: 'draft' | 'invoice' | 'submit' };

/**
 * The whole capture sequence in one go: draft lines -> image -> invoice row ->
 * submit. Every step is safe to repeat, so the same function serves a live
 * submit and an offline replay: the draft is keyed on device ids, the image
 * path on its hash, and a re-attached image is recognised.
 */
export async function sendBill(b: BillToSend): Promise<SendResult> {
  const draft = await createDraft(b.side, b.payload);
  if (!draft.ok) return { ok: false, error: draft.error, conflict: draft.conflict, stage: 'draft' };

  const supabase = createClient();
  const path = invoicePath(b.plantCode, b.id, b.imageExt, b.imageHash);
  const { error: upErr } = await supabase.storage.from('invoices').upload(path, b.image, {
    contentType: b.image.type || 'application/octet-stream',
  });
  if (upErr && !/exists|duplicate/i.test(upErr.message)) {
    return { ok: false, error: upErr.message, stage: 'invoice' };
  }

  // A camera photo keeps the place it was taken (also stamped on the image).
  const where = b.gps !== undefined ? b.gps : await capturePosition();
  const attached = await attachInvoice({
    transaction_id: b.id,
    storage_path: path,
    image_hash: b.imageHash,
    captured_at: new Date(b.capturedAt ?? Date.now()).toISOString(),
    gps_lat: where?.lat,
    gps_lng: where?.lng,
  });
  // Replaying a bill whose invoice already went on is fine; any other refusal
  // (the same image on a different entry, a repeated invoice number) is not.
  let alreadyAttached = false;
  if (!attached.ok) {
    const { data } = await supabase.from('invoices').select('id')
      .eq('transaction_id', b.id).eq('image_hash', b.imageHash).maybeSingle();
    alreadyAttached = !!data;
    if (!alreadyAttached) {
      return { ok: false, error: attached.error, conflict: attached.conflict, stage: 'invoice' };
    }
  }

  if (attached.ok) {
    // OCR runs in the background and cross-checks the total against the bill.
    void fetch('/api/ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invoiceId: attached.id, storagePath: path }),
    }).catch(() => undefined);
  }

  const submitted = await submitTransaction(b.id, b.override);
  if (!submitted.ok) return { ok: false, error: submitted.error, stage: 'submit' };
  return { ok: true };
}
