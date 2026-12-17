// Per-user data behind auth: never prerender this route.

import { createClient } from '@/lib/supabase/server';
import { Alert, Badge, Card, CardBody, CardHeader } from '@/components/ui';
import { INR } from '@/lib/types';

export default async function OverridesPage() {
  const supabase = await createClient();
  const { data } = await supabase
    .from('transactions')
    .select('id, txn_date, amount, po_override_reason, po_override_at, items(canonical_name), categories(name), plants(name)')
    .eq('po_override', true)
    .order('po_override_at', { ascending: false });

  const rows = data ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Purchase Order overrides</h1>
        <p className="mt-1 text-sm text-neutral-500">
          Every time the PO rule was bypassed. A rising count in one category means the category rule
          or its threshold needs fixing — not that the control should be relaxed.
        </p>
      </div>

      <Card>
        <CardHeader>
          <h2 className="font-semibold">{rows.length} override{rows.length === 1 ? '' : 's'} recorded</h2>
        </CardHeader>
        <CardBody>
          {!rows.length
            ? <Alert tone="green">No overrides. Assets and spare parts are all going through Purchase Orders.</Alert>
            : <ul className="space-y-3">
                {rows.map((t) => {
                  const item = Array.isArray(t.items) ? t.items[0] : t.items;
                  const cat = Array.isArray(t.categories) ? t.categories[0] : t.categories;
                  const plant = Array.isArray(t.plants) ? t.plants[0] : t.plants;
                  return (
                    <li key={t.id} className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/30">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong>{item?.canonical_name}</strong>
                        <Badge tone="amber">{cat?.name}</Badge>
                        <span className="ml-auto font-semibold">{INR.format(Number(t.amount))}</span>
                      </div>
                      <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">
                        {plant?.name} · {t.txn_date}
                      </p>
                      <p className="mt-1.5">{t.po_override_reason}</p>
                    </li>
                  );
                })}
              </ul>}
        </CardBody>
      </Card>
    </div>
  );
}
export const instant = false;
