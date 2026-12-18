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

/** "18 Dec 2026, 02:32:05 pm IST" — India time, whatever the phone's zone. */
export function formatIstStamp(ms: number) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
  }).format(new Date(ms)) + ' IST';
}

/** "28.863412° N, 77.090611° E" */
export function formatLatLng(lat: number, lng: number) {
  return `${Math.abs(lat).toFixed(6)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lng).toFixed(6)}° ${lng >= 0 ? 'E' : 'W'}`;
}

/**
 * Burn the capture time and place into a camera photo, as a strip added
 * below it, so the proof carries them wherever the image goes. Best effort:
 * a photo the browser cannot decode (HEIC on some phones) is returned as it is.
 */
export async function stampPhoto(
  file: File, takenAt: number, where: { lat: number; lng: number } | null,
): Promise<File> {
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') return file;
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { return file; }
  try {
    const MAX_EDGE = 3200;   // plenty for OCR; keeps the upload well under the limit
    const scale = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
    const lines = [
      formatIstStamp(takenAt),
      where ? formatLatLng(where.lat, where.lng) : 'Location not available',
    ];
    const size = Math.max(14, Math.round(Math.min(w, h) * 0.032));
    const pad = Math.round(size * 0.6);
    const lineH = Math.round(size * 1.3);
    const boxH = pad * 2 + lineH * lines.length;

    // The strip goes below the photo, so it never hides part of the invoice.
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h + boxH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bmp, 0, 0, w, h);
    ctx.fillStyle = '#111111';
    ctx.fillRect(0, h, w, boxH);
    ctx.font = `600 ${size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'top';
    lines.forEach((t, i) => ctx.fillText(t, pad, h + pad + i * lineH, w - pad * 2));

    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
    if (!blob) return file;
    const base = file.name.replace(/\.[^.]+$/, '') || 'photo';
    return new File([blob], `${base}-stamped.jpg`, { type: 'image/jpeg', lastModified: takenAt });
  } catch { return file; } finally { bmp.close(); }
}
