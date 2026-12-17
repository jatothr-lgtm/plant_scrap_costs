// Per-user data behind auth: never prerender this route.

import { createClient } from '@/lib/supabase/server';
import { Alert, Badge, Card, CardBody, CardHeader } from '@/components/ui';
import type { Item } from '@/lib/types';

export default async function AdminItemsPage() {
  const supabase = await createClient();
  const { data: awaiting } = await supabase
    .from('items').select('*, categories(*)').is('approved_by', null).order('created_at');
  const { data: counts } = await supabase
    .from('categories').select('id, name, ledger_side, payment_rule, erp_item_group').order('name');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Item master</h1>
        <p className="mt-1 text-sm text-neutral-500">
          Users choose from this list only. Anything new waits here until you give it a category.
        </p>
      </div>

      <Card>
        <CardHeader><h2 className="font-semibold">Awaiting categorisation</h2></CardHeader>
        <CardBody>
          {(awaiting ?? []).length === 0
            ? <Alert tone="green">Nothing waiting. Every item in use has a category.</Alert>
            : <ul className="space-y-2 text-sm">
                {(awaiting as Item[]).map((i) => (
                  <li key={i.id} className="flex items-center justify-between rounded-lg border border-neutral-200 px-3 py-2 dark:border-neutral-800">
                    <span>{i.canonical_name}</span>
                    <Badge tone="amber">needs a category</Badge>
                  </li>
                ))}
              </ul>}
        </CardBody>
      </Card>

      <Card>
        <CardHeader><h2 className="font-semibold">Categories and spend rules</h2></CardHeader>
        <CardBody className="overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead className="border-b border-neutral-200 text-left text-neutral-500 dark:border-neutral-800">
              <tr>
                <th className="px-5 py-2.5 font-medium">Category</th>
                <th className="px-5 py-2.5 font-medium">Side</th>
                <th className="px-5 py-2.5 font-medium">Rule</th>
                <th className="px-5 py-2.5 font-medium">ERP group</th>
              </tr>
            </thead>
            <tbody>
              {(counts ?? []).map((c) => (
                <tr key={c.id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                  <td className="px-5 py-2.5 font-medium">{c.name}</td>
                  <td className="px-5 py-2.5">{c.ledger_side}</td>
                  <td className="px-5 py-2.5">
                    <Badge tone={c.payment_rule === 'PO_REQUIRED' ? 'red'
                      : c.payment_rule === 'PO_IF_ASSET' ? 'amber'
                      : c.payment_rule === 'INCOME' ? 'blue' : 'green'}>
                      {c.payment_rule.replace(/_/g, ' ')}
                    </Badge>
                  </td>
                  <td className="px-5 py-2.5 text-neutral-500">{c.erp_item_group ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardBody>
      </Card>
    </div>
  );
}
export const instant = false;
