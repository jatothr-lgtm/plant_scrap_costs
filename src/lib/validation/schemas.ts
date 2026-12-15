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

/** FR-5.1: an override is only valid with a substantive reason. */
export const overrideSchema = z.object({
  transaction_id: z.string().uuid(),
  reason: z.string().trim().min(20, 'Give a reason of at least 20 characters'),
});

export const registerSchema = z.object({
  full_name: z.string().trim().min(2, 'Enter your full name'),
  email: z.string().email('Enter a valid email address'),
  phone: z.string().trim().regex(/^\d{10}$/, 'Enter a 10 digit phone number'),
  password: z.string().min(8, 'Use at least 8 characters'),
  requested_plant_code: z.string().min(1, 'Choose the plant you work at'),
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
