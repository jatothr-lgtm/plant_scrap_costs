'use client';

import { useRef, useState } from 'react';
import { Camera, CheckCircle2, FileText, Loader2, Upload } from 'lucide-react';
import { hashFile, assessImage } from '@/lib/utils';
import { Alert, Button, Label } from '@/components/ui';

export interface PickedInvoice {
  file: File;
  hash: string;
  ext: string;
  preview: string | null;   // object URL for images; null for a PDF
  tip: string | null;       // photo-quality advice, never a block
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

  async function pick(file: File) {
    setChecking(true);
    try {
      let tip: string | null = null;
      if (file.type.startsWith('image/')) {
        const q = await assessImage(file).catch(() => null);
        if (q && !q.ok && q.reason) tip = q.reason.replace(/Take it again|retake it|Retake it/g, 'a clearer shot helps');
      }
      const hash = await hashFile(file);
      const ext = file.name.split('.').pop()?.toLowerCase() || (file.type === 'application/pdf' ? 'pdf' : 'jpg');
      onChange({
        file, hash, ext, tip,
        preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
      });
    } finally { setChecking(false); }
  }

  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';               // picking the same file again still fires
    if (f) void pick(f);
  }

  return (
    <div className="space-y-3">
      <Label>
        Invoice / receipt <span className="text-red-600">* required</span>
      </Label>

      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onPick} />
      <input ref={uploadRef} type="file" accept="image/*,application/pdf" className="hidden" onChange={onPick} />

      {checking ? (
        <div className="flex w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-brand-300 bg-brand-50/40 py-10 text-sm text-brand-800 dark:text-brand-200">
          <Loader2 className="h-4 w-4 animate-spin" /> Reading the image…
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
          </div>
          <Button type="button" variant="ghost" disabled={disabled} onClick={() => onChange(null)}>Change</Button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          {[
            { ref: cameraRef, Icon: Camera, title: 'Take photo', sub: 'Use the camera' },
            { ref: uploadRef, Icon: Upload, title: 'Upload', sub: 'Image or PDF' },
          ].map(({ ref, Icon, title, sub }) => (
            <button key={title} type="button" disabled={disabled} onClick={() => ref.current?.click()}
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

      {value?.tip && <Alert tone="amber">Tip: {value.tip}</Alert>}

      <p className="text-xs text-neutral-500">
        One invoice covers every item on this entry. It is required for scrap sales and expenses alike.
      </p>
    </div>
  );
}
