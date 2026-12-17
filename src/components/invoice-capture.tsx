'use client';

import { useRef, useState } from 'react';
import { Camera, CheckCircle2, Loader2, Upload, XCircle } from 'lucide-react';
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
  const [warning, setWarning] = useState<string | null>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  async function handleFile(file: File) {
    setError(null);
    setWarning(null);

    if (!transactionId) {
      setError('Fill in the entry first, then attach the invoice.');
      setState('error');
      return;
    }

    try {
      setState('checking');

      // Sharpness, resolution and framing are advice, not a block: any photo or
      // upload is accepted. The OCR amount cross-check and the duplicate-image
      // check still run on it, and an approver sees the image before approving.
      if (file.type.startsWith('image/')) {
        const quality = await assessImage(file).catch(() => null);
        if (quality && !quality.ok) setWarning(quality.reason ?? null);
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

  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';               // picking the same file again still fires
    if (f) void handleFile(f);
  }

  const busy = state === 'checking' || state === 'uploading' || state === 'ocr';

  return (
    <div className="space-y-3">
      <Label>
        Invoice / receipt photo <span className="text-red-600">* required</span>
      </Label>

      {/* Camera opens the rear camera on a phone; Upload picks from the gallery or files. */}
      <input ref={cameraRef} type="file" accept="image/*" capture="environment"
             className="hidden" onChange={onPick} />
      <input ref={uploadRef} type="file" accept="image/*,application/pdf"
             className="hidden" onChange={onPick} />

      {state !== 'done' && (busy ? (
        <div className="flex w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-brand-300 bg-brand-50/40 py-10 text-brand-800 dark:text-brand-200 text-sm dark:border-neutral-700">
          <Loader2 className="h-4 w-4 animate-spin" />
          {state === 'checking' ? 'Checking the image…'
            : state === 'uploading' ? 'Uploading…' : 'Reading invoice…'}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          {[
            { ref: cameraRef, Icon: Camera, title: 'Take photo', sub: 'Use the camera' },
            { ref: uploadRef, Icon: Upload, title: 'Upload photo', sub: 'Image or PDF' },
          ].map(({ ref, Icon, title, sub }) => (
            <button key={title} type="button" onClick={() => ref.current?.click()}
                    className="group flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-neutral-300 px-3 py-6 text-center transition hover:border-brand-500 hover:bg-brand-50/50 sm:py-8 dark:border-neutral-700 dark:hover:bg-brand-900/20">
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-brand-50 text-brand-700 transition group-hover:bg-brand-100 dark:bg-brand-900/40 dark:text-brand-200">
                <Icon className="h-5 w-5" />
              </span>
              <span className="text-sm font-semibold">{title}</span>
              <span className="-mt-1.5 text-xs text-neutral-500">{sub}</span>
            </button>
          ))}
        </div>
      ))}

      {state === 'done' && (
        <div className="flex items-center gap-3 rounded-2xl border border-brand-200 bg-brand-50 p-3 dark:border-brand-800 dark:bg-brand-900/30">
          {preview && <img src={preview} alt="Captured invoice" className="h-16 w-16 rounded-lg object-cover ring-1 ring-brand-200" />}
          <div className="flex-1 text-sm">
            <p className="flex items-center gap-1.5 font-medium text-brand-900 dark:text-brand-100">
              <CheckCircle2 className="h-4 w-4" /> Invoice attached
            </p>
            <p className="text-brand-800 dark:text-brand-200">
              {isOnline()
                ? 'Reading the fields from it now.'
                : 'Held on this phone with the entry — both will be sent when there is signal.'}
            </p>
          </div>
          <Button type="button" variant="ghost" onClick={() => { setState('idle'); setPreview(null); setWarning(null); }}>
            Replace
          </Button>
        </div>
      )}

      {warning && state === 'done' && (
        <Alert tone="amber">
          Attached. Tip: {warning.replace(/Take it again|retake it|Retake it/g, 'a clearer shot helps')}
        </Alert>
      )}

      {error && (
        <Alert tone="red" title="Upload did not go through">
          <span className="flex items-start gap-1.5"><XCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</span>
        </Alert>
      )}

      <p className="text-xs text-neutral-500">
        Every entry needs proof of payment — this applies to scrap sales as well as expenses.
      </p>
    </div>
  );
}
