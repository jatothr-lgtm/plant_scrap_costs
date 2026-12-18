'use client';

import { useRef, useState } from 'react';
import { Camera, CheckCircle2, FileText, Loader2, MapPin, Upload } from 'lucide-react';
import { hashFile, assessImage, capturePosition, stampPhoto, formatIstStamp, formatLatLng } from '@/lib/utils';
import { Alert, Button, Label } from '@/components/ui';

const MAX_BYTES = 25 * 1024 * 1024;   // matches the storage bucket's limit

/** Photos the browser can show and measure; everything else gets a file icon. */
function isPreviewable(f: File) {
  return /^image\/(jpeg|png|webp|gif|bmp|avif)$/.test(f.type);
}

/** A safe, short file extension for the storage path, whatever the file is. */
function fileExt(f: File) {
  const fromName = f.name.includes('.') ? f.name.split('.').pop()!.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  if (fromName && fromName.length <= 8) return fromName;
  const fromType = f.type.split('/')[1]?.replace(/[^a-z0-9]/g, '').slice(0, 8);
  return fromType || 'bin';
}

export interface PickedInvoice {
  file: File;
  hash: string;
  ext: string;
  preview: string | null;   // object URL for photos; null for PDFs and other files
  tip: string | null;       // photo-quality advice, never a block
  /** Set for camera photos: when and where it was taken, also burnt into the image. */
  capturedAt?: number;
  gps?: { lat: number; lng: number } | null;
  stamped?: boolean;
}

/**
 * FR-3: proof of payment, required on every entry — scrap sales and expenses,
 * one line or many. The image is chosen here and sent with the entry on Submit,
 * so an entry can never reach the approver without it.
 */
export function InvoiceCapture({ value, onChange, disabled }: {
  value: PickedInvoice | null;
  onChange: (v: PickedInvoice | null) => void;
  disabled?: boolean;
}) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Asked for when the camera opens, so the fix is ready when the photo is. */
  const positionRef = useRef<Promise<{ lat: number; lng: number } | null> | null>(null);

  async function pick(original: File, fromCamera = false) {
    let file = original;
    setError(null);
    if (file.size > MAX_BYTES) {
      setError(`This file is ${(file.size / 1048576).toFixed(1)} MB. The limit is 25 MB — send a smaller copy or a photo of the invoice.`);
      return;
    }
    if (file.size === 0) { setError('This file is empty. Pick the invoice again.'); return; }
    setChecking(true);
    try {
      // Photo-quality advice only — any file is accepted and stored as proof.
      let tip: string | null = null;
      if (isPreviewable(file)) {
        const q = await assessImage(file).catch(() => null);
        if (q && !q.ok && q.reason) tip = q.reason.replace(/Take it again|retake it|Retake it/g, 'a clearer shot helps');
      }
      // A photo taken here carries its time and place, written onto the image.
      let stamp: Pick<PickedInvoice, 'capturedAt' | 'gps' | 'stamped'> = {};
      if (fromCamera && file.type.startsWith('image/')) {
        const takenAt = Date.now();
        const gps = await (positionRef.current ?? capturePosition());
        positionRef.current = null;
        const out = await stampPhoto(file, takenAt, gps);
        stamp = { capturedAt: takenAt, gps, stamped: out !== file };
        file = out;
      }
      const hash = await hashFile(file);
      onChange({
        file, hash, ext: fileExt(file), tip, ...stamp,
        preview: isPreviewable(file) ? URL.createObjectURL(file) : null,
      });
    } catch {
      setError('This file could not be opened. Try another copy of the invoice.');
    } finally { setChecking(false); }
  }

  function onPick(e: React.ChangeEvent<HTMLInputElement>, fromCamera = false) {
    const f = e.target.files?.[0];
    e.target.value = '';               // picking the same file again still fires
    if (f) void pick(f, fromCamera);
  }

  return (
    <div className="space-y-3">
      <Label>
        Invoice / receipt <span className="text-red-600">* required</span>
      </Label>

      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden"
             onChange={(e) => onPick(e, true)} />
      <input ref={uploadRef} type="file" className="hidden" onChange={(e) => onPick(e)} />

      {checking ? (
        <div className="flex w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-brand-300 bg-brand-50/40 py-10 text-sm text-brand-800 dark:text-brand-200">
          <Loader2 className="h-4 w-4 animate-spin" /> Preparing the file…
        </div>
      ) : value ? (
        <div className="flex items-center gap-3 rounded-2xl border border-brand-200 bg-brand-50 p-3 dark:border-brand-800 dark:bg-brand-900/30">
          {value.preview
            // eslint-disable-next-line @next/next/no-img-element -- a local object URL, not an optimisable asset
            ? <img src={value.preview} alt="Chosen invoice" className="h-16 w-16 rounded-lg object-cover ring-1 ring-brand-200" />
            : <span className="flex h-16 w-16 items-center justify-center rounded-lg bg-white ring-1 ring-brand-200 dark:bg-neutral-900"><FileText className="h-6 w-6 text-brand-700" /></span>}
          <div className="min-w-0 flex-1 text-sm">
            <p className="flex items-center gap-1.5 font-medium text-brand-900 dark:text-brand-100">
              <CheckCircle2 className="h-4 w-4 shrink-0" /> Invoice ready
            </p>
            <p className="truncate text-brand-800 dark:text-brand-200">{value.file.name}</p>
            {value.capturedAt && (
              <p className="mt-0.5 flex items-start gap-1 text-xs text-brand-800/80 dark:text-brand-200/80">
                <MapPin className="mt-px h-3 w-3 shrink-0" />
                <span>
                  {formatIstStamp(value.capturedAt)}
                  {' · '}{value.gps ? formatLatLng(value.gps.lat, value.gps.lng) : 'location not available'}
                </span>
              </p>
            )}
          </div>
          <Button type="button" variant="ghost" disabled={disabled} onClick={() => onChange(null)}>Change</Button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          {[
            { ref: cameraRef, Icon: Camera, title: 'Take photo', sub: 'Use the camera' },
            { ref: uploadRef, Icon: Upload, title: 'Upload', sub: 'Photo, PDF or any file' },
          ].map(({ ref, Icon, title, sub }) => (
            <button key={title} type="button" disabled={disabled}
                    onClick={() => {
                      if (ref === cameraRef) positionRef.current = capturePosition();
                      ref.current?.click();
                    }}
                    className="group flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-neutral-300 px-3 py-6 text-center transition hover:border-brand-500 hover:bg-brand-50/50 disabled:opacity-50 sm:py-8 dark:border-neutral-700 dark:hover:bg-brand-900/20">
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-brand-50 text-brand-700 transition group-hover:bg-brand-100 dark:bg-brand-900/40 dark:text-brand-200">
                <Icon className="h-5 w-5" />
              </span>
              <span className="text-sm font-semibold">{title}</span>
              <span className="-mt-1.5 text-xs text-neutral-500">{sub}</span>
            </button>
          ))}
        </div>
      )}

      {error && <Alert tone="red">{error}</Alert>}
      {value?.tip && <Alert tone="amber">Tip: {value.tip}</Alert>}

      <p className="text-xs text-neutral-500">
        One invoice covers every item on this entry, required for scrap sales and expenses alike. JPG, PNG, HEIC, PDF or any other file up to 25 MB is kept as proof, even if the amount cannot be read from it. Photos taken with the camera are stamped with the date, time and location (allow location access when asked).
      </p>
    </div>
  );
}
