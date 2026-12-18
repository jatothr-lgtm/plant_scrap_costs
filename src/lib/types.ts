export type LedgerSide = 'credit' | 'debit';
export type PaymentRule = 'CASH_ALLOWED' | 'PO_IF_ASSET' | 'PO_REQUIRED' | 'INCOME';
export type TxnStatus = 'draft' | 'submitted' | 'approved' | 'rejected';
export type PaymentMode = 'cash' | 'upi' | 'card' | 'credit' | 'cheque';
export type UserRole = 'admin' | 'plant_head' | 'data_entry' | 'viewer';
export type UserStatus = 'pending' | 'active' | 'suspended' | 'rejected';

export interface Plant { id: string; code: string; name: string; is_active: boolean }

/** Where the signed-in user stands with a plant. */
export type PlantAccessState = 'granted' | 'pending' | 'rejected' | 'none';
export type PlantAccessMap = Record<string, PlantAccessState>;

export interface Profile {
  id: string; full_name: string; email: string; phone: string | null;
  role: UserRole; status: UserStatus; requested_plant_code: string | null;
  approved_by: string | null; approved_at: string | null; created_at: string;
}

export interface Category {
  id: string; name: string; ledger_side: LedgerSide;
  payment_rule: PaymentRule; erp_item_group: string | null; is_active: boolean;
}

export interface Item {
  id: string; category_id: string; canonical_name: string;
  ledger_side: LedgerSide; uom: string | null; is_active: boolean;
  approved_by: string | null;
  categories?: Category;
}

export interface Invoice {
  id: string; transaction_id: string; storage_path: string; image_hash: string;
  ocr_status: 'pending' | 'done' | 'failed' | 'low_confidence';
  ocr_verified: boolean; ocr_confidence: number | null;
  vendor_name: string | null; vendor_gstin: string | null;
  invoice_number: string | null; invoice_date: string | null;
  taxable_value: number | null; cgst: number | null; sgst: number | null;
  igst: number | null; grand_total: number | null;
  amount_matches: boolean | null; amount_variance: number | null;
  captured_at: string | null; gps_lat: number | null; gps_lng: number | null;
}

export interface Transaction {
  id: string; plant_id: string; ledger_side: LedgerSide; txn_date: string;
  item_id: string; category_id: string;
  quantity: number | null; rate: number | null; amount: number;
  purchase_for: string | null; payment_mode: PaymentMode | null;
  payment_status: 'paid' | 'unpaid'; vehicle_details: string | null;
  vendor_name: string | null; buyer_party: string | null;
  status: TxnStatus; created_by: string; approved_by: string | null;
  approved_at: string | null; rejection_reason: string | null;
  po_override: boolean; po_override_reason: string | null;
  legacy: boolean; notes: string | null; created_at: string;
  bill_id: string | null;
  items?: Item; categories?: Category; invoices?: Invoice[]; plants?: Plant;
}

export interface PlantBalance {
  plant_id: string; code: string; name: string;
  total_credit: number; total_debit: number; balance: number; pending_amount: number;
}

/**
 * The OCR cross-check (section 7). Bands, not equality: real invoices carry
 * round-off and OCR misreads digits, and a rule that false-blocks constantly
 * teaches users to type whatever the OCR said, which inverts the control.
 *
 * The bands come from app_settings so Finance can tune them without a deploy.
 * The same arithmetic is in the database trigger, which is the actual control;
 * this copy only lets the form say so before the round trip.
 */
export type AmountCheck = 'match' | 'warn' | 'block';

export interface ToleranceBands {
  accept_abs: number;
  accept_pct: number;
  warn_pct: number;
}

export function checkAmount(
  typed: number,
  ocr: number | null,
  bands: ToleranceBands = { accept_abs: 1, accept_pct: 0.5, warn_pct: 5 },
): { verdict: AmountCheck; variance: number } {
  if (ocr == null) return { verdict: 'warn', variance: 0 };
  const variance = Number((ocr - typed).toFixed(2));
  const absVar = Math.abs(variance);
  const allowed = Math.max(bands.accept_abs, (ocr * bands.accept_pct) / 100);
  if (absVar <= allowed) return { verdict: 'match', variance };
  if (absVar <= (ocr * bands.warn_pct) / 100) return { verdict: 'warn', variance };
  return { verdict: 'block', variance };
}

export const INR = new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', maximumFractionDigits: 2,
});
