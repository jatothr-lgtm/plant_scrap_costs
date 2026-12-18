'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, Check, Lock, Plus, Send, Trash2 } from 'lucide-react';
import { enqueue, isOnline, newId } from '@/lib/offline';
import { sendBill } from '@/lib/send-bill';
import { addItem } from '@/lib/actions';
import { InvoiceCapture, type PickedInvoice } from '@/components/invoice-capture';
import { PlantAccessGate } from '@/components/plant-access';
import { Combobox } from '@/components/combobox';
import {
  Alert, Button, Card, CardBody, Input, Label, Select, Textarea, Badge, FormSection, Hint, Segmented,
} from '@/components/ui';
import { INR, type Item, type LedgerSide, type Plant, type PaymentRule, type PlantAccessMap } from '@/lib/types';

// "Not paid" is now its own question (Payment status); the database still
// reads the old 'credit' mode as unpaid, so entries made before keep working.
const MODES = [
  { value: 'cash', label: 'Cash' }, { value: 'upi', label: 'UPI' }, { value: 'card', label: 'Card' },
  { value: 'cheque', label: 'Cheque' },
];
const STATUSES: { value: 'paid' | 'unpaid'; label: string }[] = [
  { value: 'paid', label: 'Yes, paid' }, { value: 'unpaid', label: 'No, not paid yet' },
];

const RULE_TONE: Record<PaymentRule, 'green' | 'amber' | 'red' | 'blue'> = {
  CASH_ALLOWED: 'green', PO_IF_ASSET: 'amber', PO_REQUIRED: 'red', INCOME: 'blue',
};
const RULE_LABEL: Record<PaymentRule, string> = {
  CASH_ALLOWED: 'Cash OK', PO_IF_ASSET: 'PO above limit', PO_REQUIRED: 'PO required', INCOME: 'Income',
};

/** ₹ in front of a money field, so the unit is never in doubt. */
function MoneyInput(props: React.ComponentProps<'input'>) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-neutral-400">₹</span>
      <Input {...props} inputMode="decimal" className="tabular pl-7" />
    </div>
  );
}

interface Line {
  /** Made on the device, so a retry or an offline replay writes the same row. */
  id: string;
  categoryId: string;
  itemId: string;
  quantity: string;
  rate: string;
  amount: string;
}
const blankLine = (): Line => ({ id: newId(), categoryId: '', itemId: '', quantity: '', rate: '', amount: '' });

export function EntryForm({
  side, plants, access, items: serverItems, canOverride, canAddItems = false, thresholds,
}: {
  side: LedgerSide;
  plants: Plant[];
  access: PlantAccessMap;
  items: Item[];
  canOverride: boolean;
  /** Plant Heads and Admins may add a missing item from the Item dropdown. */
  canAddItems?: boolean;
  thresholds: Record<string, number>;
}) {
  // Start on a plant the user already holds, if any.
  const [plantId, setPlantId] = useState(
    () => plants.find((p) => access[p.id] === 'granted')?.id ?? plants[0]?.id ?? '');
  const [txnDate, setTxnDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [lines, setLines] = useState<Line[]>(() => [blankLine()]);
  const [purchaseFor, setPurchaseFor] = useState('');
  const [buyerParty, setBuyerParty] = useState('');
  const [vendorName, setVendorName] = useState('');
  const [paymentMode, setPaymentMode] = useState('cash');
  const [paymentStatus, setPaymentStatus] = useState<'paid' | 'unpaid'>('paid');
  const [vehicleDetails, setVehicleDetails] = useState('');
  const [notes, setNotes] = useState('');
  const [invoice, setInvoice] = useState<PickedInvoice | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [showOverride, setShowOverride] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green' | 'amber'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  /** Once the lines are on the server, they are fixed; only the invoice can change. */
  const [locked, setLocked] = useState(false);

  // Items added from this form show up at once, before the page reloads.
  const [added, setAdded] = useState<Item[]>([]);
  const items = useMemo(() => {
    const known = new Set(serverItems.map((i) => i.id));
    return [...serverItems, ...added.filter((i) => !known.has(i.id))]
      .sort((a, b) => a.canonical_name.localeCompare(b.canonical_name));
  }, [serverItems, added]);
  /** The line whose "+ Add new item" box is open, and what is typed in it. */
  const [newItem, setNewItem] = useState<{ lineId: string; name: string; busy?: boolean; error?: string } | null>(null);

  const plant = plants.find((p) => p.id === plantId);
  const granted = access[plantId] === 'granted';
  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  // Categories that have at least one selectable item on this side.
  const categories = useMemo(() => {
    const seen = new Map<string, { name: string; count: number }>();
    for (const i of items) {
      if (!i.categories) continue;
      const c = seen.get(i.category_id) ?? { name: i.categories.name, count: 0 };
      c.count++; seen.set(i.category_id, c);
    }
    return [...seen].map(([id, c]) => ({ value: id, label: c.name, hint: `${c.count} item${c.count === 1 ? '' : 's'}` }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [items]);

  const lineAmount = (l: Line) =>
    side === 'credit' && l.quantity && l.rate ? Number(l.quantity) * Number(l.rate) : Number(l.amount) || 0;
  const total = lines.reduce((s, l) => s + lineAmount(l), 0);

  // FR-5: the PO gate per line, for immediate feedback. The database enforces
  // it regardless, so this is guidance, not the control.
  const blocked = side === 'debit' ? lines.filter((l) => {
    const it = itemById.get(l.itemId);
    const rule = it?.categories?.payment_rule;
    const threshold = it ? thresholds[it.category_id] ?? 5000 : 5000;
    return rule === 'PO_REQUIRED' || (rule === 'PO_IF_ASSET' && lineAmount(l) >= threshold);
  }) : [];

  const linesReady = lines.every((l) => l.itemId && lineAmount(l) > 0)
    && (side === 'credit' || purchaseFor.trim().length >= 3);
  const overrideOk = !blocked.length || (canOverride && showOverride && overrideReason.trim().length >= 20);
  const canSubmit = !busy && linesReady && !!invoice && overrideOk;
  const stage = !linesReady ? 0 : !invoice ? 1 : 2;

  function patchLine(id: string, patch: Partial<Line>) {
    setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  }

  /** Add the typed item to the line's category, then select it on that line. */
  async function saveNewItem(line: Line) {
    if (!newItem || newItem.name.trim().length < 2) {
      setNewItem((n) => n && { ...n, error: 'Type the item name (at least 2 letters).' });
      return;
    }
    setNewItem({ ...newItem, busy: true, error: undefined });
    const r = await addItem(line.categoryId, newItem.name);
    if (!r.ok) { setNewItem({ ...newItem, busy: false, error: r.error }); return; }
    setAdded((a) => (a.some((i) => i.id === r.item.id) ? a : [...a, r.item]));
    patchLine(line.id, { itemId: r.item.id });
    setNewItem(null);
  }

  function buildPayload(): Record<string, unknown> {
    const payload: Record<string, unknown> = {
      plant_id: plantId, txn_date: txnDate, notes: notes || undefined,
      payment_status: paymentStatus, payment_mode: paymentMode || null,
      vehicle_details: vehicleDetails.trim() || undefined,
      lines: lines.map((l) => ({
        id: l.id,
        item_id: l.itemId,
        quantity: l.quantity || undefined,
        rate: side === 'credit' ? l.rate || undefined : undefined,
        amount: lineAmount(l).toFixed(2),
      })),
    };
    if (side === 'credit') {
      if (buyerParty) payload.buyer_party = buyerParty;
    } else {
      payload.purchase_for = purchaseFor;
      if (vendorName) payload.vendor_name = vendorName;
    }
    return payload;
  }

  function resetForm() {
    setLines([blankLine()]); setInvoice(null); setPurchaseFor(''); setBuyerParty(''); setVendorName('');
    setNotes(''); setVehicleDetails(''); setOverrideReason(''); setShowOverride(false); setLocked(false);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!plant || !invoice) {
      setMsg({ tone: 'red', text: 'Attach the invoice before submitting. It is required for every entry.' });
      return;
    }
    setMsg(null);
    setBusy(true);
    try {
      const bill = {
        id: lines[0].id, side, plantCode: plant.code, payload: buildPayload(),
        image: invoice.file, imageHash: invoice.hash, imageExt: invoice.ext,
        capturedAt: invoice.capturedAt, gps: invoice.gps,
      };

      // No signal: hold the whole bill, image included, and send it later.
      if (!isOnline()) {
        await enqueue({ ...bill });
        setMsg({ tone: 'amber', text: 'No signal. Saved on this phone with its invoice — it will be sent for approval as soon as there is signal.' });
        resetForm();
        return;
      }

      const res = await sendBill({
        ...bill,
        override: blocked.length && showOverride
          ? { reason: overrideReason, lineIds: blocked.map((l) => l.id) } : undefined,
      });
      if (!res.ok) {
        if (res.stage !== 'draft') setLocked(true);
        setMsg({
          tone: 'red',
          text: res.stage === 'invoice' ? `${res.error} Choose the correct invoice and submit again.` : res.error,
        });
        return;
      }
      setMsg({
        tone: 'green',
        text: `Submitted for approval: ${lines.length} item${lines.length === 1 ? '' : 's'}, ${INR.format(total)}.`,
      });
      resetForm();
    } finally { setBusy(false); }
  }

  const plantPicker = (
    <div>
      <Label htmlFor="plant">Plant</Label>
      <Select id="plant" value={plantId} onChange={(e) => setPlantId(e.target.value)} disabled={locked}>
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

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {/* Progress: items → invoice → submit */}
      <ol className="flex items-center gap-2 text-xs font-medium sm:text-sm">
        {['Items', 'Invoice', 'Submit'].map((label, i) => {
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
            <div className="space-y-3">
              {lines.map((l, idx) => {
                const it = itemById.get(l.itemId);
                const rule = it?.categories?.payment_rule;
                const catItems = items.filter((i) => i.category_id === l.categoryId);
                const isBlocked = blocked.some((b) => b.id === l.id);
                const auto = side === 'credit' && l.quantity && l.rate;
                return (
                  <div key={l.id}
                       className={`rounded-xl border p-3 sm:p-4 ${isBlocked
                         ? 'border-red-200 bg-red-50/40 dark:border-red-900 dark:bg-red-950/20'
                         : 'border-neutral-200 bg-neutral-50/50 dark:border-neutral-800 dark:bg-neutral-900/40'}`}>
                    <div className="mb-3 flex items-center gap-2">
                      <span className="text-xs font-semibold uppercase tracking-wide text-neutral-500">Item {idx + 1}</span>
                      {rule && <Badge tone={RULE_TONE[rule]}>{RULE_LABEL[rule]}</Badge>}
                      {lines.length > 1 && !locked && (
                        <button type="button" onClick={() => setLines((ls) => ls.filter((x) => x.id !== l.id))}
                                aria-label={`Remove item ${idx + 1}`}
                                className="ml-auto flex h-8 w-8 items-center justify-center rounded-lg text-neutral-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <Label htmlFor={`cat-${l.id}`}>Category</Label>
                        <Combobox id={`cat-${l.id}`} value={l.categoryId} disabled={locked} noun="categories"
                                  placeholder="Search or pick a category" options={categories}
                                  onChange={(v) => patchLine(l.id, { categoryId: v, itemId: '' })} />
                      </div>
                      <div>
                        <Label htmlFor={`item-${l.id}`}>Item name</Label>
                        <Combobox id={`item-${l.id}`} value={l.itemId} disabled={locked || !l.categoryId}
                                  placeholder={l.categoryId ? `Search ${catItems.length} items` : 'Pick a category first'}
                                  emptyText={canAddItems
                                    ? 'No item matches. Add it below.'
                                    : 'No item matches. Ask your Plant Head to add it.'}
                                  options={catItems.map((i) => ({ value: i.id, label: i.canonical_name }))}
                                  onCreate={canAddItems ? (typed) => setNewItem({ lineId: l.id, name: typed }) : undefined}
                                  createLabel="Add new item"
                                  onChange={(v) => patchLine(l.id, { itemId: v })} />
                        {newItem?.lineId === l.id && (
                          <div className="mt-2 space-y-2 rounded-lg border border-brand-200 bg-brand-50/60 p-2.5 dark:border-brand-900 dark:bg-brand-900/20">
                            <p className="text-xs text-neutral-600 dark:text-neutral-300">
                              New item in <strong>{categories.find((c) => c.value === l.categoryId)?.label}</strong>
                            </p>
                            <div className="flex gap-2">
                              <Input autoFocus aria-label="New item name" placeholder="Item name"
                                     value={newItem.name} maxLength={80} disabled={newItem.busy}
                                     onChange={(e) => setNewItem({ ...newItem, name: e.target.value, error: undefined })}
                                     onKeyDown={(e) => {
                                       if (e.key === 'Enter') { e.preventDefault(); void saveNewItem(l); }
                                       if (e.key === 'Escape') setNewItem(null);
                                     }} />
                              <Button type="button" onClick={() => void saveNewItem(l)} disabled={newItem.busy}>
                                <Plus className="h-4 w-4" /> {newItem.busy ? 'Adding…' : 'Add'}
                              </Button>
                              <Button type="button" variant="ghost" onClick={() => setNewItem(null)} disabled={newItem.busy}>
                                Cancel
                              </Button>
                            </div>
                            {newItem.error && <p className="text-xs text-red-600">{newItem.error}</p>}
                          </div>
                        )}
                      </div>
                      <div className={`grid gap-3 sm:col-span-2 ${side === 'credit' ? 'grid-cols-3' : 'grid-cols-2'}`}>
                        <div>
                          <Label htmlFor={`qty-${l.id}`}>{side === 'credit' ? 'Qty (kg)' : 'Quantity'}</Label>
                          <Input id={`qty-${l.id}`} type="number" inputMode="decimal" step="0.001" placeholder="0"
                                 className="tabular" value={l.quantity} disabled={locked}
                                 onChange={(e) => patchLine(l.id, { quantity: e.target.value })} />
                        </div>
                        {side === 'credit' && (
                          <div>
                            <Label htmlFor={`rate-${l.id}`}>Rate / kg</Label>
                            <MoneyInput id={`rate-${l.id}`} type="number" step="0.01" placeholder="0.00"
                                        value={l.rate} disabled={locked}
                                        onChange={(e) => patchLine(l.id, { rate: e.target.value })} />
                          </div>
                        )}
                        <div>
                          <Label htmlFor={`amt-${l.id}`}>Amount</Label>
                          <MoneyInput id={`amt-${l.id}`} type="number" step="0.01" placeholder="0.00"
                                      value={auto ? lineAmount(l).toFixed(2) : l.amount}
                                      disabled={locked || !!auto}
                                      onChange={(e) => patchLine(l.id, { amount: e.target.value })} />
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}

              {!locked && (
                <Button type="button" variant="soft" className="w-full sm:w-auto"
                        disabled={lines.length >= 25}
                        onClick={() => setLines((ls) => [...ls, { ...blankLine(), categoryId: ls[ls.length - 1]?.categoryId ?? '' }])}>
                  <Plus className="h-4 w-4" /> Add another item
                </Button>
              )}
              <Hint className="mt-0">
                Add every item on the same invoice — they can be from different categories.{' '}
                {canAddItems
                  ? 'Missing an item? Pick its category, then use “+ Add new item” in the Item name list.'
                  : 'Missing an item? Ask your Plant Head to add it.'}
              </Hint>
            </div>

            <div className="flex items-center justify-between rounded-xl bg-neutral-900 px-4 py-3 text-white dark:bg-neutral-100 dark:text-neutral-900">
              <span className="text-sm">
                Total · {lines.length} item{lines.length === 1 ? '' : 's'}
              </span>
              <span className="tabular text-lg font-semibold">{INR.format(total)}</span>
            </div>

            {side === 'credit' ? (
              <div>
                <Label htmlFor="buyer">Buyer / party</Label>
                <Input id="buyer" placeholder="Who bought it" value={buyerParty}
                       onChange={(e) => setBuyerParty(e.target.value)} disabled={locked} />
                <Hint>If an employee bought the scrap, put their name here, not in the item.</Hint>
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <Label htmlFor="pf">Purchase for <span className="text-red-600">*</span></Label>
                  <Input id="pf" required placeholder="Which machine, area or purpose"
                         value={purchaseFor} onChange={(e) => setPurchaseFor(e.target.value)} disabled={locked} />
                </div>
                <div className="sm:col-span-2">
                  <Label htmlFor="vendor">Vendor</Label>
                  <Input id="vendor" placeholder="Shop or supplier" value={vendorName}
                         onChange={(e) => setVendorName(e.target.value)} disabled={locked} />
                </div>
              </div>
            )}
            <div>
              <Label htmlFor="vehicle">Vehicle details <span className="font-normal text-neutral-400">(optional)</span></Label>
              <Input id="vehicle" placeholder="Vehicle number, driver or transporter" maxLength={200}
                     value={vehicleDetails} onChange={(e) => setVehicleDetails(e.target.value)} disabled={locked} />
            </div>
          </FormSection>

          <FormSection step={3} title="Payment and proof">
            <div>
              <Label>Payment status</Label>
              <Segmented name="Payment status" value={paymentStatus} options={STATUSES} disabled={locked}
                         onChange={(v) => {
                           setPaymentStatus(v);
                           // Not paid: the mode starts blank. Paid again: back to cash if blank.
                           setPaymentMode(v === 'unpaid' ? '' : (m) => m || 'cash');
                         }} />
              {paymentStatus === 'unpaid' && (
                <Hint className="text-amber-700 dark:text-amber-400">Unpaid entries don&apos;t move the cash balance until they are paid.</Hint>
              )}
            </div>
            <div>
              <Label>
                Payment mode
                {paymentStatus === 'unpaid' && <span className="font-normal text-neutral-400"> (optional, blank if not decided)</span>}
              </Label>
              <Segmented name="Payment mode" value={paymentMode} options={MODES} disabled={locked}
                         onChange={(v) => setPaymentMode((m) => (paymentStatus === 'unpaid' && m === v ? '' : v))} />
            </div>

            <InvoiceCapture value={invoice} onChange={setInvoice} disabled={busy} />

            <div>
              <Label htmlFor="notes">Notes <span className="font-normal text-neutral-400">(optional)</span></Label>
              <Textarea id="notes" rows={2} placeholder="Anything the approver should know"
                        value={notes} onChange={(e) => setNotes(e.target.value)} disabled={locked} />
            </div>
          </FormSection>
        </CardBody>
      </Card>

      {blocked.length > 0 && (
        <Alert tone="red" title="Part of this cannot be paid from scrap cash">
          <div className="flex items-start gap-1.5">
            <Lock className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-1">
              {blocked.map((l) => {
                const it = itemById.get(l.itemId)!;
                const threshold = thresholds[it.category_id] ?? 5000;
                return (
                  <p key={l.id}>
                    <strong>{it.canonical_name}</strong> falls under <strong>{it.categories?.name}</strong>
                    {it.categories?.erp_item_group && ` (${it.categories.erp_item_group})`}
                    {it.categories?.payment_rule === 'PO_IF_ASSET' && ` and is at or above the ${INR.format(threshold)} threshold`}.
                  </p>
                );
              })}
              <p>Raise a Purchase Order in ERP for {blocked.length === 1 ? 'it' : 'these'}, or remove {blocked.length === 1 ? 'it' : 'them'} from this entry.</p>
            </div>
          </div>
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
                    {overrideReason.trim().length}/20 characters. The override is recorded on the
                    blocked {blocked.length === 1 ? 'item' : 'items'} only, logged, notified to Admin and Finance the
                    same day, and shown on the monthly overrides report. You cannot override an entry you created yourself.
                  </p>
                </>
              )}
            </div>
          ) : (
            <p className="mt-2 text-xs">Only a Plant Head or Admin can override this. Please escalate.</p>
          )}
        </Alert>
      )}

      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

      {/* On phones the action bar sits above the tab bar, always in reach. */}
      <div className="sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-20 -mx-4 border-t border-neutral-200 bg-white/95 px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none lg:bottom-0 dark:border-neutral-800 dark:bg-neutral-950/95 sm:dark:bg-transparent">
        <div className="flex items-center gap-3">
          <div className="mr-auto sm:hidden">
            <p className="text-[11px] uppercase tracking-wide text-neutral-500">{lines.length} item{lines.length === 1 ? '' : 's'}</p>
            <p className="tabular text-base font-semibold">{INR.format(total)}</p>
          </div>
          {locked && (
            <Button type="button" variant="ghost" onClick={() => { resetForm(); setMsg(null); }}>
              Start over
            </Button>
          )}
          <Button type="submit" disabled={!canSubmit} className="flex-1 sm:flex-none">
            <Send className="h-4 w-4" />
            {busy ? 'Submitting…' : !invoice && linesReady ? 'Attach invoice to submit' : 'Submit for approval'}
          </Button>
        </div>
      </div>
    </form>
  );
}
