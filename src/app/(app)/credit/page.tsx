// Per-user data behind auth: never prerender this route.

import { EntryForm } from '@/components/entry-form';
import { loadEntryContext } from '@/lib/queries';
import { Alert, PageHeader } from '@/components/ui';

export default async function CreditPage() {
  const { plants, access, items, thresholds, canOverride } = await loadEntryContext('credit');
  if (!plants.length) {
    return <Alert tone="amber">No plants are set up yet. Ask an Admin.</Alert>;
  }
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title="Scrap Sale" description="Money received for waste material or by-product sold from the plant." />
      <EntryForm side="credit" plants={plants} access={access} items={items}
                 thresholds={thresholds} canOverride={canOverride}
                 canAddItems={canOverride} />
    </div>
  );
}
export const instant = false;
