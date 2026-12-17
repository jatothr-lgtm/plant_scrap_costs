'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, LogOut, User } from 'lucide-react';
import { signOut } from '@/lib/actions';

/** Name + role in the header; click for Profile and Log out. */
export function UserMenu({ name, email, role }: { name: string; email: string; role: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape'
          : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const initial = (name || email).trim().charAt(0).toUpperCase();

  return (
    <div ref={box} className="relative ml-auto shrink-0">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}
              className="flex items-center gap-2 rounded-full py-1 pl-1 pr-2 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800">
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-100 text-xs font-semibold text-brand-800 dark:bg-brand-900/50 dark:text-brand-100">
          {initial}
        </span>
        <span className="hidden max-w-[10rem] truncate font-medium text-neutral-700 md:inline dark:text-neutral-300">{name}</span>
        <span className="hidden rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-medium capitalize text-neutral-600 sm:inline dark:bg-neutral-800 dark:text-neutral-300">
          {role.replace('_', ' ')}
        </span>
        <ChevronDown className="h-4 w-4 text-neutral-500" />
      </button>

      {open && (
        <div role="menu"
             className="absolute right-0 z-50 mt-2 w-64 overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-lg dark:border-neutral-800 dark:bg-neutral-950">
          <div className="border-b border-neutral-100 px-4 py-3 dark:border-neutral-900">
            <p className="truncate text-sm font-medium">{name}</p>
            <p className="truncate text-xs text-neutral-500">{email}</p>
            <p className="mt-1 text-xs font-medium capitalize text-brand-700 dark:text-brand-200">{role.replace('_', ' ')}</p>
          </div>
          <Link href="/profile" role="menuitem" onClick={() => setOpen(false)}
                className="flex items-center gap-2 px-4 py-2.5 text-sm hover:bg-neutral-50 dark:hover:bg-neutral-900">
            <User className="h-4 w-4" /> Profile
          </Link>
          <form action={signOut}>
            <button type="submit" role="menuitem"
                    className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40">
              <LogOut className="h-4 w-4" /> Log out
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
