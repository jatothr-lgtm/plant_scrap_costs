'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Check, Clock, Lock, ShieldX } from 'lucide-react';
import { requestPlantAccess } from '@/lib/actions';
import { Alert, Badge } from '@/components/ui';
import type { Plant, PlantAccessMap } from '@/lib/types';

/**
 * One tile per plant. A plant the user holds opens the expense screen; the
 * first click on any other plant asks the Admin for access, once.
 */
export function PlantTiles({ plants, access }: { plants: Plant[]; access: PlantAccessMap }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Record<string, boolean>>({});

  return (
    <div className="space-y-3">
      {error && <Alert tone="red">{error}</Alert>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {plants.map((p) => {
          const state = sent[p.id] ? 'pending' : access[p.id] ?? 'none';
          const base = 'flex h-full flex-col gap-2 rounded-xl border p-4 text-left transition min-h-24';
          if (state === 'granted') {
            return (
              <Link key={p.id} href="/debit"
                    className={`${base} border-brand-200 bg-brand-50/60 hover:border-brand-500 hover:shadow-sm dark:border-brand-800 dark:bg-brand-900/20`}>
                <span className="font-medium">{p.name}</span>
                <Badge tone="green"><Check className="mr-1 inline h-3 w-3" />Access</Badge>
              </Link>
            );
          }
          if (state === 'pending') {
            return (
              <div key={p.id} className={`${base} border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40`}>
                <span className="font-medium">{p.name}</span>
                <Badge tone="amber"><Clock className="mr-1 inline h-3 w-3" />Awaiting approval</Badge>
              </div>
            );
          }
          if (state === 'rejected') {
            return (
              <div key={p.id} className={`${base} border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/40`}>
                <span className="font-medium">{p.name}</span>
                <Badge tone="red"><ShieldX className="mr-1 inline h-3 w-3" />Declined</Badge>
              </div>
            );
          }
          return (
            <button key={p.id} type="button" disabled={busy}
                    className={`${base} border-neutral-200 bg-white hover:border-neutral-400 disabled:opacity-60 dark:border-neutral-800 dark:bg-neutral-950`}
                    onClick={() => start(async () => {
                      setError(null);
                      const r = await requestPlantAccess(p.id);
                      if (!r.ok) { setError(r.error); return; }
                      setSent((s) => ({ ...s, [p.id]: true }));
                      router.refresh();
                    })}>
              <span className="font-medium">{p.name}</span>
              <span className="flex items-center gap-1 text-xs text-neutral-500">
                <Lock className="h-3 w-3" />Tap to request access
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
