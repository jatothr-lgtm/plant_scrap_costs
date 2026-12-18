'use client';

import { useState, useTransition } from 'react';
import { Check, MapPin, X } from 'lucide-react';
import { decideTransaction } from '@/lib/actions';
import { Alert, Badge, Button, Card, CardBody, Textarea } from '@/components/ui';
import { checkAmount, type ToleranceBands, type Transaction } from '@/lib/types';
import { formatINR, formatDate } from '@/lib/format';
import { formatIstStamp, formatLatLng } from '@/lib/utils';

const PAY_MODE: Record<string, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', cheque: 'Cheque' };

/** Lines of one bill share an invoice and are decided together. */
function groupBills(rows: Transaction[]) {
  const bills = new Map<string, Transaction[]>();
  for (const r of rows) {
    const key = r.bill_id ?? r.id;
    bills.set(key, [...(bills.get(key) ?? []), r]);
  }
  return [...bills].map(([id, lines]) => {
    const lead = lines.find((l) => l.id === id) ?? lines[0];
    return { id, lead, lines, total: lines.reduce((s, l) => s + Number(l.amount), 0) };
  });
}

export function ApprovalList({ rows, bands }: { rows: Transaction[]; bands: ToleranceBands }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  function decide(id: string, decision: 'approved' | 'rejected') {
    start(async () => {
      const res = await decideTransaction({
        transaction_id: id, decision,
        rejection_reason: decision === 'rejected' ? reason : undefined,
      });
      setMsg(res.ok
        ? { tone: 'green', text: res.message ?? 'Done.' }
        : { tone: 'red', text: res.error });
      if (res.ok) { setRejecting(null); setReason(''); }
    });
  }

  const bills = groupBills(rows);
  if (!bills.length) {
    return <Alert tone="green">Nothing waiting for approval.</Alert>;
  }

  return (
    <div className="space-y-4">
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

      {bills.map(({ id, lead: t, lines, total }) => {
        const inv = t.invoices?.[0];
        const check = inv ? checkAmount(total, inv.grand_total, bands) : null;
        const overridden = lines.filter((l) => l.po_override);
        return (
          <Card key={id}>
            <CardBody className="space-y-3">
              <div className="flex flex-wrap items-start gap-3">
                <Badge tone={t.ledger_side === 'credit' ? 'green' : 'red'}>
                  {t.ledger_side === 'credit' ? 'Scrap sale' : 'Expense'}
                </Badge>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {lines.length === 1 ? t.items?.canonical_name : `${lines.length} items on one invoice`}
                  </p>
                  <p className="text-xs text-neutral-500">
                    {t.plants?.name} · {formatDate(t.txn_date)}
                    {t.purchase_for ? ` · for ${t.purchase_for}` : ''}
                    {t.buyer_party ? ` · to ${t.buyer_party}` : ''}
                    {t.vendor_name ? ` · from ${t.vendor_name}` : ''}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                    <Badge tone={t.payment_status === 'unpaid' ? 'amber' : 'green'}>
                      {t.payment_status === 'unpaid' ? 'Not paid' : 'Paid'}
                      {t.payment_mode && t.payment_mode !== 'credit' ? ` · ${PAY_MODE[t.payment_mode] ?? t.payment_mode}` : ''}
                    </Badge>
                    {t.vehicle_details && (
                      <span className="text-neutral-600 dark:text-neutral-300">
                        <span className="text-neutral-500">Vehicle</span> {t.vehicle_details}
                      </span>
                    )}
                  </div>
                </div>
                <p className="tabular text-lg font-semibold">{formatINR(total)}</p>
              </div>

              <ul className="divide-y divide-neutral-100 rounded-xl border border-neutral-200 text-sm dark:divide-neutral-900 dark:border-neutral-800">
                {lines.map((l) => (
                  <li key={l.id} className="flex items-center gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate">{l.items?.canonical_name}</p>
                      <p className="truncate text-xs text-neutral-500">
                        {l.categories?.name}
                        {l.quantity ? ` · ${l.quantity}${l.rate ? ` × ${formatINR(l.rate)}` : ''}` : ''}
                      </p>
                    </div>
                    {l.po_override && <Badge tone="amber">override</Badge>}
                    <span className="tabular font-medium">{formatINR(l.amount)}</span>
                  </li>
                ))}
              </ul>

              {overridden.length > 0 && (
                <Alert tone="amber" title="Purchase Order rule was overridden">
                  {overridden[0].po_override_reason}
                </Alert>
              )}

              {!inv && !t.legacy && (
                <Alert tone="red">No invoice attached. This should not have been submittable.</Alert>
              )}

              {inv && (
                <div className="rounded-xl border border-neutral-200 p-3 text-sm dark:border-neutral-800">
                  <div className="flex flex-wrap gap-x-6 gap-y-1">
                    <span><span className="text-neutral-500">Invoice</span> {inv.invoice_number ?? '—'}</span>
                    <span><span className="text-neutral-500">Vendor</span> {inv.vendor_name ?? '—'}</span>
                    <span><span className="text-neutral-500">OCR total</span>{' '}
                      {formatINR(inv.grand_total)}</span>
                    <a href={`/invoice/${inv.id}`} target="_blank" rel="noopener noreferrer"
                       className="font-medium text-brand-700 hover:underline dark:text-brand-300">View invoice</a>
                  </div>
                  {(inv.captured_at || inv.gps_lat != null) && (
                    <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-neutral-500">
                      <MapPin className="h-3 w-3" />
                      {inv.captured_at && <span>Captured {formatIstStamp(new Date(inv.captured_at).getTime())}</span>}
                      {inv.gps_lat != null && inv.gps_lng != null ? (
                        <a href={`https://www.google.com/maps?q=${inv.gps_lat},${inv.gps_lng}`}
                           target="_blank" rel="noopener noreferrer" className="hover:underline">
                          {formatLatLng(Number(inv.gps_lat), Number(inv.gps_lng))}
                        </a>
                      ) : <span>location not available</span>}
                    </p>
                  )}
                  {inv.ocr_status === 'failed' || inv.ocr_status === 'low_confidence' ? (
                    <p className="mt-2 text-amber-700 dark:text-amber-400">
                      Could not read this invoice automatically. Check the image against the total before approving.
                    </p>
                  ) : check && check.verdict !== 'match' ? (
                    <div className={check.verdict === 'block'
                      ? 'mt-2 font-medium text-red-700 dark:text-red-400'
                      : 'mt-2 text-amber-700 dark:text-amber-400'}>
                      <p>
                        The invoice total and the amount entered do not agree
                        (out by {formatINR(Math.abs(check.variance))}).
                      </p>
                      <div className="mt-1 flex gap-6 text-xs">
                        <span>entered <strong>{formatINR(total)}</strong></span>
                        <span>invoice reads <strong>{formatINR(inv.grand_total)}</strong></span>
                      </div>
                    </div>
                  ) : null}
                </div>
              )}

              {rejecting === id ? (
                <div className="space-y-2">
                  <Textarea rows={2} value={reason} placeholder="Why is this being rejected?"
                            onChange={(e) => setReason(e.target.value)} />
                  <div className="flex gap-2">
                    <Button variant="danger" disabled={pending || reason.trim().length < 5}
                            onClick={() => decide(id, 'rejected')}>Confirm rejection</Button>
                    <Button variant="ghost" onClick={() => setRejecting(null)}>Cancel</Button>
                  </div>
                </div>
              ) : (
                <div className="flex gap-2">
                  <Button disabled={pending} onClick={() => decide(id, 'approved')}>
                    <Check className="h-4 w-4" /> Approve{lines.length > 1 ? ` all ${lines.length}` : ''}
                  </Button>
                  <Button variant="ghost" disabled={pending} onClick={() => setRejecting(id)}>
                    <X className="h-4 w-4" /> Reject
                  </Button>
                </div>
              )}
            </CardBody>
          </Card>
        );
      })}
    </div>
  );
}
