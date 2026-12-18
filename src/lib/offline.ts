'use client';

/**
 * Offline tolerance (section 10).
 *
 * Entry happens on the shop floor, where the signal drops. An entry made with no
 * connection is held in IndexedDB and replayed when the device comes back.
 *
 * Two things make the replay safe:
 *
 *   * the row's UUID is generated on the device, so a retry writes the same id
 *     and the second attempt is a no-op rather than a second expense;
 *   * the invoice image is kept as a blob with its SHA-256 alongside the entry.
 *     The duplicate-hash check still runs server-side on sync, and if it fires
 *     the queue surfaces a conflict for the user to resolve instead of dropping
 *     the entry on the floor.
 *
 * Nothing here is a control. The database enforces the rules whenever the row
 * finally lands; the queue only makes sure it lands.
 */

const DB_NAME = 'scrap-ledger';
const DB_VERSION = 1;
const STORE = 'pending-entries';

export type QueueState = 'pending' | 'syncing' | 'conflict' | 'done';

export interface QueuedEntry {
  id: string;                       // the transaction's UUID, made on the device
  side: 'credit' | 'debit';
  plantCode: string;
  payload: Record<string, unknown>;
  image?: Blob;
  imageHash?: string;
  imageExt?: string;
  state: QueueState;
  error?: string;
  queuedAt: number;
  /** A camera photo's own capture time and place. */
  capturedAt?: number;
  gps?: { lat: number; lng: number } | null;
  attempts: number;
}

export function newId(): string {
  return crypto.randomUUID();
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    t.oncomplete = () => db.close();
  });
}

export async function enqueue(entry: Omit<QueuedEntry, 'state' | 'queuedAt' | 'attempts'>) {
  await tx('readwrite', (s) => s.put({
    ...entry, state: 'pending' as QueueState, queuedAt: Date.now(), attempts: 0,
  }));
}

export async function listQueue(): Promise<QueuedEntry[]> {
  const all = await tx<QueuedEntry[]>('readonly', (s) => s.getAll() as IDBRequest<QueuedEntry[]>);
  return all.filter((e) => e.state !== 'done').sort((a, b) => a.queuedAt - b.queuedAt);
}

export async function update(id: string, patch: Partial<QueuedEntry>) {
  const cur = await tx<QueuedEntry | undefined>('readonly',
    (s) => s.get(id) as IDBRequest<QueuedEntry | undefined>);
  if (!cur) return;
  await tx('readwrite', (s) => s.put({ ...cur, ...patch }));
}

export async function remove(id: string) {
  await tx('readwrite', (s) => s.delete(id) as unknown as IDBRequest<undefined>);
}

export interface SyncOutcome {
  sent: number;
  conflicts: QueuedEntry[];
}

/**
 * Replay the queue. `send` is injected so this file stays free of Supabase and
 * can be unit-tested; it returns ok, or an error the server gave us.
 */
export async function flush(
  send: (e: QueuedEntry) => Promise<{ ok: true } | { ok: false; error: string; conflict?: boolean }>,
): Promise<SyncOutcome> {
  const queue = await listQueue();
  let sent = 0;
  const conflicts: QueuedEntry[] = [];

  for (const entry of queue) {
    if (entry.state === 'conflict') { conflicts.push(entry); continue; }
    await update(entry.id, { state: 'syncing', attempts: entry.attempts + 1 });
    const res = await send(entry);
    if (res.ok) {
      await remove(entry.id);
      sent += 1;
    } else if (res.conflict) {
      // e.g. the same image is already attached to another entry. Never dropped:
      // the user is shown the clash and decides.
      await update(entry.id, { state: 'conflict', error: res.error });
      conflicts.push({ ...entry, state: 'conflict', error: res.error });
    } else {
      await update(entry.id, { state: 'pending', error: res.error });
    }
  }
  return { sent, conflicts };
}

export function isOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}
