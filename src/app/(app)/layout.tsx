// Per-user data behind auth: never prerender this route.

import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { OfflineQueue } from '@/components/offline-queue';
import { UserMenu } from '@/components/user-menu';
import { DesktopNav, MobileNav, type NavItem } from '@/components/app-nav';
import { Logo } from '@/components/logo';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const { data: profile } = await supabase
    .from('profiles').select('*').eq('id', user.id).single();
  if (!profile || profile.status !== 'active') redirect('/pending');

  const isAdmin = profile.role === 'admin';
  const canApprove = isAdmin || profile.role === 'plant_head';
  const canEnter = profile.role !== 'viewer';

  const nav: (NavItem & { show: boolean })[] = [
    { key: 'dashboard', href: '/dashboard', label: 'Dashboard', short: 'Home', show: true },
    { key: 'credit', href: '/credit', label: 'Scrap Sale', short: 'Sale', show: canEnter },
    { key: 'debit', href: '/debit', label: 'Expenses', short: 'Expense', show: canEnter },
    { key: 'approvals', href: '/approvals', label: 'Approvals', short: 'Approve', show: canApprove },
    { key: 'access', href: '/admin/users', label: 'Plant access', short: 'Access', show: isAdmin },
    { key: 'items', href: '/admin/items', label: 'Items', short: 'Items', show: isAdmin },
    { key: 'overrides', href: '/admin/overrides', label: 'Overrides', short: 'Overrides', show: canApprove },
    { key: 'reports', href: '/admin/reports', label: 'Reports', short: 'Reports', show: canApprove },
  ];
  const items: NavItem[] = nav.filter((n) => n.show)
    .map((n) => ({ key: n.key, href: n.href, label: n.label, short: n.short }));

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-neutral-200/80 bg-white/90 backdrop-blur dark:border-neutral-800 dark:bg-neutral-950/90">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-6 px-4 sm:h-16 sm:px-6">
          <Link href="/dashboard" className="flex shrink-0 items-center gap-2" aria-label="Scrap Ledger home">
            <Logo />
            <span className="text-[15px] font-semibold tracking-tight">Scrap Ledger</span>
          </Link>
          <DesktopNav items={items} />
          <UserMenu name={profile.full_name} email={profile.email ?? user.email ?? ''} role={profile.role} />
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-5 px-4 pb-28 pt-5 sm:px-6 sm:pt-8 lg:pb-12">
        <OfflineQueue />
        {children}
      </main>

      <MobileNav items={items} />
    </div>
  );
}
export const instant = false;
