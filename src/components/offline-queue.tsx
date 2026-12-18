'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { CloudOff, RefreshCw, TriangleAlert, Check } from 'lucide-react';
import { flush, listQueue, remove, isOnline, type QueuedEntry } from '@/lib/offline';
import { sendBill } from '@/lib/send-bill';
import { Alert, Button } from '@/components/ui';

/**
 * Shows what is still waiting to reach the server, and replays it when the
 * device comes back. Mounted in the app shell so it is visible from any screen.
 */
function subscribeOnline(onChange: () => void) {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

function billTotal(payload: Record<string, unknown>) {
  const lines = (payload.lines ?? []) as { amount?: unknown }[];
  return lines.reduce((s, l) => s + (Number(l.amount) || 0), 0).toLocaleString('en-IN');
}

export function OfflineQueue() {
  const [queue, setQueue] = useState<QueuedEntry[]>([]);
  const online = useSyncExternalStore(subscribeOnline, isOnline, () => true);
  const [busy, setBusy] = useState(false);
  const [sentJustNow, setSentJustNow] = useState(0);

  const refresh = useCallback(async () => {
    try { setQueue(await listQueue()); } catch { /* no IndexedDB, nothing queued */ }
  }, []);

  const sync = useCallback(async () => {
    if (busy || !isOnline()) return;
    setBusy(true);
    try {
      const { sent } = await flush(send);
      setSentJustNow(sent);
      await refresh();
    } finally { setBusy(false); }
  }, [busy, refresh]);

  useEffect(() => {
    const first = setTimeout(() => { void refresh(); }, 0);
    const up = () => { void sync(); };
    window.addEventListener('online', up);
    const t = setInterval(() => { void refresh(); }, 15_000);
    return () => {
      window.removeEventListener('online', up);
      clearTimeout(first);
      clearInterval(t);
    };
  }, [refresh, sync]);

  const conflicts = queue.filter((q) => q.state === 'conflict');
  const waiting = queue.filter((q) => q.state !== 'conflict');

  if (online && !queue.length) {
    return sentJustNow > 0
      ? <Alert tone="green"><span className="flex items-center gap-2"><Check className="h-4 w-4" />
          {sentJustNow} offline {sentJustNow === 1 ? 'entry' : 'entries'} synced.</span></Alert>
      : null;
  }

  return (
    <div className="space-y-2">
      {!online && (
        <Alert tone="amber" title="Working offline">
          <span className="flex items-start gap-2">
            <CloudOff className="mt-0.5 h-4 w-4 shrink-0" />
            Entries are being saved on this phone and will be sent as soon as there is signal.
            Nothing is lost.
          </span>
        </Alert>
      )}

      {waiting.length > 0 && (
        <Alert tone="amber">
          <div className="flex flex-wrap items-center gap-2">
            <span>{waiting.length} {waiting.length === 1 ? 'entry' : 'entries'} waiting to be sent.</span>
            <Button type="button" variant="ghost" disabled={busy || !online}
                    onClick={() => void sync()} className="ml-auto">
              <RefreshCw className={busy ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} /> Sync now
            </Button>
          </div>
        </Alert>
      )}

      {conflicts.map((c) => (
        <Alert key={c.id} tone="red" title="This entry clashes with one already recorded">
          <span className="flex items-start gap-2">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {c.error}
              <span className="mt-1 block text-xs">
                {c.side === 'credit' ? 'Scrap sale' : 'Expense'} of ₹{billTotal(c.payload)} at {c.plantCode}.
                It is still here — decide what to do with it rather than losing it.
              </span>
            </span>
          </span>
          <div className="mt-2 flex gap-2">
            <Button type="button" variant="ghost"
                    onClick={async () => { await remove(c.id); await refresh(); }}>
              Discard this entry
            </Button>
          </div>
        </Alert>
      ))}
    </div>
  );
}

/** Replay one queued bill: lines -> image -> invoice row -> submit. */
async function send(entry: QueuedEntry) {
  if (!entry.image || !entry.imageHash) {
    return { ok: false as const, error: 'This entry has no invoice image. Discard it and record it again.', conflict: true };
  }
  const res = await sendBill({
    id: entry.id, side: entry.side, plantCode: entry.plantCode, payload: entry.payload,
    image: entry.image, imageHash: entry.imageHash, imageExt: entry.imageExt ?? 'jpg',
    capturedAt: entry.capturedAt ?? entry.queuedAt,
    gps: entry.gps,
  });
  return res.ok ? { ok: true as const } : { ok: false as const, error: res.error, conflict: res.conflict };
}
