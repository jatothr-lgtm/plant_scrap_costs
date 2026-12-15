'use server';

import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import {
  creditSchema, debitSchema, overrideSchema, approveSchema,
} from '@/lib/validation/schemas';

export type ActionResult =
  | { ok: true; id?: string; message?: string }
  | { ok: false; error: string; field?: string; poBlocked?: boolean };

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
 * Step 1 of FR-3: create the DRAFT only.
 * The invoice cannot exist before the transaction it points at, so the entry is
 * never submitted here — the client attaches the image, then calls submitTransaction.
 */
export async function createDraft(
  side: 'credit' | 'debit',
  raw: Record<string, unknown>,
): Promise<ActionResult> {
  try {
    const { supabase, profile } = await me();
    const parsed = side === 'credit'
      ? creditSchema.safeParse(raw)
      : debitSchema.safeParse(raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return { ok: false, error: first.message, field: String(first.path[0]) };
    }
    const v = parsed.data;

    const { data, error } = await supabase
      .from('transactions')
      .insert({
        ...v,
        ledger_side: side,
        status: 'draft',
        created_by: profile.id,
        category_id: '00000000-0000-0000-0000-000000000000', // replaced by trg_sync_category
      })
      .select('id')
      .single();

    if (error) throw new Error(error.message);
    return { ok: true, id: data.id };
  } catch (e) { return toError(e); }
}

/**
 * Step 4 of FR-3. The database refuses this if no invoice is attached,
 * and the PO gate fires here too.
 */
export async function submitTransaction(
  transactionId: string,
  override?: { reason: string },
): Promise<ActionResult> {
  try {
    const { supabase, profile } = await me();

    const patch: Record<string, unknown> = { status: 'submitted' };

    if (override) {
      const parsed = overrideSchema.safeParse({
        transaction_id: transactionId, reason: override.reason,
      });
      if (!parsed.success) {
        return { ok: false, error: parsed.error.issues[0].message, field: 'reason' };
      }
      if (profile.role !== 'plant_head' && profile.role !== 'admin') {
        return {
          ok: false,
          error: 'Only a Plant Head or Admin can override the Purchase Order rule. Please escalate.',
        };
      }
      patch.po_override = true;
      patch.po_override_reason = parsed.data.reason;
      patch.po_override_by = profile.id;
      patch.po_override_at = new Date().toISOString();
    }

    const { error } = await supabase
      .from('transactions').update(patch).eq('id', transactionId);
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
    }).eq('id', transaction_id);

    if (error) {
      if (error.message.includes('approver_not_creator')) {
        return { ok: false, error: 'You cannot approve an entry you created yourself. Escalate to an Admin.' };
      }
      throw new Error(error.message);
    }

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
          error: 'This exact image is already attached to another entry. Capture the actual invoice for this expense.',
        };
      }
      if (error.message.includes('invoice_number')) {
        return {
          ok: false,
          error: 'This invoice number has already been recorded for this vendor. It may already have been paid.',
        };
      }
      throw new Error(error.message);
    }
    return { ok: true, id: data.id };
  } catch (e) { return toError(e); }
}

/** Admin approves a pending registration and assigns plants. */
export async function approveRegistration(
  userId: string, role: string, plantIds: string[],
): Promise<ActionResult> {
  try {
    const { supabase, profile } = await me();
    if (profile.role !== 'admin') {
      return { ok: false, error: 'Only an Admin can approve registrations.' };
    }
    const { error } = await supabase.from('profiles').update({
      status: 'active', role, approved_by: profile.id,
      approved_at: new Date().toISOString(),
    }).eq('id', userId);
    if (error) throw new Error(error.message);

    if (plantIds.length) {
      await supabase.from('user_plants').upsert(
        plantIds.map((plant_id) => ({ user_id: userId, plant_id })),
      );
    }
    revalidatePath('/admin/users');
    return { ok: true, message: 'Access granted.' };
  } catch (e) { return toError(e); }
}

export async function rejectRegistration(userId: string): Promise<ActionResult> {
  try {
    const { supabase, profile } = await me();
    if (profile.role !== 'admin') {
      return { ok: false, error: 'Only an Admin can reject registrations.' };
    }
    const { error } = await supabase.from('profiles')
      .update({ status: 'rejected', approved_by: profile.id, approved_at: new Date().toISOString() })
      .eq('id', userId);
    if (error) throw new Error(error.message);
    revalidatePath('/admin/users');
    return { ok: true, message: 'Registration rejected.' };
  } catch (e) { return toError(e); }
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
