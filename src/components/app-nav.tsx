'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  BarChart3, CheckSquare, FileWarning, Home, IndianRupee, Menu, Package, ShieldCheck, Wallet, X,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';

export type NavKey = 'dashboard' | 'credit' | 'debit' | 'approvals' | 'access' | 'items' | 'overrides' | 'reports';
export interface NavItem { key: NavKey; href: string; label: string; short: string }

const ICONS: Record<NavKey, LucideIcon> = {
  dashboard: Home, credit: IndianRupee, debit: Wallet, approvals: CheckSquare,
  access: ShieldCheck, items: Package, overrides: FileWarning, reports: BarChart3,
};

const isActive = (path: string, href: string) => path === href || path.startsWith(`${href}/`);

/** Laptop: inline links in the top bar, the current page underlined. */
export function DesktopNav({ items }: { items: NavItem[] }) {
  const path = usePathname();
  return (
    <nav className="hidden h-full items-stretch gap-1 lg:flex" aria-label="Main">
      {items.map((n) => {
        const on = isActive(path, n.href);
        return (
          <Link key={n.href} href={n.href} aria-current={on ? 'page' : undefined}
                className={cn('relative flex items-center px-3 text-sm font-medium transition',
                  on ? 'text-brand-700 dark:text-brand-200'
                     : 'text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100')}>
            {n.label}
            {on && <span className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-brand-600" />}
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * Phone and tablet: a thumb-reach tab bar with the four main screens, and
 * "More" for the rest (admin screens) in a bottom sheet.
 */
export function MobileNav({ items }: { items: NavItem[] }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const [lastPath, setLastPath] = useState(path);
  if (path !== lastPath) { setLastPath(path); setOpen(false); }   // close on navigation

  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', esc);
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', esc); document.body.style.overflow = ''; };
  }, [open]);

  const primary = items.slice(0, 4);
  const rest = items.slice(4);
  const restActive = rest.some((n) => isActive(path, n.href));

  const tab = (on: boolean) => cn('flex flex-1 flex-col items-center justify-center gap-0.5 py-2 text-[11px] font-medium transition',
    on ? 'text-brand-700 dark:text-brand-200' : 'text-neutral-500 dark:text-neutral-400');

  return (
    <>
      <nav aria-label="Main"
           className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-neutral-200 bg-white/95 backdrop-blur lg:hidden dark:border-neutral-800 dark:bg-neutral-950/95">
        <div className="mx-auto flex max-w-lg">
          {primary.map((n) => {
            const Icon = ICONS[n.key];
            const on = isActive(path, n.href);
            return (
              <Link key={n.href} href={n.href} aria-current={on ? 'page' : undefined} className={tab(on)}>
                <span className={cn('flex h-7 w-12 items-center justify-center rounded-full transition', on && 'bg-brand-50 dark:bg-brand-900/30')}>
                  <Icon className="h-5 w-5" strokeWidth={on ? 2.25 : 1.75} />
                </span>
                {n.short}
              </Link>
            );
          })}
          {rest.length > 0 && (
            <button type="button" onClick={() => setOpen(true)} className={tab(restActive)} aria-haspopup="dialog">
              <span className={cn('flex h-7 w-12 items-center justify-center rounded-full', restActive && 'bg-brand-50 dark:bg-brand-900/30')}>
                <Menu className="h-5 w-5" />
              </span>
              More
            </button>
          )}
        </div>
      </nav>

      {open && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="More">
          <button type="button" aria-label="Close" onClick={() => setOpen(false)}
                  className="absolute inset-0 bg-neutral-950/40 backdrop-blur-[2px]" />
          <div className="pb-safe absolute inset-x-0 bottom-0 rounded-t-3xl bg-white shadow-2xl dark:bg-neutral-950">
            <div className="flex items-center justify-between px-5 pb-2 pt-4">
              <p className="text-sm font-semibold">More</p>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close"
                      className="flex h-9 w-9 items-center justify-center rounded-full hover:bg-neutral-100 dark:hover:bg-neutral-800">
                <X className="h-5 w-5" />
              </button>
            </div>
            <ul className="grid grid-cols-2 gap-2 px-4 pb-5">
              {rest.map((n) => {
                const Icon = ICONS[n.key];
                const on = isActive(path, n.href);
                return (
                  <li key={n.href}>
                    <Link href={n.href}
                          className={cn('flex items-center gap-3 rounded-2xl border p-4 text-sm font-medium',
                            on ? 'border-brand-200 bg-brand-50 text-brand-800 dark:border-brand-800 dark:bg-brand-900/30 dark:text-brand-100'
                               : 'border-neutral-200 dark:border-neutral-800')}>
                      <Icon className="h-5 w-5 shrink-0" /> {n.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </>
  );
}
