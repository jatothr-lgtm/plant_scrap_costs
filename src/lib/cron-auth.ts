import { timingSafeEqual } from 'node:crypto';

/**
 * True when the request comes from the scheduler. Vercel Cron sends
 * `Authorization: Bearer $CRON_SECRET`; an external scheduler can use
 * `$SYNC_SECRET`. With neither variable set, every request is refused.
 */
export function isScheduler(req: Request): boolean {
  const header = req.headers.get('authorization') ?? '';
  return [process.env.CRON_SECRET, process.env.SYNC_SECRET]
    .filter((s): s is string => !!s)
    .some((secret) => safeEqual(header, `Bearer ${secret}`));
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
