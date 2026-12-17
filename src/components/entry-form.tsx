'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, Check, Lock, Send } from 'lucide-react';
import { createDraft, submitTransaction } from '@/lib/actions';
import { enqueue, isOnline, newId } from '@/lib/offline';
import { InvoiceCapture, type CapturedInvoice } from '@/components/invoice-capture';
import { PlantAccessGate } from '@/components/plant-access';
import { Combobox } from '@/components/combobox';
import { Alert, Button, Card, CardBody, Input, Label, Select, Textarea, Badge, FormSection, Hint, Segmented } from '@/components/ui';
import { INR, type Item, type LedgerSide, type Plant, type PaymentRule, type PlantAccessMap } from '@/lib/types';

const MODES = [
  { value: 'cash', label: 'Cash' }, { value: 'upi', label: 'UPI' }, { value: 'card', label: 'Card' },
  { value: 'cheque', label: 'Cheque' }, { value: 'credit', label: 'Credit (unpaid)' },
];

/** ₹ in front of a money field, so the unit is never in doubt. */
function MoneyInput(props: React.ComponentProps<'input'>) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-neutral-400">₹</span>
      <Input {...props} inputMode="decimal" className="tabular pl-7" />
    </div>
  );
}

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
    const seen = new Map<string, { name: string; count: number }>();
    for (const i of items) {
      if (!i.categories) continue;
      const c = seen.get(i.category_id) ?? { name: i.categories.name, count: 0 };
      c.count++; seen.set(i.category_id, c);
    }
    return [...seen].map(([id, c]) => ({ id, ...c }))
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
        <CardBody className="space-y-5">
          {plantPicker}
          <PlantAccessGate key={plant.id} plant={plant} state={access[plant.id] ?? 'none'} />
        </CardBody>
      </Card>
    );
  }

  const locked = !!draftId;
  const canSubmit = !busy && !(locked && !invoice)
    && !(poBlocked && !(canOverride && showOverride && overrideReason.trim().length >= 20));

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {/* Progress: fill in → attach proof → submit */}
      <ol className="flex items-center gap-2 text-xs font-medium sm:text-sm">
        {['Details', 'Invoice', 'Submit'].map((label, i) => {
          const stage = !locked ? 0 : !invoice ? 1 : 2;
          const done = i < stage, now = i === stage;
          return (
            <li key={label} className="flex flex-1 items-center gap-2">
              <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] ring-1 ring-inset ${
                done ? 'bg-brand-600 text-white ring-brand-600'
                  : now ? 'bg-brand-50 text-brand-700 ring-brand-300 dark:bg-brand-900/30 dark:text-brand-200'
                  : 'bg-white text-neutral-400 ring-neutral-200 dark:bg-neutral-900 dark:ring-neutral-800'}`}>
                {done ? <Check className="h-3.5 w-3.5" /> : i + 1}
              </span>
              <span className={now || done ? 'text-neutral-900 dark:text-neutral-100' : 'text-neutral-400'}>{label}</span>
              {i < 2 && <span className={`h-px flex-1 ${done ? 'bg-brand-300' : 'bg-neutral-200 dark:bg-neutral-800'}`} />}
            </li>
          );
        })}
      </ol>

      <Card>
        <CardBody className="space-y-8">
          <FormSection step={1} title="Where and when">
            <div className="grid gap-4 sm:grid-cols-2">
              {plantPicker}
              <div>
                <Label htmlFor="date">Date</Label>
                <Input id="date" type="date" value={txnDate} max={new Date().toISOString().slice(0, 10)}
                       onChange={(e) => setTxnDate(e.target.value)} disabled={locked} />
              </div>
            </div>
          </FormSection>

          <FormSection step={2} title={side === 'credit' ? 'What was sold' : 'What was bought'}>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="category">Category</Label>
                <Combobox id="category" value={categoryId} disabled={locked} noun="categories"
                          placeholder="Search or pick a category"
                          options={categories.map((c) => ({ value: c.id, label: c.name, hint: `${c.count} item${c.count === 1 ? '' : 's'}` }))}
                          onChange={(v) => { setCategoryId(v); setItemId(''); }} />
              </div>
              <div>
                <Label htmlFor="item">Item name</Label>
                <Combobox id="item" value={itemId} onChange={setItemId} disabled={locked || !categoryId}
                          placeholder={categoryId ? `Search ${categoryItems.length} items` : 'Pick a category first'}
                          emptyText="No item matches. Ask an Admin to add it."
                          options={categoryItems.map((i) => ({ value: i.id, label: i.canonical_name }))} />
              </div>
            </div>

            {item && rule ? (
              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-neutral-50 px-3 py-2.5 text-sm dark:bg-neutral-900">
                <span className="text-neutral-500">Payment rule</span>
                <Badge tone={RULE_TONE[rule]}>{rule.replace(/_/g, ' ').toLowerCase()}</Badge>
                {item.categories?.erp_item_group && <Badge tone="neutral">{item.categories.erp_item_group}</Badge>}
                {item.uom && <span className="ml-auto text-xs text-neutral-500">Unit: {item.uom}</span>}
              </div>
            ) : (
              <Hint className="mt-0">Items come from the approved list. Missing one? Ask an Admin to add it.</Hint>
            )}

            {side === 'credit' ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <div><Label htmlFor="qty">Quantity (kg)</Label>
                  <Input id="qty" type="number" inputMode="decimal" step="0.001" placeholder="0" className="tabular"
                         value={quantity} onChange={(e) => setQuantity(e.target.value)} disabled={locked} /></div>
                <div><Label htmlFor="rate">Rate per kg</Label>
                  <MoneyInput id="rate" type="number" step="0.01" placeholder="0.00"
                              value={rate} onChange={(e) => setRate(e.target.value)} disabled={locked} /></div>
                <div className="sm:col-span-2">
                  <Label htmlFor="buyer">Buyer / party</Label>
                  <Input id="buyer" placeholder="Who bought it" value={buyerParty}
                         onChange={(e) => setBuyerParty(e.target.value)} disabled={locked} />
                  <Hint>If an employee bought the scrap, put their name here, not in the item.</Hint>
                </div>
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <div><Label htmlFor="qty">Quantity</Label>
                  <Input id="qty" type="number" inputMode="decimal" step="0.001" placeholder="0" className="tabular"
                         value={quantity} onChange={(e) => setQuantity(e.target.value)} disabled={locked} /></div>
                <div><Label htmlFor="vendor">Vendor</Label>
                  <Input id="vendor" placeholder="Shop or supplier" value={vendorName}
                         onChange={(e) => setVendorName(e.target.value)} disabled={locked} /></div>
                <div className="sm:col-span-2">
                  <Label htmlFor="pf">Purchase for <span className="text-red-600">*</span></Label>
                  <Input id="pf" required placeholder="Which machine, area or purpose"
                         value={purchaseFor} onChange={(e) => setPurchaseFor(e.target.value)} disabled={locked} />
                </div>
              </div>
            )}
          </FormSection>

          <FormSection step={3} title="Money">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="amount">Amount {side === 'debit' ? 'paid' : 'received'}</Label>
                <MoneyInput id="amount" type="number" step="0.01" required placeholder="0.00"
                            value={autoAmount ?? amount} onChange={(e) => setAmount(e.target.value)}
                            disabled={locked || !!autoAmount} />
                {autoAmount && <Hint>Quantity × rate = <span className="tabular font-medium text-neutral-700 dark:text-neutral-300">{INR.format(Number(autoAmount))}</span></Hint>}
              </div>
              <div>
                <Label>Payment mode</Label>
                <Segmented name="Payment mode" value={paymentMode} onChange={setPaymentMode} options={MODES} disabled={locked} />
                {paymentMode === 'credit' && (
                  <Hint className="text-amber-700 dark:text-amber-400">Credit purchases don&apos;t move the cash balance until they are paid.</Hint>
                )}
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="notes">Notes <span className="font-normal text-neutral-400">(optional)</span></Label>
                <Textarea id="notes" rows={2} placeholder="Anything the approver should know"
                          value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>
            </div>
          </FormSection>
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
            <div className="mt-3 border-t border-red-200 pt-3 dark:border-red-900">
              {!showOverride ? (
                <Button type="button" variant="ghost" onClick={() => setShowOverride(true)}>
                  <AlertTriangle className="h-4 w-4" /> Override as Plant Head
                </Button>
              ) : (
                <>
                  <Label htmlFor="reason">Reason for the override (at least 20 characters)</Label>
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
            <p className="mt-2 text-xs">Only a Plant Head or Admin can override this. Please escalate.</p>
          )}
        </Alert>
      )}

      {locked && plant && (
        <Card><CardBody>
          <InvoiceCapture transactionId={draftId} plantCode={plant.code} onCaptured={setInvoice} />
        </CardBody></Card>
      )}

      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

      {/* On phones the action bar sits above the tab bar, always in reach. */}
      <div className="sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-20 -mx-4 border-t border-neutral-200 bg-white/95 px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none lg:bottom-0 dark:border-neutral-800 dark:bg-neutral-950/95 sm:dark:bg-transparent">
        <div className="flex items-center gap-3">
          {(autoAmount ?? amount) && (
            <div className="mr-auto sm:hidden">
              <p className="text-[11px] uppercase tracking-wide text-neutral-500">{side === 'credit' ? 'Received' : 'Paid'}</p>
              <p className="tabular text-base font-semibold">{INR.format(Number(autoAmount ?? amount) || 0)}</p>
            </div>
          )}
          {locked && (
            <Button type="button" variant="ghost" onClick={() => { setDraftId(null); setInvoice(null); setMsg(null); }}>
              Start over
            </Button>
          )}
          <Button type="submit" disabled={!canSubmit} className="flex-1 sm:flex-none">
            <Send className="h-4 w-4" />
            {!locked ? 'Save and attach invoice' : 'Submit for approval'}
          </Button>
        </div>
      </div>
    </form>
  );
}
