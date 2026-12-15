export type LedgerSide = 'credit' | 'debit';
export type PaymentRule = 'CASH_ALLOWED' | 'PO_IF_ASSET' | 'PO_REQUIRED' | 'INCOME';
export type TxnStatus = 'draft' | 'submitted' | 'approved' | 'rejected';
export type PaymentMode = 'cash' | 'upi' | 'card' | 'credit' | 'cheque';
export type UserRole = 'admin' | 'plant_head' | 'data_entry' | 'viewer';
export type UserStatus = 'pending' | 'active' | 'suspended' | 'rejected';

export interface Plant { id: string; code: string; name: string; is_active: boolean }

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
}

export interface Transaction {
  id: string; plant_id: string; ledger_side: LedgerSide; txn_date: string;
  item_id: string; category_id: string;
  quantity: number | null; rate: number | null; amount: number;
  purchase_for: string | null; payment_mode: PaymentMode | null;
  vendor_name: string | null; buyer_party: string | null;
  status: TxnStatus; created_by: string; approved_by: string | null;
  approved_at: string | null; rejection_reason: string | null;
  po_override: boolean; po_override_reason: string | null;
  legacy: boolean; notes: string | null; created_at: string;
  items?: Item; categories?: Category; invoices?: Invoice[]; plants?: Plant;
}

export interface PlantBalance {
  plant_id: string; code: string; name: string;
  total_credit: number; total_debit: number; balance: number; pending_amount: number;
}

/** OCR tolerance bands, FR-4. */
export type AmountCheck = 'match' | 'warn' | 'block';

export function checkAmount(
  typed: number, ocr: number | null,
  toleranceAbs = 1, tolerancePct = 0.5,
): { verdict: AmountCheck; variance: number } {
  if (ocr == null) return { verdict: 'warn', variance: 0 };
  const variance = Number((ocr - typed).toFixed(2));
  const allowed = Math.max(toleranceAbs, (typed * tolerancePct) / 100);
  const absVar = Math.abs(variance);
  if (absVar <= allowed) return { verdict: 'match', variance };
  if (absVar <= typed * 0.05) return { verdict: 'warn', variance };
  return { verdict: 'block', variance };
}

export const INR = new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', maximumFractionDigits: 2,
});
