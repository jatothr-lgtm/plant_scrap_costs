// Per-user data behind auth: never prerender this route.

import { EntryForm } from '@/components/entry-form';
import { loadEntryContext } from '@/lib/queries';
import { Alert } from '@/components/ui';

export default async function CreditPage() {
  const { plants, items, thresholds, canOverride } = await loadEntryContext('credit');
  if (!plants.length) {
    return <Alert tone="amber">You are not assigned to any plant yet. Ask an Admin to grant access.</Alert>;
  }
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Scrap Sale</h1>
      <EntryForm side="credit" plants={plants} items={items}
                 thresholds={thresholds} canOverride={canOverride} />
    </div>
  );
}
export const instant = false;
