// Per-user data behind auth: never prerender this route.

import { createClient } from '@/lib/supabase/server';
import { Card, CardBody, CardHeader, Badge } from '@/components/ui';
import { type PlantBalance } from '@/lib/types';
import { formatINR, formatDate, formatMonth } from '@/lib/format';
import { loadPlantAccess } from '@/lib/queries';
import { PlantTiles } from '@/components/plant-tiles';

export default async function DashboardPage() {
  const supabase = await createClient();
  const { plants, access } = await loadPlantAccess();

  const { data: balances } = await supabase
    .from('plant_balances').select('*').order('name');
  const { data: flows } = await supabase
    .from('plant_month_flows').select('*').order('month', { ascending: false }).limit(60);
  const { data: recent } = await supabase
    .from('transactions')
    .select('id, txn_date, ledger_side, amount, status, purchase_for, items(canonical_name), plants(name)')
    .order('created_at', { ascending: false }).limit(10);

  const rows = (balances ?? []) as PlantBalance[];
  const totals = rows.reduce(
    (a, r) => ({
      credit: a.credit + Number(r.total_credit),
      debit: a.debit + Number(r.total_debit),
      balance: a.balance + Number(r.balance),
    }), { credit: 0, debit: 0, balance: 0 });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <p className="mt-1 text-sm text-neutral-500">
          Each plant holds its own scrap cash pool. The consolidated figure is for reporting only —
          it is not a pool any plant can spend from.
        </p>
      </div>

      <Card>
        <CardHeader>
          <h2 className="font-semibold">Plants</h2>
          <p className="mt-0.5 text-sm text-neutral-500">
            Tap a plant to start. The first time you pick a plant that isn&apos;t yours, the Admin is
            asked to approve it.
          </p>
        </CardHeader>
        <CardBody><PlantTiles plants={plants} access={access} /></CardBody>
      </Card>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card><CardBody>
          <p className="text-sm text-neutral-500">Total scrap income</p>
          <p className="mt-1 text-2xl font-semibold text-green-700 dark:text-green-400">{formatINR(totals.credit)}</p>
        </CardBody></Card>
        <Card><CardBody>
          <p className="text-sm text-neutral-500">Total spent</p>
          <p className="mt-1 text-2xl font-semibold text-red-700 dark:text-red-400">{formatINR(totals.debit)}</p>
        </CardBody></Card>
        <Card><CardBody>
          <p className="text-sm text-neutral-500">Combined balance <span className="text-xs">(reporting only)</span></p>
          <p className="mt-1 text-2xl font-semibold">{formatINR(totals.balance)}</p>
        </CardBody></Card>
      </div>

      <Card>
        <CardHeader><h2 className="font-semibold">Balance by plant</h2></CardHeader>
        <CardBody className="overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead className="border-b border-neutral-200 text-left text-neutral-500 dark:border-neutral-800">
              <tr>
                <th className="px-5 py-2.5 font-medium">Plant</th>
                <th className="px-5 py-2.5 text-right font-medium">Income</th>
                <th className="px-5 py-2.5 text-right font-medium">Spent</th>
                <th className="px-5 py-2.5 text-right font-medium">Balance</th>
                <th className="px-5 py-2.5 text-right font-medium">Awaiting approval</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.plant_id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                  <td className="px-5 py-2.5 font-medium">{r.name}</td>
                  <td className="px-5 py-2.5 text-right">{formatINR(r.total_credit)}</td>
                  <td className="px-5 py-2.5 text-right">{formatINR(r.total_debit)}</td>
                  <td className="px-5 py-2.5 text-right font-semibold">{formatINR(r.balance)}</td>
                  <td className="px-5 py-2.5 text-right text-neutral-500">
                    {Number(r.pending_amount) > 0 ? formatINR(r.pending_amount) : '—'}
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr><td colSpan={5} className="px-5 py-8 text-center text-neutral-500">
                  No plant approved for you yet. Tap a plant above to request it.
                </td></tr>
              )}
            </tbody>
          </table>
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <h2 className="font-semibold">Month by month</h2>
          <p className="mt-0.5 text-sm text-neutral-500">
            Approved money in and out, per plant. Credit purchases are excluded until they are paid.
          </p>
        </CardHeader>
        <CardBody className="overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead className="border-b border-neutral-200 text-left text-neutral-500 dark:border-neutral-800">
              <tr>
                <th className="px-5 py-2.5 font-medium">Plant</th>
                <th className="px-5 py-2.5 font-medium">Month</th>
                <th className="px-5 py-2.5 text-right font-medium">In</th>
                <th className="px-5 py-2.5 text-right font-medium">Out</th>
                <th className="px-5 py-2.5 text-right font-medium">Net</th>
              </tr>
            </thead>
            <tbody>
              {(flows ?? []).map((f) => (
                <tr key={`${f.plant_code}-${f.month}`} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                  <td className="px-5 py-2.5 font-medium">{f.plant_code}</td>
                  <td className="px-5 py-2.5">{formatMonth(f.month)}</td>
                  <td className="px-5 py-2.5 text-right text-green-700 dark:text-green-400">{formatINR(f.money_in)}</td>
                  <td className="px-5 py-2.5 text-right text-red-700 dark:text-red-400">{formatINR(f.money_out)}</td>
                  <td className="px-5 py-2.5 text-right font-semibold">
                    {formatINR(Number(f.money_in) - Number(f.money_out))}
                  </td>
                </tr>
              ))}
              {!flows?.length && (
                <tr><td colSpan={5} className="px-5 py-8 text-center text-neutral-500">
                  Nothing approved yet.
                </td></tr>
              )}
            </tbody>
          </table>
        </CardBody>
      </Card>

      <Card>
        <CardHeader><h2 className="font-semibold">Recent entries</h2></CardHeader>
        <CardBody className="p-0">
          <ul className="divide-y divide-neutral-100 dark:divide-neutral-900">
            {(recent ?? []).map((t) => {
              const item = Array.isArray(t.items) ? t.items[0] : t.items;
              const plant = Array.isArray(t.plants) ? t.plants[0] : t.plants;
              return (
                <li key={t.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                  <Badge tone={t.ledger_side === 'credit' ? 'green' : 'red'}>
                    {t.ledger_side === 'credit' ? 'IN' : 'OUT'}
                  </Badge>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{item?.canonical_name ?? '—'}</p>
                    <p className="truncate text-xs text-neutral-500">
                      {plant?.name} · {formatDate(t.txn_date)}{t.purchase_for ? ` · ${t.purchase_for}` : ''}
                    </p>
                  </div>
                  <span className="font-medium">{formatINR(t.amount)}</span>
                  <Badge tone={t.status === 'approved' ? 'green' : t.status === 'submitted' ? 'amber' : 'neutral'}>
                    {t.status}
                  </Badge>
                </li>
              );
            })}
            {!recent?.length && (
              <li className="px-5 py-8 text-center text-sm text-neutral-500">Nothing recorded yet.</li>
            )}
          </ul>
        </CardBody>
      </Card>
    </div>
  );
}
export const instant = false;
