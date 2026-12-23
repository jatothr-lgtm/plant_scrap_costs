'use server';

import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import {
  creditBillSchema, debitBillSchema, overrideSchema, approveSchema,
} from '@/lib/validation/schemas';
import { syncLedgerToSheet } from '@/lib/sheets';
import type { Item } from '@/lib/types';

export type ActionResult =
  | { ok: true; id?: string; message?: string }
  | { ok: false; error: string; field?: string; poBlocked?: boolean; conflict?: boolean; notice?: boolean };

/** Postgres raises our business rules as exceptions; surface them verbatim. */
function toError(e: unknown): ActionResult {
  const msg = e instanceof Error ? e.message : String(e);
  const poBlocked = msg.includes('Raise a Purchase Order');
  return { ok: false, error: msg, poBlocked };
}

async function me() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not signed in.');
  const { data: profile } = await supabase
    .from('profiles').select('*').eq('id', user.id).single();
  if (!profile || profile.status !== 'active') {
    throw new Error('Your account is not active.');
  }
  return { supabase, user, profile };
}

/**
 * Step 1 of FR-3: create the bill as DRAFT lines only.
 * The invoice cannot exist before the rows it proves, so nothing is submitted
 * here — the client attaches the image to the bill, then calls submitTransaction.
 *
 * All lines go in one INSERT, so a bill is written whole or not at all. The ids
 * come from the device: replaying an offline bill finds the lead already there
 * and is a no-op instead of a second copy (section 10).
 */
export async function createDraft(
  side: 'credit' | 'debit',
  raw: Record<string, unknown>,
): Promise<ActionResult> {
  try {
    const { supabase, profile } = await me();
    const parsed = side === 'credit'
      ? creditBillSchema.safeParse(raw)
      : debitBillSchema.safeParse(raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return { ok: false, error: first.message, field: String(first.path[0]) };
    }
    const { lines, ...head } = parsed.data;
    const billId = lines[0].id;

    const rows = lines.map((l) => ({
      ...head,
      id: l.id,
      item_id: l.item_id,
      quantity: l.quantity ?? null,
      rate: l.rate ?? null,
      amount: l.amount,
      bill_id: billId,
      ledger_side: side,
      status: 'draft',
      created_by: profile.id,
      category_id: '00000000-0000-0000-0000-000000000000', // replaced by trg_sync_category
    }));

    const { error } = await supabase.from('transactions').insert(rows);
    if (error) {
      if (error.code === '23505' || error.message.includes('duplicate key')) {
        return { ok: true, id: billId, message: 'Already recorded.' };
      }
      throw new Error(error.message);
    }
    return { ok: true, id: billId };
  } catch (e) { return toError(e); }
}

/**
 * Step 4 of FR-3: submit every line of the bill. The database refuses this if
 * the bill has no invoice, and the PO gate fires per line. An override, when
 * given, is recorded only on the lines that need it.
 */
export async function submitTransaction(
  billId: string,
  override?: { reason: string; lineIds: string[] },
): Promise<ActionResult> {
  try {
    const { supabase, profile } = await me();

    if (override && override.lineIds.length) {
      const parsed = overrideSchema.safeParse({ transaction_id: billId, reason: override.reason });
      if (!parsed.success) {
        return { ok: false, error: parsed.error.issues[0].message, field: 'reason' };
      }
      if (profile.role !== 'plant_head' && profile.role !== 'admin') {
        return {
          ok: false,
          error: 'Only a Plant Head or Admin can override the Purchase Order rule. Please escalate.',
        };
      }
      const { error } = await supabase.from('transactions').update({
        po_override: true,
        po_override_reason: parsed.data.reason,
        po_override_by: profile.id,
        po_override_at: new Date().toISOString(),
      }).eq('bill_id', billId).in('id', override.lineIds);
      if (error) throw new Error(error.message);
    }

    const { error } = await supabase
      .from('transactions').update({ status: 'submitted' })
      .or(`id.eq.${billId},bill_id.eq.${billId}`);
    if (error) throw new Error(error.message);

    revalidatePath('/credit'); revalidatePath('/debit'); revalidatePath('/dashboard');
    return { ok: true, message: 'Submitted for approval.' };
  } catch (e) { return toError(e); }
}

/** FR-6: a real approval step. The database refuses approver = creator. */
export async function decideTransaction(raw: Record<string, unknown>): Promise<ActionResult> {
  try {
    const { supabase, profile } = await me();
    if (profile.role !== 'plant_head' && profile.role !== 'admin') {
      return { ok: false, error: 'Only a Plant Head or Admin can approve entries.' };
    }
    const parsed = approveSchema.safeParse(raw);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0].message };
    }
    const { transaction_id, decision, rejection_reason } = parsed.data;

    const { error } = await supabase.from('transactions').update({
      status: decision,
      approved_by: profile.id,
      approved_at: new Date().toISOString(),
      rejection_reason: decision === 'rejected' ? rejection_reason : null,
    })
      // one decision for the whole bill: every line was proven by the same invoice
      .or(`id.eq.${transaction_id},bill_id.eq.${transaction_id}`)
      .eq('status', 'submitted');

    if (error) throw new Error(error.message);

    revalidatePath('/approvals'); revalidatePath('/dashboard');
    return { ok: true, message: `Entry ${decision}.` };
  } catch (e) { return toError(e); }
}

/** Record the invoice row after the image is in Storage. */
export async function attachInvoice(input: {
  transaction_id: string; storage_path: string; image_hash: string;
  captured_at?: string; gps_lat?: number; gps_lng?: number;
}): Promise<ActionResult> {
  try {
    const { supabase } = await me();
    const { data, error } = await supabase
      .from('invoices').insert({ ...input, ocr_status: 'pending' })
      .select('id').single();

    if (error) {
      if (error.message.includes('image_hash')) {
        return {
          ok: false,
          conflict: true,
          error: 'This exact image is already attached to another entry. Capture the actual invoice for this expense.',
        };
      }
      if (error.message.includes('invoice_number')) {
        return {
          ok: false,
          conflict: true,
          error: 'This invoice number has already been recorded for this vendor. It may already have been paid.',
        };
      }
      throw new Error(error.message);
    }
    return { ok: true, id: data.id };
  } catch (e) { return toError(e); }
}

/**
 * The first time a user picks a plant they do not hold, they ask for it. The
 * database refuses a second request for the same plant, a request for a plant
 * already held, and a request on someone else's behalf.
 */
export async function requestPlantAccess(plantId: string): Promise<ActionResult> {
  try {
    const { supabase, user } = await me();
    const { error } = await supabase.from('plant_access_requests')
      .insert({ user_id: user.id, plant_id: plantId });
    if (error && !error.message.includes('duplicate key')) throw new Error(error.message);
    revalidatePath('/', 'layout');
    return { ok: true, message: "Request sent. An Admin or the plant's Plant Head will approve it." };
  } catch (e) { return toError(e); }
}

/**
 * An Admin, or a Plant Head for their own plant, approves or rejects a plant
 * access request. Only an Admin can also set the user's role.
 */
export async function decidePlantAccess(
  requestId: string, approve: boolean, role?: string,
): Promise<ActionResult> {
  try {
    const { supabase, profile } = await me();
    if (profile.role !== 'admin' && profile.role !== 'plant_head') {
      return { ok: false, error: 'Only an Admin or a Plant Head can decide plant access.' };
    }
    // The database only lets a Plant Head decide requests for plants they hold.
    const { data: req, error } = await supabase.from('plant_access_requests')
      .update({ status: approve ? 'approved' : 'rejected' })
      .eq('id', requestId).eq('status', 'pending')
      .select('user_id').maybeSingle();
    if (error) throw new Error(error.message);
    if (!req) return { ok: false, error: 'This request was already decided, or is for a plant you do not manage.' };
    if (approve && role && profile.role === 'admin') {
      const { error: e2 } = await supabase.from('profiles').update({ role }).eq('id', req.user_id);
      if (e2) throw new Error(e2.message);
    }
    revalidatePath('/admin/users');
    return { ok: true, message: approve ? 'Access granted.' : 'Request rejected.' };
  } catch (e) { return toError(e); }
}

/**
 * A Plant Head or Admin adds an item missing from the dropdown, into the
 * category already picked. The database (add_item) checks the role, keeps the
 * category, and returns the existing item instead of making a duplicate.
 */
export async function addItem(
  categoryId: string, name: string,
): Promise<{ ok: true; item: Item } | { ok: false; error: string }> {
  try {
    const { supabase, profile } = await me();
    if (profile.role !== 'plant_head' && profile.role !== 'admin') {
      return { ok: false, error: 'Only a Plant Head or an Admin can add a new item.' };
    }
    const { data: id, error } = await supabase.rpc('add_item', { p_category: categoryId, p_name: name });
    if (error) return { ok: false, error: error.message };
    const { data: item, error: readErr } = await supabase
      .from('items').select('*, categories(*)').eq('id', id as string).single();
    if (readErr || !item) return { ok: false, error: readErr?.message ?? 'Item added, but could not be read back.' };
    revalidatePath('/credit'); revalidatePath('/debit');
    return { ok: true, item: item as Item };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Admin categorises an item sitting in the awaiting queue. */
export async function categoriseItem(
  itemId: string, categoryId: string,
): Promise<ActionResult> {
  try {
    const { supabase, profile } = await me();
    if (profile.role !== 'admin') {
      return { ok: false, error: 'Only an Admin can categorise items.' };
    }
    const { error } = await supabase.from('items')
      .update({ category_id: categoryId, approved_by: profile.id })
      .eq('id', itemId);
    if (error) throw new Error(error.message);
    revalidatePath('/admin/items');
    return { ok: true, message: 'Item categorised and now usable.' };
  } catch (e) { return toError(e); }
}


/**
 * Rule 6 says an approved transaction cannot be edited. The way to correct one
 * is a reversal: an equal and opposite entry, linked both ways, which leaves the
 * original and the correction both visible in the ledger.
 */
export async function reverseTransaction(
  transactionId: string, reason: string,
): Promise<ActionResult> {
  try {
    const { supabase, profile } = await me();
    if (profile.role !== 'plant_head' && profile.role !== 'admin') {
      return { ok: false, error: 'Only a Plant Head or an Admin can post a reversal.' };
    }
    if (reason.trim().length < 20) {
      return { ok: false, error: 'Say why the entry is being reversed (at least 20 characters).', field: 'reason' };
    }

    const { data: original, error: readErr } = await supabase
      .from('transactions').select('*').eq('id', transactionId).single();
    if (readErr || !original) return { ok: false, error: 'Entry not found.' };
    if (original.status !== 'approved') {
      return { ok: false, error: 'Only an approved entry needs a reversal — edit the draft instead.' };
    }
    if (original.reversed_by_txn_id) {
      return { ok: false, error: 'This entry has already been reversed.' };
    }

    const { data: reversal, error } = await supabase.from('transactions').insert({
      plant_id: original.plant_id,
      ledger_side: original.ledger_side === 'credit' ? 'debit' : 'credit',
      txn_date: new Date().toISOString().slice(0, 10),
      item_id: original.item_id,
      category_id: original.category_id,
      amount: original.amount,
      purchase_for: original.ledger_side === 'credit' ? null : `Reversal: ${reason}`,
      payment_mode: original.payment_mode,
      payment_status: original.payment_status,
      vehicle_details: original.vehicle_details,
      buyer_party: original.buyer_party,
      status: 'draft',
      created_by: profile.id,
      legacy: original.legacy,
      reverses_txn_id: original.id,
      notes: `Reverses ${original.id}. ${reason}`,
    }).select('id').single();
    if (error) throw new Error(error.message);

    await supabase.from('transactions')
      .update({ reversed_by_txn_id: reversal.id }).eq('id', original.id);

    revalidatePath('/dashboard'); revalidatePath('/approvals');
    return {
      ok: true, id: reversal.id,
      message: 'Reversal drafted. Attach the proof and submit it for approval like any other entry.',
    };
  } catch (e) { return toError(e); }
}

/** Admin changes a setting — tolerance bands, thresholds, the override cap. */
export async function updateSetting(key: string, value: unknown): Promise<ActionResult> {
  try {
    const { supabase, profile } = await me();
    if (profile.role !== 'admin') {
      return { ok: false, error: 'Only an Admin can change settings.' };
    }
    const { error } = await supabase.from('app_settings')
      .update({ value, updated_by: profile.id, updated_at: new Date().toISOString() })
      .eq('key', key);
    if (error) throw new Error(error.message);
    revalidatePath('/admin/items');
    return { ok: true, message: 'Setting saved. It applies immediately — no deploy needed.' };
  } catch (e) { return toError(e); }
}

/** Admin changes a category's cash threshold. */
export async function updateThreshold(
  categoryId: string, thresholdInr: number,
): Promise<ActionResult> {
  try {
    const { supabase, profile } = await me();
    if (profile.role !== 'admin') {
      return { ok: false, error: 'Only an Admin can change thresholds.' };
    }
    const { error } = await supabase.from('category_thresholds')
      .update({ threshold_inr: thresholdInr, updated_by: profile.id, updated_at: new Date().toISOString() })
      .eq('category_id', categoryId);
    if (error) throw new Error(error.message);
    revalidatePath('/admin/items');
    return { ok: true, message: 'Threshold saved.' };
  } catch (e) { return toError(e); }
}

/** Ends the session on this device and goes back to the sign-in page. */
export async function signOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  const { redirect } = await import('next/navigation');
  redirect('/login');
}

/** Admin: make the Google Sheet fetch the latest entries now, instead of within the hour. */
export async function syncSheetNow(): Promise<ActionResult> {
  try {
    const { profile } = await me();
    if (profile.role !== 'admin') return { ok: false, error: 'Only an Admin can sync the Google Sheet.' };
  } catch (e) { return toError(e); }
  const r = await syncLedgerToSheet();
  return r.ok
    ? { ok: true, message: `Google Sheet refreshing: ${r.rows} entries across ${r.plants} plant tabs. Give it a few seconds, then reload the sheet.` }
    : { ok: false, error: r.error, notice: r.notConfigured };
}
