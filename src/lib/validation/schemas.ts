import { z } from 'zod';

const money = z.coerce.number().positive('Amount must be greater than zero').max(99_999_999);

export const creditSchema = z.object({
  plant_id: z.string().uuid(),
  txn_date: z.string().min(1, 'Date is required'),
  item_id: z.string().uuid('Select an item from the list'),
  quantity: z.coerce.number().positive().optional(),
  rate: z.coerce.number().positive().optional(),
  amount: money,
  buyer_party: z.string().trim().max(200).optional(),
  payment_mode: z.enum(['cash', 'upi', 'card', 'credit', 'cheque']).default('cash'),
  notes: z.string().trim().max(1000).optional(),
});

export const debitSchema = z.object({
  plant_id: z.string().uuid(),
  txn_date: z.string().min(1, 'Date is required'),
  item_id: z.string().uuid('Select an item from the list'),
  quantity: z.coerce.number().positive().optional(),
  amount: money,
  // FR-2: both are hard-required, the two fields the spreadsheet never filled in
  purchase_for: z.string().trim().min(3, 'Say what this was purchased for'),
  vendor_name: z.string().trim().max(200).optional(),
  payment_mode: z.enum(['cash', 'upi', 'card', 'credit', 'cheque']).default('cash'),
  notes: z.string().trim().max(1000).optional(),
});

/**
 * One bill: the header the invoice proves (plant, date, party, mode) and one
 * or more lines, each its own item from the master — categories may differ.
 */
const line = z.object({
  id: z.string().uuid(),
  item_id: z.string().uuid('Select an item for every line'),
  quantity: z.coerce.number().positive().optional(),
  rate: z.coerce.number().positive().optional(),
  amount: money,
});
const header = {
  plant_id: z.string().uuid(),
  txn_date: z.string().min(1, 'Date is required'),
  // Blank is allowed: an unpaid entry may not have a mode yet.
  payment_mode: z.enum(['cash', 'upi', 'card', 'credit', 'cheque']).nullish(),
  // Payloads saved offline before this field existed have none: they were paid.
  payment_status: z.enum(['paid', 'unpaid']).default('paid'),
  vehicle_details: z.string().trim().max(200, 'Vehicle details: at most 200 characters').optional(),
  notes: z.string().trim().max(1000).optional(),
  lines: z.array(line).min(1, 'Add at least one item').max(25, 'At most 25 items on one bill'),
};

/**
 * Payment status and mode together: paid with no mode means cash (as before),
 * credit always means unpaid, and unpaid with no mode stays blank.
 */
function settlePayment<T extends { payment_mode?: string | null; payment_status: 'paid' | 'unpaid'; vehicle_details?: string }>(v: T) {
  const status = v.payment_mode === 'credit' ? 'unpaid' as const : v.payment_status;
  const mode = v.payment_mode ?? (status === 'paid' ? 'cash' as const : null);
  return { ...v, payment_status: status, payment_mode: mode, vehicle_details: v.vehicle_details || undefined };
}

export const creditBillSchema = z.object({
  ...header,
  buyer_party: z.string().trim().max(200).optional(),
}).transform(settlePayment);
export const debitBillSchema = z.object({
  ...header,
  purchase_for: z.string().trim().min(3, 'Say what this was purchased for'),
  vendor_name: z.string().trim().max(200).optional(),
}).transform(settlePayment);

/** FR-5.1: an override is only valid with a substantive reason. */
export const overrideSchema = z.object({
  transaction_id: z.string().uuid(),
  reason: z.string().trim().min(20, 'Give a reason of at least 20 characters'),
});

export const registerSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(8, 'Use at least 8 characters'),
});

export const approveSchema = z.object({
  transaction_id: z.string().uuid(),
  decision: z.enum(['approved', 'rejected']),
  rejection_reason: z.string().trim().max(500).optional(),
}).refine(
  (v) => v.decision !== 'rejected' || (v.rejection_reason?.length ?? 0) >= 5,
  { message: 'A rejection needs a reason', path: ['rejection_reason'] },
);

export type CreditInput = z.infer<typeof creditSchema>;
export type DebitInput = z.infer<typeof debitSchema>;
