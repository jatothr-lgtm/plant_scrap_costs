// Per-user data behind auth: never prerender this route.

import { createClient } from '@/lib/supabase/server';
import Link from 'next/link';
import { ArrowDownLeft, ArrowUpRight, IndianRupee, Plus, Scale, Wallet } from 'lucide-react';
import { Card, CardBody, CardHeader, Badge, PageHeader, Stat } from '@/components/ui';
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
    <div className="space-y-5 sm:space-y-6">
      <PageHeader
        title="Dashboard"
        description="Each plant holds its own scrap cash. The combined figure is for reporting only."
        action={
          <div className="hidden gap-2 sm:flex">
            <Link href="/credit" className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-700 px-4 text-sm font-semibold text-white shadow-xs hover:bg-brand-800">
              <Plus className="h-4 w-4" /> Scrap sale
            </Link>
            <Link href="/debit" className="inline-flex h-10 items-center gap-2 rounded-lg border border-neutral-300 bg-white px-4 text-sm font-semibold shadow-xs hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900">
              <Plus className="h-4 w-4" /> Expense
            </Link>
          </div>
        }
      />

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
        <Stat label="Scrap income" value={formatINR(totals.credit)} tone="green" icon={<IndianRupee className="h-4 w-4" />} />
        <Stat label="Spent" value={formatINR(totals.debit)} tone="red" icon={<Wallet className="h-4 w-4" />} />
        <div className="col-span-2 lg:col-span-1">
          <Stat label="Combined balance" value={formatINR(totals.balance)} hint="Reporting only — no plant spends from this" icon={<Scale className="h-4 w-4" />} />
        </div>
      </div>

      <Card>
        <CardHeader>
          <h2 className="font-semibold">Plants</h2>
          <p className="mt-0.5 text-sm text-neutral-500">
            Tap a plant to start. The first time you pick one that isn&apos;t yours, the Admin is asked to approve it.
          </p>
        </CardHeader>
        <CardBody><PlantTiles plants={plants} access={access} /></CardBody>
      </Card>

      <Card>
        <CardHeader><h2 className="font-semibold">Balance by plant</h2></CardHeader>
        {/* Phones: one row per plant, balance on the right. */}
        <ul className="divide-y divide-neutral-100 sm:hidden dark:divide-neutral-900">
          {rows.map((r) => (
            <li key={r.plant_id} className="px-4 py-3">
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-medium">{r.name}</span>
                <span className="tabular font-semibold">{formatINR(r.balance)}</span>
              </div>
              <div className="tabular mt-1 flex gap-3 text-xs text-neutral-500">
                <span className="text-brand-700 dark:text-brand-200">+{formatINR(r.total_credit)}</span>
                <span className="text-red-600 dark:text-red-400">−{formatINR(r.total_debit)}</span>
                {Number(r.pending_amount) > 0 && <span className="ml-auto">{formatINR(r.pending_amount)} pending</span>}
              </div>
            </li>
          ))}
          {!rows.length && <li className="px-4 py-8 text-center text-sm text-neutral-500">No plant approved for you yet. Tap a plant above to request it.</li>}
        </ul>
        <div className="hidden overflow-x-auto sm:block">
          <table className="tabular w-full text-sm">
            <thead className="bg-neutral-50/70 text-left text-xs uppercase tracking-wide text-neutral-500 dark:bg-neutral-900/50">
              <tr>
                <th className="px-6 py-2.5 font-medium">Plant</th>
                <th className="px-6 py-2.5 text-right font-medium">Income</th>
                <th className="px-6 py-2.5 text-right font-medium">Spent</th>
                <th className="px-6 py-2.5 text-right font-medium">Balance</th>
                <th className="px-6 py-2.5 text-right font-medium">Awaiting approval</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.plant_id} className="border-t border-neutral-100 hover:bg-neutral-50/60 dark:border-neutral-900 dark:hover:bg-neutral-900/40">
                  <td className="px-6 py-3 font-medium">{r.name}</td>
                  <td className="px-6 py-3 text-right text-brand-700 dark:text-brand-200">{formatINR(r.total_credit)}</td>
                  <td className="px-6 py-3 text-right text-red-600 dark:text-red-400">{formatINR(r.total_debit)}</td>
                  <td className="px-6 py-3 text-right font-semibold">{formatINR(r.balance)}</td>
                  <td className="px-6 py-3 text-right text-neutral-500">
                    {Number(r.pending_amount) > 0 ? formatINR(r.pending_amount) : '—'}
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr><td colSpan={5} className="px-6 py-8 text-center text-neutral-500">
                  No plant approved for you yet. Tap a plant above to request it.
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <CardHeader>
          <h2 className="font-semibold">Month by month</h2>
          <p className="mt-0.5 text-sm text-neutral-500">
            Approved money in and out, per plant. Credit purchases are excluded until they are paid.
          </p>
        </CardHeader>
        <CardBody className="overflow-x-auto p-0">
          <table className="tabular w-full min-w-[32rem] text-sm">
            <thead className="bg-neutral-50/70 text-left text-xs uppercase tracking-wide text-neutral-500 dark:bg-neutral-900/50">
              <tr>
                <th className="px-4 py-2.5 sm:px-6 font-medium">Plant</th>
                <th className="px-4 py-2.5 sm:px-6 font-medium">Month</th>
                <th className="px-4 py-2.5 sm:px-6 text-right font-medium">In</th>
                <th className="px-4 py-2.5 sm:px-6 text-right font-medium">Out</th>
                <th className="px-4 py-2.5 sm:px-6 text-right font-medium">Net</th>
              </tr>
            </thead>
            <tbody>
              {(flows ?? []).map((f) => (
                <tr key={`${f.plant_code}-${f.month}`} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                  <td className="px-4 py-2.5 sm:px-6 font-medium">{f.plant_code}</td>
                  <td className="px-4 py-2.5 sm:px-6">{formatMonth(f.month)}</td>
                  <td className="px-4 py-2.5 sm:px-6 text-right text-brand-700 dark:text-brand-200">{formatINR(f.money_in)}</td>
                  <td className="px-4 py-2.5 sm:px-6 text-right text-red-600 dark:text-red-400">{formatINR(f.money_out)}</td>
                  <td className="px-4 py-2.5 sm:px-6 text-right font-semibold">
                    {formatINR(Number(f.money_in) - Number(f.money_out))}
                  </td>
                </tr>
              ))}
              {!flows?.length && (
                <tr><td colSpan={5} className="px-4 py-8 text-center text-neutral-500">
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
                <li key={t.id} className="flex items-center gap-3 px-4 py-3 text-sm sm:px-6">
                  <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${t.ledger_side === 'credit'
                    ? 'bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-200'
                    : 'bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-400'}`}>
                    {t.ledger_side === 'credit' ? <ArrowDownLeft className="h-4 w-4" /> : <ArrowUpRight className="h-4 w-4" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{item?.canonical_name ?? '—'}</p>
                    <p className="truncate text-xs text-neutral-500">
                      {plant?.name} · {formatDate(t.txn_date)}{t.purchase_for ? ` · ${t.purchase_for}` : ''}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className={`tabular font-semibold ${t.ledger_side === 'credit' ? 'text-brand-700 dark:text-brand-200' : ''}`}>
                      {t.ledger_side === 'credit' ? '+' : '−'}{formatINR(t.amount)}
                    </p>
                    <Badge tone={t.status === 'approved' ? 'green' : t.status === 'submitted' ? 'amber' : t.status === 'rejected' ? 'red' : 'neutral'}>
                      {t.status}
                    </Badge>
                  </div>
                </li>
              );
            })}
            {!recent?.length && (
              <li className="px-4 py-8 text-center text-sm text-neutral-500">Nothing recorded yet.</li>
            )}
          </ul>
        </CardBody>
      </Card>
    </div>
  );
}
export const instant = false;
