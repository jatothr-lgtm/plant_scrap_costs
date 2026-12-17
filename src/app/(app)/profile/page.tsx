// Per-user data behind auth: never prerender this route.

import { createClient } from '@/lib/supabase/server';
import { loadPlantAccess } from '@/lib/queries';
import { signOut } from '@/lib/actions';
import { Badge, Button, Card, CardBody, CardHeader } from '@/components/ui';
import { formatDate } from '@/lib/format';

const STATE = {
  granted: { tone: 'green', label: 'Access' },
  pending: { tone: 'amber', label: 'Awaiting approval' },
  rejected: { tone: 'red', label: 'Declined' },
  none: { tone: 'neutral', label: 'No access' },
} as const;

export default async function ProfilePage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const { data: profile } = await supabase
    .from('profiles').select('full_name, email, role, status, created_at').eq('id', user!.id).single();
  const { plants, access } = await loadPlantAccess();

  const rows: [string, React.ReactNode][] = [
    ['Name', profile?.full_name],
    ['Email', profile?.email ?? user!.email],
    ['Role', <Badge key="r" tone="blue">{String(profile?.role ?? '').replace('_', ' ')}</Badge>],
    ['Account', profile?.status],
    ['Member since', profile?.created_at ? formatDate(profile.created_at) : '—'],
  ];

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Profile</h1>

      <Card>
        <CardHeader><h2 className="font-semibold">Your details</h2></CardHeader>
        <CardBody>
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[10rem_1fr]">
            {rows.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-neutral-500">{k}</dt>
                <dd className="font-medium">{v}</dd>
              </div>
            ))}
          </dl>
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <h2 className="font-semibold">Plants</h2>
          <p className="mt-0.5 text-sm text-neutral-500">Request a plant from the Dashboard.</p>
        </CardHeader>
        <CardBody>
          <ul className="divide-y divide-neutral-100 text-sm dark:divide-neutral-900">
            {plants.map((p) => {
              const s = STATE[access[p.id] ?? 'none'];
              return (
                <li key={p.id} className="flex items-center justify-between py-2">
                  <span>{p.name}</span><Badge tone={s.tone}>{s.label}</Badge>
                </li>
              );
            })}
          </ul>
        </CardBody>
      </Card>

      <form action={signOut}>
        <Button type="submit" variant="ghost" className="text-red-600">Log out</Button>
      </form>
    </div>
  );
}
export const instant = false;
