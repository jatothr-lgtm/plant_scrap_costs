// Per-user data behind auth: never prerender this route.

import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { Badge } from '@/components/ui';
import { OfflineQueue } from '@/components/offline-queue';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const { data: profile } = await supabase
    .from('profiles').select('*').eq('id', user.id).single();
  if (!profile || profile.status !== 'active') redirect('/pending');

  const isAdmin = profile.role === 'admin';
  const canApprove = isAdmin || profile.role === 'plant_head';

  const nav = [
    { href: '/dashboard', label: 'Dashboard', show: true },
    { href: '/credit', label: 'Scrap Sale', show: profile.role !== 'viewer' },
    { href: '/debit', label: 'Expenses', show: profile.role !== 'viewer' },
    { href: '/approvals', label: 'Approvals', show: canApprove },
    { href: '/admin/users', label: 'Plant access', show: isAdmin },
    { href: '/admin/items', label: 'Items', show: isAdmin },
    { href: '/admin/overrides', label: 'Overrides', show: canApprove },
    { href: '/admin/reports', label: 'Reports', show: canApprove },
  ].filter((n) => n.show);

  return (
    <div className="min-h-screen bg-neutral-50 dark:bg-neutral-900">
      <header className="border-b border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <Link href="/dashboard" className="font-semibold">Scrap Ledger</Link>
          <nav className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {nav.map((n) => (
              <Link key={n.href} href={n.href}
                    className="text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100">
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2 text-sm">
            <span className="text-neutral-500">{profile.full_name}</span>
            <Badge tone="blue">{profile.role.replace('_', ' ')}</Badge>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl space-y-4 px-4 py-6">
        <OfflineQueue />
        {children}
      </main>
    </div>
  );
}
export const instant = false;
