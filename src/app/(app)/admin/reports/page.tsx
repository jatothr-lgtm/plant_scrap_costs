// Per-user data behind auth: never prerender this route.

import { createClient, getCurrentProfile } from '@/lib/supabase/server';
import { SheetSync } from '@/components/sheet-sync';
import { Alert, Badge, Card, CardBody, CardHeader } from '@/components/ui';
import { formatINR, formatDate } from '@/lib/format';

/**
 * The reports the controls produce, in one place:
 *   * proof that could not be read, and so was signed for by a human
 *   * invoices whose total sits inside the warn band
 *   * the override rate per plant per month, against the cap
 *   * the manual-entry share per plant
 */
export default async function ReportsPage() {
  const supabase = await createClient();
  const isAdmin = (await getCurrentProfile())?.role === 'admin';
  const sheetId = process.env.GOOGLE_SHEET_ID;
  const sheetUrl = sheetId ? `https://docs.google.com/spreadsheets/d/${sheetId}/edit` : null;

  const [unverified, variance, overrideRate, manualRate, exceptions] = await Promise.all([
    supabase.from('v_unverified_proof').select('*').order('txn_date', { ascending: false }).limit(100),
    supabase.from('v_amount_variance_report').select('*').order('txn_date', { ascending: false }).limit(100),
    supabase.from('v_override_rate').select('*').order('month', { ascending: false }),
    supabase.from('v_manual_entry_rate').select('*'),
    supabase.from('legacy_exceptions').select('*').eq('resolved', false),
  ]);

  const unverifiedRows = unverified.data ?? [];
  const varianceRows = variance.data ?? [];
  const rateRows = overrideRate.data ?? [];
  const manualRows = manualRate.data ?? [];
  const exceptionRows = exceptions.data ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Finance reports</h1>
        <p className="mt-1 text-sm text-neutral-500">
          What the controls caught. These are for reading, not for approving — approvals live
          on the Approvals screen.
        </p>
      </div>

      {isAdmin && (
        <Card>
          <CardHeader>
            <h2 className="font-semibold">Google Sheet</h2>
            <p className="mt-0.5 text-sm text-neutral-500">
              The sheet pulls every entry from the app by itself, about once an hour: a Summary tab
              (with the last sync time) and one tab per plant. A new entry can take up to an hour to
              show. The sheet is a copy for reading; the app stays the record.
            </p>
          </CardHeader>
          <CardBody><SheetSync sheetUrl={sheetUrl} /></CardBody>
        </Card>
      )}

      <Card>
        <CardHeader>
          <h2 className="font-semibold">Unverified proof</h2>
          <p className="mt-0.5 text-sm text-neutral-500">
            The invoice could not be read automatically — usually a hand-written slip with no
            printed total. The entry was still recorded and a Plant Head signed for it.
            If a plant goes above the manual-entry share below, fix the capture conditions,
            not the rule.
          </p>
        </CardHeader>
        <CardBody>
          {!unverifiedRows.length
            ? <Alert tone="green">Every invoice on file was read automatically.</Alert>
            : <ul className="divide-y divide-neutral-200 text-sm dark:divide-neutral-800">
                {unverifiedRows.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
                    <Badge tone="neutral">{r.plant_code}</Badge>
                    <span>{formatDate(r.txn_date)}</span>
                    <span className="font-medium">{r.item}</span>
                    <Badge tone="amber">{r.ocr_status}</Badge>
                    <span className="ml-auto font-semibold">{formatINR(r.amount)}</span>
                  </li>
                ))}
              </ul>}
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <h2 className="font-semibold">Amount variance</h2>
          <p className="mt-0.5 text-sm text-neutral-500">
            The invoice total and the typed amount differ by more than the accept band but less
            than the block band: allowed, recorded, and worth a look.
          </p>
        </CardHeader>
        <CardBody>
          {!varianceRows.length
            ? <Alert tone="green">Every invoice total agrees with the amount entered.</Alert>
            : <ul className="divide-y divide-neutral-200 text-sm dark:divide-neutral-800">
                {varianceRows.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
                    <Badge tone="neutral">{r.plant_code}</Badge>
                    <span>{formatDate(r.txn_date)}</span>
                    <span>{r.vendor_name ?? 'vendor not read'}</span>
                    <span className="ml-auto">
                      typed <strong>{formatINR(r.typed_amount)}</strong> ·
                      invoice <strong>{formatINR(r.invoice_total)}</strong> ·
                      <span className="text-amber-700 dark:text-amber-400"> {r.variance_pct}% out</span>
                    </span>
                  </li>
                ))}
              </ul>}
        </CardBody>
      </Card>

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader><h2 className="font-semibold">Override rate</h2></CardHeader>
          <CardBody>
            {!rateRows.length
              ? <Alert tone="green">No overrides recorded.</Alert>
              : <ul className="space-y-2 text-sm">
                  {rateRows.map((r) => (
                    <li key={`${r.plant_code}-${r.month}`} className="flex items-center gap-2">
                      <Badge tone="neutral">{r.plant_code}</Badge>
                      <span>{r.month}</span>
                      <span className="ml-auto">
                        {r.overrides} / cap {r.cap}{' '}
                        {r.over_cap && <Badge tone="red">over cap</Badge>}
                      </span>
                    </li>
                  ))}
                </ul>}
            <p className="mt-3 text-xs text-neutral-500">
              A rising override rate means the category rule is wrong, not that the gate should
              be relaxed.
            </p>
          </CardBody>
        </Card>

        <Card>
          <CardHeader><h2 className="font-semibold">Manual-entry share</h2></CardHeader>
          <CardBody>
            {!manualRows.length
              ? <Alert tone="neutral">No invoices captured yet.</Alert>
              : <ul className="space-y-2 text-sm">
                  {manualRows.map((r) => (
                    <li key={r.plant_code} className="flex items-center gap-2">
                      <Badge tone="neutral">{r.plant_code}</Badge>
                      <span>{r.manual} of {r.invoices}</span>
                      <span className="ml-auto">
                        {r.manual_pct ?? 0}%{' '}
                        {Number(r.manual_pct ?? 0) > Number(r.alert_pct ?? 20)
                          && <Badge tone="red">fix the capture conditions</Badge>}
                      </span>
                    </li>
                  ))}
                </ul>}
          </CardBody>
        </Card>
      </div>

      {exceptionRows.length > 0 && (
        <Card>
          <CardHeader>
            <h2 className="font-semibold">Migrated rows that did not add up</h2>
            <p className="mt-0.5 text-sm text-neutral-500">
              Rows in the original workbook whose money could not be placed. They are kept here
              rather than loaded, so the migrated balance still reconciles to the figure the
              workbook states. Finance decides what each one was.
            </p>
          </CardHeader>
          <CardBody>
            <ul className="divide-y divide-neutral-200 text-sm dark:divide-neutral-800">
              {exceptionRows.map((r) => (
                <li key={r.id} className="py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="neutral">{r.plant_code}</Badge>
                    <span>{formatDate(r.txn_date)}</span>
                    <span className="font-medium">{r.raw_item || '(no item)'}</span>
                  </div>
                  <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">{r.reason}</p>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      )}
    </div>
  );
}
export const instant = false;
