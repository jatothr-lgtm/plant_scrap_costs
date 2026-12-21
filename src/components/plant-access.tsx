'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Clock, Lock, ShieldX } from 'lucide-react';
import { requestPlantAccess } from '@/lib/actions';
import { Alert, Button } from '@/components/ui';
import type { Plant, PlantAccessState } from '@/lib/types';

/**
 * Shown in place of the entry form when the chosen plant is not yet the
 * user's. The first time, it offers to ask an Admin; after that it only says
 * the request is waiting (or was turned down), and never asks again.
 */
export function PlantAccessGate({ plant, state }: { plant: Plant; state: PlantAccessState }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  if (state === 'granted') return null;

  if (state === 'pending' || sent) {
    return (
      <Alert tone="amber" title={`Waiting for approval for ${plant.name}`}>
        <span className="flex items-start gap-2">
          <Clock className="mt-0.5 h-4 w-4 shrink-0" />
          Your request has been sent to the Admin and the plant&apos;s Plant Head. You can record entries for {plant.name} as soon
          as it is approved.
        </span>
      </Alert>
    );
  }

  if (state === 'rejected') {
    return (
      <Alert tone="red" title={`No access to ${plant.name}`}>
        <span className="flex items-start gap-2">
          <ShieldX className="mt-0.5 h-4 w-4 shrink-0" />
          Access was declined to this plant. Contact them if you need it.
        </span>
      </Alert>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-neutral-200 bg-neutral-50 p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <p className="flex items-start gap-2 text-sm">
        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" />
        You don&apos;t have access to <strong>{plant.name}</strong> yet. Ask once (the Admin or the plant&apos;s Plant Head approves); you will
        be able to record entries here after they approve.
      </p>
      {error && <Alert tone="red">{error}</Alert>}
      <Button type="button" disabled={busy} onClick={() => start(async () => {
        setError(null);
        const r = await requestPlantAccess(plant.id);
        if (!r.ok) { setError(r.error); return; }
        setSent(true);
        router.refresh();
      })}>
        {busy ? 'Sending…' : `Request access to ${plant.name}`}
      </Button>
    </div>
  );
}
