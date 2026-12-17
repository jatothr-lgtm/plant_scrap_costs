// Per-user data behind auth: never prerender this route.

import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { AdminAccess, type AccessRequestRow } from '@/components/admin-access';
import { Badge, Card, CardBody, CardHeader } from '@/components/ui';

type One<T> = T | T[] | null;
const one = <T,>(v: One<T>): T | null => (Array.isArray(v) ? v[0] ?? null : v);

export default async function AdminUsersPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const { data: me } = await supabase.from('profiles').select('role').eq('id', user!.id).single();
  if (me?.role !== 'admin') redirect('/dashboard');

  const [{ data: reqs }, { data: people }] = await Promise.all([
    supabase.from('plant_access_requests')
      .select('id, requested_at, plants(name), profiles!plant_access_requests_user_id_fkey(email, full_name, role)')
      .eq('status', 'pending').order('requested_at'),
    supabase.from('profiles')
      .select('id, email, full_name, role, status, user_plants(plants(name))')
      .neq('id', '00000000-0000-0000-0000-0000000000aa')
      .order('created_at', { ascending: false }),
  ]);

  const requests: AccessRequestRow[] = (reqs ?? []).map((r) => {
    const plant = one(r.plants as One<{ name: string }>);
    const who = one(r.profiles as One<{ email: string; full_name: string; role: string }>);
    return {
      id: r.id, requested_at: r.requested_at,
      plant_name: plant?.name ?? '—',
      user_email: who?.email ?? '—', user_name: who?.full_name ?? '—', user_role: who?.role ?? 'data_entry',
    };
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Plant access</h1>
        <p className="mt-1 text-sm text-neutral-500">
          Anyone can register and sign in. A user asks for a plant the first time they pick it, and
          sees nothing of that plant until you approve here.
        </p>
      </div>

      <AdminAccess requests={requests} />

      <Card>
        <CardHeader><h2 className="font-semibold">Everyone registered</h2></CardHeader>
        <CardBody className="overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead className="border-b border-neutral-200 text-left text-neutral-500 dark:border-neutral-800">
              <tr>
                <th className="px-5 py-2.5 font-medium">User</th>
                <th className="px-5 py-2.5 font-medium">Role</th>
                <th className="px-5 py-2.5 font-medium">Plants</th>
              </tr>
            </thead>
            <tbody>
              {(people ?? []).map((p) => {
                const plants = ((p.user_plants ?? []) as { plants: One<{ name: string }> }[])
                  .map((up) => one(up.plants)?.name).filter(Boolean).join(', ');
                return (
                  <tr key={p.id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                    <td className="px-5 py-2.5">
                      <p className="font-medium">{p.full_name}</p>
                      <p className="text-xs text-neutral-500">{p.email}</p>
                    </td>
                    <td className="px-5 py-2.5">
                      <Badge tone={p.role === 'admin' ? 'blue' : 'neutral'}>{String(p.role).replace('_', ' ')}</Badge>
                      {p.status !== 'active' && <Badge tone="red">{p.status}</Badge>}
                    </td>
                    <td className="px-5 py-2.5 text-neutral-600 dark:text-neutral-400">{plants || '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardBody>
      </Card>
    </div>
  );
}
export const instant = false;
