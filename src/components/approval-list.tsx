'use client';

import { useState, useTransition } from 'react';
import { Check, X } from 'lucide-react';
import { decideTransaction } from '@/lib/actions';
import { Alert, Badge, Button, Card, CardBody, Textarea } from '@/components/ui';
import { checkAmount, type ToleranceBands, type Transaction } from '@/lib/types';
import { formatINR, formatDate } from '@/lib/format';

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

  if (!rows.length) {
    return <Alert tone="green">Nothing waiting for approval.</Alert>;
  }

  return (
    <div className="space-y-4">
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

      {rows.map((t) => {
        const inv = t.invoices?.[0];
        const check = inv ? checkAmount(Number(t.amount), inv.grand_total, bands) : null;
        return (
          <Card key={t.id}>
            <CardBody className="space-y-3">
              <div className="flex flex-wrap items-start gap-3">
                <Badge tone={t.ledger_side === 'credit' ? 'green' : 'red'}>
                  {t.ledger_side === 'credit' ? 'SCRAP SALE' : 'EXPENSE'}
                </Badge>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{t.items?.canonical_name}</p>
                  <p className="text-xs text-neutral-500">
                    {t.plants?.name} · {formatDate(t.txn_date)} · {t.categories?.name}
                    {t.purchase_for ? ` · for ${t.purchase_for}` : ''}
                  </p>
                </div>
                <p className="text-lg font-semibold">{formatINR(t.amount)}</p>
              </div>

              {t.po_override && (
                <Alert tone="amber" title="Purchase Order rule was overridden">
                  {t.po_override_reason}
                </Alert>
              )}

              {!inv && !t.legacy && (
                <Alert tone="red">No invoice attached. This should not have been submittable.</Alert>
              )}

              {inv && (
                <div className="rounded-lg border border-neutral-200 p-3 text-sm dark:border-neutral-800">
                  <div className="flex flex-wrap gap-x-6 gap-y-1">
                    <span><span className="text-neutral-500">Invoice</span> {inv.invoice_number ?? '—'}</span>
                    <span><span className="text-neutral-500">Vendor</span> {inv.vendor_name ?? '—'}</span>
                    <span><span className="text-neutral-500">OCR total</span>{' '}
                      {formatINR(inv.grand_total)}</span>
                  </div>
                  {inv.ocr_status === 'failed' || inv.ocr_status === 'low_confidence' ? (
                    <p className="mt-2 text-amber-700 dark:text-amber-400">
                      Could not read this invoice automatically — the figures were typed by hand.
                      Check the image against the amount before approving.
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
                        <span>entered <strong>{formatINR(t.amount)}</strong></span>
                        <span>invoice reads <strong>{formatINR(inv.grand_total)}</strong></span>
                      </div>
                    </div>
                  ) : null}
                </div>
              )}

              {rejecting === t.id ? (
                <div className="space-y-2">
                  <Textarea rows={2} value={reason} placeholder="Why is this being rejected?"
                            onChange={(e) => setReason(e.target.value)} />
                  <div className="flex gap-2">
                    <Button variant="danger" disabled={pending || reason.trim().length < 5}
                            onClick={() => decide(t.id, 'rejected')}>Confirm rejection</Button>
                    <Button variant="ghost" onClick={() => setRejecting(null)}>Cancel</Button>
                  </div>
                </div>
              ) : (
                <div className="flex gap-2">
                  <Button disabled={pending} onClick={() => decide(t.id, 'approved')}>
                    <Check className="h-4 w-4" /> Approve
                  </Button>
                  <Button variant="ghost" disabled={pending} onClick={() => setRejecting(t.id)}>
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
