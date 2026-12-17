// Per-user data behind auth: never prerender this route.

import { EntryForm } from '@/components/entry-form';
import { loadEntryContext } from '@/lib/queries';
import { Alert } from '@/components/ui';

export default async function DebitPage() {
  const { plants, access, items, thresholds, canOverride } = await loadEntryContext('debit');
  if (!plants.length) {
    return <Alert tone="amber">No plants are set up yet. Ask an Admin.</Alert>;
  }
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Expenses</h1>
        <p className="mt-1 text-sm text-neutral-500">
          Paid out of the plant&apos;s scrap cash. Assets and spare parts must go through a Purchase Order instead.
        </p>
      </div>
      <EntryForm side="debit" plants={plants} access={access} items={items}
                 thresholds={thresholds} canOverride={canOverride} />
    </div>
  );
}
export const instant = false;
