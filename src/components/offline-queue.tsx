'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { CloudOff, RefreshCw, TriangleAlert, Check } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { createDraft, attachInvoice, submitTransaction } from '@/lib/actions';
import { flush, listQueue, remove, isOnline, type QueuedEntry } from '@/lib/offline';
import { invoicePath } from '@/lib/utils';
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
                {c.side === 'credit' ? 'Scrap sale' : 'Expense'} of ₹{String(c.payload.amount)} at {c.plantCode}.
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

/** Replay one queued entry: draft -> image -> invoice row -> submit. */
async function send(entry: QueuedEntry) {
  const draft = await createDraft(entry.side, entry.payload, entry.id);
  if (!draft.ok) return { ok: false as const, error: draft.error, conflict: draft.conflict };

  if (entry.image && entry.imageHash) {
    const supabase = createClient();
    const path = invoicePath(entry.plantCode, entry.id, entry.imageExt ?? 'jpg');
    const { error: upErr } = await supabase.storage
      .from('invoices').upload(path, entry.image, { upsert: true });
    if (upErr) return { ok: false as const, error: upErr.message };

    const attached = await attachInvoice({
      transaction_id: entry.id,
      storage_path: path,
      image_hash: entry.imageHash,
      captured_at: new Date(entry.queuedAt).toISOString(),
    });
    // the duplicate-hash check runs server-side on sync, exactly as intended
    if (!attached.ok && !attached.error.includes('already attached')) {
      return { ok: false as const, error: attached.error, conflict: attached.conflict };
    }
    if (!attached.ok && attached.conflict) {
      return { ok: false as const, error: attached.error, conflict: true };
    }
  }

  const submitted = await submitTransaction(entry.id);
  if (!submitted.ok) return { ok: false as const, error: submitted.error };
  return { ok: true as const };
}
