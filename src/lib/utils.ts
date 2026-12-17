import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** SHA-256 of the file bytes: the duplicate-image check (FR-3 step 3). */
export async function hashFile(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Reject a blurred frame before it is uploaded (FR-3 step 2).
 * Variance of the Laplacian: a sharp image has high edge energy, a blurred one does not.
 */
export async function blurScore(file: File): Promise<number> {
  const bitmap = await createImageBitmap(file);
  const w = Math.min(bitmap.width, 800);
  const h = Math.round((w / bitmap.width) * bitmap.height);
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  const grey = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    grey[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }

  let sum = 0, sumSq = 0, n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap =
        -4 * grey[i] + grey[i - 1] + grey[i + 1] + grey[i - w] + grey[i + w];
      sum += lap; sumSq += lap * lap; n++;
    }
  }
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

export const BLUR_THRESHOLD = 100;
export const MIN_PIXELS = 1_000_000;      // ~1 MP: below this a printed total is mush
export const MIN_EDGE = 800;              // and neither side may be tiny

export interface QualityReport {
  ok: boolean;
  blur: number;
  width: number;
  height: number;
  cornersVisible: boolean;
  reason?: string;
}

/**
 * The on-device quality gates (capture step 2), run before anything is
 * uploaded: an unreadable total is worse than no photo, because it looks like
 * proof and is not.
 *
 *  1. sharpness   — variance of the Laplacian
 *  2. resolution  — enough pixels for the printed figures to survive
 *  3. framing     — all four document corners inside the frame
 *
 * The framing test is a heuristic: the document is separated from the
 * background by brightness, and the gate asks for a margin of background on
 * every side, so a receipt whose corner is cut off is sent back for a retake.
 * OCR is the real reader; this only stops the obvious failures at the camera.
 */
export async function assessImage(file: File): Promise<QualityReport> {
  const bitmap = await createImageBitmap(file);
  const width = bitmap.width;
  const height = bitmap.height;

  const w = Math.min(width, 800);
  const h = Math.max(1, Math.round((w / width) * height));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  const grey = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    grey[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }

  // 1 — sharpness
  let sum = 0, sumSq = 0, n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = -4 * grey[i] + grey[i - 1] + grey[i + 1] + grey[i - w] + grey[i + w];
      sum += lap; sumSq += lap * lap; n++;
    }
  }
  const blur = sumSq / n - (sum / n) ** 2;

  // 3 — framing: how much of each border strip belongs to the document
  let mean = 0;
  for (let i = 0; i < grey.length; i++) mean += grey[i];
  mean /= grey.length;
  const isPaper = (i: number) => grey[i] > mean;       // paper is the brighter side

  const strip = Math.max(2, Math.round(Math.min(w, h) * 0.04));
  const edgeShare = (pixels: number[]) =>
    pixels.filter((i) => isPaper(i)).length / Math.max(1, pixels.length);

  const top: number[] = [], bottom: number[] = [], left: number[] = [], right: number[] = [];
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < strip; y++) { top.push(y * w + x); bottom.push((h - 1 - y) * w + x); }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < strip; x++) { left.push(y * w + x); right.push(y * w + (w - 1 - x)); }
  }
  // A document that runs off the frame fills its border strip with paper.
  const cut = [top, bottom, left, right].filter((s) => edgeShare(s) > 0.9).length;
  const paperShare = (() => {
    let c = 0;
    for (let i = 0; i < grey.length; i++) if (isPaper(i)) c++;
    return c / grey.length;
  })();
  const cornersVisible = cut === 0 && paperShare > 0.15;

  const report: QualityReport = { ok: true, blur, width, height, cornersVisible };

  if (width * height < MIN_PIXELS || Math.min(width, height) < MIN_EDGE) {
    return { ...report, ok: false,
      reason: `This photo is only ${width}x${height}. Take it again with the camera, close enough to read the total.` };
  }
  if (blur < BLUR_THRESHOLD) {
    return { ...report, ok: false,
      reason: `The photo is too blurred to use as proof (sharpness ${Math.round(blur)}, need ${BLUR_THRESHOLD}). Hold steady and retake it.` };
  }
  if (!cornersVisible) {
    return { ...report, ok: false,
      reason: 'Part of the invoice is outside the frame. Step back so all four corners are visible, then retake it.' };
  }
  return report;
}

/** Where the entry was made. Best effort: a refused prompt never blocks a record. */
export function capturePosition(): Promise<{ lat: number; lng: number } | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (v: { lat: number; lng: number } | null) => resolve(v);
    navigator.geolocation.getCurrentPosition(
      (p) => done({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => done(null),
      { timeout: 4000, maximumAge: 300_000 },
    );
  });
}

export function invoicePath(plantCode: string, txnId: string, ext: string, hash?: string) {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  // The image's own hash in the name: a retry with a different photo never
  // collides with the first upload (objects cannot be overwritten).
  const tag = hash ? `-${hash.slice(0, 12)}` : '';
  return `${plantCode}/${yyyy}/${mm}/${txnId}${tag}.${ext}`;
}
