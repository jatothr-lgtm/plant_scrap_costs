'use client';

import { useRef, useState } from 'react';
import { Camera, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { hashFile, assessImage, invoicePath, capturePosition } from '@/lib/utils';
import { isOnline } from '@/lib/offline';
import { attachInvoice } from '@/lib/actions';
import { Alert, Button, Label } from '@/components/ui';

type State = 'idle' | 'checking' | 'uploading' | 'ocr' | 'done' | 'error';

export interface CapturedInvoice {
  /** null when the device is offline: the image is held locally until it syncs. */
  invoiceId: string | null;
  storagePath: string | null;
  hash: string;
  file?: File;
  ext?: string;
}

/**
 * FR-3: proof of payment. The entry cannot be submitted until this succeeds.
 * Quality gates run on the device BEFORE upload so a bad photo never reaches storage.
 */
export function InvoiceCapture({
  transactionId, plantCode, onCaptured,
}: {
  transactionId: string | null;
  plantCode: string;
  onCaptured: (c: CapturedInvoice) => void;
}) {
  const [state, setState] = useState<State>('idle');
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function handleFile(file: File) {
    setError(null);

    if (!transactionId) {
      setError('Fill in the entry first, then attach the invoice.');
      setState('error');
      return;
    }

    try {
      setState('checking');

      // Gates 1-3 — sharpness, resolution, all four corners in frame.
      // A PDF is already a document; the gates apply to camera captures.
      if (file.type.startsWith('image/')) {
        const quality = await assessImage(file);
        if (!quality.ok) {
          setError(quality.reason ?? 'This photo cannot be used as proof. Retake it.');
          setState('error');
          return;
        }
      }

      // Gate 4 — duplicate image, checked server-side on insert.
      const hash = await hashFile(file);
      const where = await capturePosition();

      const ext = file.name.split('.').pop()?.toLowerCase() ?? 'jpg';

      // Offline: the proof is still mandatory, it just travels with the entry.
      // The image and its hash are held on the device and replayed on sync, where
      // the duplicate-hash check runs exactly as it would have done now.
      if (!isOnline()) {
        setPreview(URL.createObjectURL(file));
        onCaptured({ invoiceId: null, storagePath: null, hash, file, ext });
        setState('done');
        return;
      }

      setState('uploading');
      const supabase = createClient();
      const path = invoicePath(plantCode, transactionId, ext);

      const { error: upErr } = await supabase.storage
        .from('invoices').upload(path, file, { upsert: false });
      if (upErr) throw new Error(upErr.message);

      const result = await attachInvoice({
        transaction_id: transactionId,
        storage_path: path,
        image_hash: hash,
        captured_at: new Date().toISOString(),
        gps_lat: where?.lat,
        gps_lng: where?.lng,
      });

      if (!result.ok) {
        // roll the orphaned object back so a rejected hash does not leave litter
        await supabase.storage.from('invoices').remove([path]);
        setError(result.error);
        setState('error');
        return;
      }

      setPreview(URL.createObjectURL(file));
      setState('ocr');

      // OCR runs asynchronously; the form polls invoices.ocr_status
      void fetch('/api/ocr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ invoiceId: result.id, storagePath: path }),
      }).catch(() => undefined);

      onCaptured({ invoiceId: result.id!, storagePath: path, hash, file, ext });
      setState('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Upload failed.');
      setState('error');
    }
  }

  const busy = state === 'checking' || state === 'uploading' || state === 'ocr';

  return (
    <div className="space-y-3">
      <Label>
        Invoice / receipt photo <span className="text-red-600">* required</span>
      </Label>

      <input
        ref={fileRef}
        type="file"
        accept="image/*,application/pdf"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleFile(f);
        }}
      />

      {state !== 'done' && (
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          className="w-full border-dashed py-8"
        >
          {busy
            ? <><Loader2 className="h-4 w-4 animate-spin" />
                {state === 'checking' ? 'Checking image quality…'
                  : state === 'uploading' ? 'Uploading…' : 'Reading invoice…'}</>
            : <><Camera className="h-4 w-4" /> Capture invoice</>}
        </Button>
      )}

      {state === 'done' && (
        <div className="flex items-center gap-3 rounded-lg border border-green-300 bg-green-50 p-3 dark:border-green-900 dark:bg-green-950/40">
          {preview && <img src={preview} alt="Captured invoice" className="h-16 w-16 rounded object-cover" />}
          <div className="flex-1 text-sm">
            <p className="flex items-center gap-1.5 font-medium text-green-900 dark:text-green-200">
              <CheckCircle2 className="h-4 w-4" /> Invoice attached
            </p>
            <p className="text-green-800 dark:text-green-300">
              {isOnline()
                ? 'Reading the fields from it now.'
                : 'Held on this phone with the entry — both will be sent when there is signal.'}
            </p>
          </div>
          <Button type="button" variant="ghost" onClick={() => { setState('idle'); setPreview(null); }}>
            Replace
          </Button>
        </div>
      )}

      {error && (
        <Alert tone="red" title="Cannot use this image">
          <span className="flex items-start gap-1.5"><XCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</span>
        </Alert>
      )}

      <p className="text-xs text-neutral-500">
        Every entry needs proof of payment — this applies to scrap sales as well as expenses.
      </p>
    </div>
  );
}
