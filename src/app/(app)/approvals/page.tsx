// Per-user data behind auth: never prerender this route.

import { createClient } from '@/lib/supabase/server';
import { ApprovalList } from '@/components/approval-list';
import type { Transaction } from '@/lib/types';
import { loadSettings } from '@/lib/settings';

export default async function ApprovalsPage() {
  const supabase = await createClient();
  const settings = await loadSettings();
  const { data } = await supabase
    .from('transactions')
    .select(`*, items(canonical_name), categories(name, payment_rule, erp_item_group),
             plants(name), invoices(*)`)
    .eq('status', 'submitted')
    .order('created_at', { ascending: true });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Approvals</h1>
        <p className="mt-1 text-sm text-neutral-500">
          Submitted entries do not affect the cash balance until approved.
          Admins and Plant Heads can approve any entry, including their own.
        </p>
      </div>
      <ApprovalList rows={(data ?? []) as unknown as Transaction[]}
                    bands={settings.ocr_tolerance} />
    </div>
  );
}
export const instant = false;
