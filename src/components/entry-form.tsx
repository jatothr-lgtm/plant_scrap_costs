'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, Lock, Send } from 'lucide-react';
import { createDraft, submitTransaction } from '@/lib/actions';
import { enqueue, isOnline, newId } from '@/lib/offline';
import { InvoiceCapture, type CapturedInvoice } from '@/components/invoice-capture';
import { PlantAccessGate } from '@/components/plant-access';
import { Alert, Button, Card, CardBody, CardHeader, Input, Label, Select, Textarea, Badge } from '@/components/ui';
import { INR, type Item, type LedgerSide, type Plant, type PaymentRule, type PlantAccessMap } from '@/lib/types';

const RULE_TONE: Record<PaymentRule, 'green' | 'amber' | 'red' | 'blue'> = {
  CASH_ALLOWED: 'green', PO_IF_ASSET: 'amber', PO_REQUIRED: 'red', INCOME: 'blue',
};

export function EntryForm({
  side, plants, access, items, canOverride, thresholds,
}: {
  side: LedgerSide;
  plants: Plant[];
  access: PlantAccessMap;
  items: Item[];
  canOverride: boolean;
  thresholds: Record<string, number>;
}) {
  // Start on a plant the user already holds, if any.
  const [plantId, setPlantId] = useState(
    () => plants.find((p) => access[p.id] === 'granted')?.id ?? plants[0]?.id ?? '');
  const [itemId, setItemId] = useState('');
  const [amount, setAmount] = useState('');
  const [quantity, setQuantity] = useState('');
  const [rate, setRate] = useState('');
  const [purchaseFor, setPurchaseFor] = useState('');
  const [buyerParty, setBuyerParty] = useState('');
  const [vendorName, setVendorName] = useState('');
  const [paymentMode, setPaymentMode] = useState('cash');
  const [txnDate, setTxnDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  const [categoryId, setCategoryId] = useState('');

  // The row's UUID is made here, on the device, so a retry after a dropped
  // connection writes the same row instead of a second expense (section 10).
  const [entryId, setEntryId] = useState(() => newId());
  const [draftId, setDraftId] = useState<string | null>(null);
  const [invoice, setInvoice] = useState<CapturedInvoice | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [showOverride, setShowOverride] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green' | 'amber'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const plant = plants.find((p) => p.id === plantId);
  const granted = access[plantId] === 'granted';
  const item = items.find((i) => i.id === itemId);
  const rule = item?.categories?.payment_rule;
  const threshold = item ? thresholds[item.category_id] ?? 5000 : 5000;

  // Categories that have at least one selectable item on this side.
  const categories = useMemo(() => {
    const seen = new Map<string, string>();
    for (const i of items) if (i.categories) seen.set(i.category_id, i.categories.name);
    return [...seen].map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [items]);
  const categoryItems = useMemo(
    () => items.filter((i) => i.category_id === categoryId), [items, categoryId]);

  // FR-5: decide the gate client-side for immediate feedback.
  // The database enforces it regardless, so this is guidance, not the control.
  const amt = Number(amount) || 0;
  const poBlocked =
    side === 'debit' &&
    (rule === 'PO_REQUIRED' || (rule === 'PO_IF_ASSET' && amt >= threshold));

  const autoAmount = side === 'credit' && quantity && rate
    ? (Number(quantity) * Number(rate)).toFixed(2) : null;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    setBusy(true);
    try {
      let id = draftId;
      if (!id) {
        const payload = buildPayload();
        if (!isOnline()) {
          // Nothing reaches the server yet: hold the whole entry on the device.
          setDraftId(entryId);
          setMsg({ tone: 'amber', text: 'No signal. The entry is saved on this phone — capture the invoice and it will be sent as soon as you are back online.' });
          return;
        }
        const res = await createDraft(side, payload, entryId);
        if (!res.ok) { setMsg({ tone: 'red', text: res.error }); return; }
        id = res.id!;
        setDraftId(id);
        setMsg({ tone: 'amber', text: 'Entry saved as a draft. Now capture the invoice to submit it.' });
        return;
      }

      if (!invoice) {
        setMsg({ tone: 'red', text: 'Attach the invoice image before submitting.' });
        return;
      }

      // Offline, or the image never made it up: queue the lot and let the
      // background sync replay it. The entry is not lost and not duplicated.
      if (!isOnline() || invoice.invoiceId === null) {
        await enqueue({
          id: entryId,
          side,
          plantCode: plant!.code,
          payload: buildPayload(),
          image: invoice.file,
          imageHash: invoice.hash,
          imageExt: invoice.ext,
        });
        setMsg({ tone: 'amber', text: 'Saved on this phone. It will be sent for approval as soon as there is signal.' });
        resetForm();
        return;
      }

      const res = await submitTransaction(
        id, showOverride && overrideReason ? { reason: overrideReason } : undefined,
      );
      if (!res.ok) {
        setMsg({ tone: 'red', text: res.error });
        return;
      }
      setMsg({ tone: 'green', text: 'Submitted for approval.' });
      resetForm();
    } finally { setBusy(false); }
  }

  function buildPayload(): Record<string, unknown> {
    const payload: Record<string, unknown> = {
      plant_id: plantId, txn_date: txnDate, item_id: itemId,
      amount: autoAmount ?? amount, payment_mode: paymentMode, notes: notes || undefined,
    };
    if (quantity) payload.quantity = quantity;
    if (side === 'credit') {
      if (rate) payload.rate = rate;
      if (buyerParty) payload.buyer_party = buyerParty;
    } else {
      payload.purchase_for = purchaseFor;
      if (vendorName) payload.vendor_name = vendorName;
    }
    return payload;
  }

  function resetForm() {
    setDraftId(null); setInvoice(null); setItemId(''); setCategoryId(''); setAmount('');
    setQuantity(''); setRate(''); setPurchaseFor(''); setBuyerParty('');
    setOverrideReason(''); setShowOverride(false);
    setEntryId(newId());
  }

  const plantPicker = (
    <div>
      <Label htmlFor="plant">Plant</Label>
      <Select id="plant" value={plantId} onChange={(e) => setPlantId(e.target.value)} disabled={!!draftId}>
        {plants.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}{access[p.id] === 'granted' ? '' : access[p.id] === 'pending' ? ' (awaiting approval)' : ' (no access)'}
          </option>
        ))}
      </Select>
    </div>
  );

  if (plant && !granted) {
    return (
      <Card>
        <CardBody className="space-y-4">
          {plantPicker}
          <PlantAccessGate key={plant.id} plant={plant} state={access[plant.id] ?? 'none'} />
        </CardBody>
      </Card>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <Card>
        <CardHeader>
          <h2 className="font-semibold">
            {side === 'credit' ? 'Record a scrap sale' : 'Record an expense'}
          </h2>
          <p className="mt-0.5 text-sm text-neutral-500">
            {side === 'credit'
              ? 'Money received for waste material or by-product sold from the plant.'
              : 'Money paid out of the scrap cash pool.'}
          </p>
        </CardHeader>
        <CardBody className="grid gap-4 sm:grid-cols-2">
          {plantPicker}
          <div>
            <Label htmlFor="date">Date</Label>
            <Input id="date" type="date" value={txnDate} max={new Date().toISOString().slice(0, 10)}
                   onChange={(e) => setTxnDate(e.target.value)} disabled={!!draftId} />
          </div>

          <div>
            <Label htmlFor="category">Category</Label>
            <Select id="category" value={categoryId} disabled={!!draftId}
                    onChange={(e) => { setCategoryId(e.target.value); setItemId(''); }}>
              <option value="">Select a category…</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </div>
          <div>
            <Label htmlFor="item">Item name</Label>
            <Select id="item" value={itemId} onChange={(e) => setItemId(e.target.value)}
                    disabled={!!draftId || !categoryId}>
              <option value="">{categoryId ? 'Select an item…' : 'Pick a category first'}</option>
              {categoryItems.map((i) => <option key={i.id} value={i.id}>{i.canonical_name}</option>)}
            </Select>
          </div>
          <p className="-mt-2 text-xs text-neutral-500 sm:col-span-2">
            Items come from the approved master. If something is missing, ask an Admin to add it.
          </p>

          {item && rule && (
            <div className="sm:col-span-2">
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 dark:border-neutral-800 dark:bg-neutral-900">
                <span className="text-sm text-neutral-600 dark:text-neutral-400">Category</span>
                <span className="text-sm font-medium">{item.categories?.name}</span>
                <Badge tone={RULE_TONE[rule]}>{rule.replace(/_/g, ' ')}</Badge>
                {item.categories?.erp_item_group && (
                  <Badge tone="neutral">{item.categories.erp_item_group}</Badge>
                )}
              </div>
            </div>
          )}

          {side === 'credit' ? (
            <>
              <div><Label htmlFor="qty">Quantity (kg)</Label>
                <Input id="qty" type="number" step="0.001" value={quantity}
                       onChange={(e) => setQuantity(e.target.value)} disabled={!!draftId} /></div>
              <div><Label htmlFor="rate">Rate per kg</Label>
                <Input id="rate" type="number" step="0.01" value={rate}
                       onChange={(e) => setRate(e.target.value)} disabled={!!draftId} /></div>
              <div className="sm:col-span-2">
                <Label htmlFor="buyer">Buyer / Party</Label>
                <Input id="buyer" placeholder="Who bought it" value={buyerParty}
                       onChange={(e) => setBuyerParty(e.target.value)} disabled={!!draftId} />
                <p className="mt-1.5 text-xs text-neutral-500">
                  If an employee bought the scrap, their name goes here — never in the item field.
                </p>
              </div>
            </>
          ) : (
            <>
              <div><Label htmlFor="qty">Quantity</Label>
                <Input id="qty" type="number" step="0.001" value={quantity}
                       onChange={(e) => setQuantity(e.target.value)} disabled={!!draftId} /></div>
              <div><Label htmlFor="vendor">Vendor</Label>
                <Input id="vendor" value={vendorName}
                       onChange={(e) => setVendorName(e.target.value)} disabled={!!draftId} /></div>
              <div className="sm:col-span-2">
                <Label htmlFor="pf">Purchase for <span className="text-red-600">*</span></Label>
                <Input id="pf" required placeholder="Which machine, area or purpose"
                       value={purchaseFor} onChange={(e) => setPurchaseFor(e.target.value)}
                       disabled={!!draftId} />
              </div>
            </>
          )}

          <div>
            <Label htmlFor="amount">Amount {side === 'debit' ? 'paid' : 'received'}</Label>
            <Input id="amount" type="number" step="0.01" required
                   value={autoAmount ?? amount}
                   onChange={(e) => setAmount(e.target.value)}
                   disabled={!!draftId || !!autoAmount} />
            {autoAmount && (
              <p className="mt-1 text-xs text-neutral-500">
                Calculated from quantity × rate = {INR.format(Number(autoAmount))}
              </p>
            )}
          </div>
          <div>
            <Label htmlFor="mode">Payment mode</Label>
            <Select id="mode" value={paymentMode} onChange={(e) => setPaymentMode(e.target.value)} disabled={!!draftId}>
              <option value="cash">Cash</option><option value="upi">UPI</option>
              <option value="card">Card</option><option value="cheque">Cheque</option>
              <option value="credit">Credit (not yet paid)</option>
            </Select>
            {paymentMode === 'credit' && (
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                Credit purchases do not move the cash balance until they are paid.
              </p>
            )}
          </div>

          <div className="sm:col-span-2">
            <Label htmlFor="notes">Notes</Label>
            <Textarea id="notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
        </CardBody>
      </Card>

      {poBlocked && (
        <Alert tone="red" title="This cannot be paid from scrap cash">
          <p className="flex items-start gap-1.5">
            <Lock className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <strong>{item?.canonical_name}</strong> falls under{' '}
              <strong>{item?.categories?.name}</strong>
              {item?.categories?.erp_item_group && ` (${item.categories.erp_item_group})`}.
              {rule === 'PO_IF_ASSET'
                ? ` The amount is at or above the ${INR.format(threshold)} threshold for this category.`
                : ''}{' '}
              Raise a Purchase Order in ERP instead of paying from scrap cash.
            </span>
          </p>
          {canOverride ? (
            <div className="mt-3 border-t border-red-300 pt-3 dark:border-red-900">
              {!showOverride ? (
                <Button type="button" variant="ghost" onClick={() => setShowOverride(true)}>
                  <AlertTriangle className="h-4 w-4" /> Override as Plant Head
                </Button>
              ) : (
                <>
                  <Label htmlFor="reason">Reason for the override (minimum 20 characters)</Label>
                  <Textarea id="reason" rows={2} value={overrideReason}
                            onChange={(e) => setOverrideReason(e.target.value)}
                            placeholder="e.g. Line down at 2am, bearing replaced to resume production" />
                  <p className="mt-1.5 text-xs">
                    {overrideReason.trim().length}/20 characters. Every override is logged,
                    notified to Admin and Finance the same day, and appears on the monthly overrides report.
                    You cannot override an entry you created yourself.
                  </p>
                </>
              )}
            </div>
          ) : (
            <p className="mt-2 text-xs">
              Only a Plant Head or Admin can override this. Please escalate.
            </p>
          )}
        </Alert>
      )}

      {draftId && plant && (
        <Card><CardBody>
          <InvoiceCapture transactionId={draftId} plantCode={plant.code} onCaptured={setInvoice} />
        </CardBody></Card>
      )}

      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

      <div className="flex gap-3">
        <Button type="submit" disabled={busy || (!!draftId && !invoice)
          || (poBlocked && !(canOverride && showOverride && overrideReason.trim().length >= 20))}>
          <Send className="h-4 w-4" />
          {!draftId ? 'Save and attach invoice' : 'Submit for approval'}
        </Button>
        {draftId && (
          <Button type="button" variant="ghost" onClick={() => { setDraftId(null); setInvoice(null); setMsg(null); }}>
            Start over
          </Button>
        )}
      </div>
    </form>
  );
}
