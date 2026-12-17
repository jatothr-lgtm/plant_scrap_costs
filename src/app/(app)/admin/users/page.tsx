// Per-user data behind auth: never prerender this route.

import { createClient } from '@/lib/supabase/server';
import { AdminUsers } from '@/components/admin-users';
import type { Plant, Profile } from '@/lib/types';

export default async function AdminUsersPage() {
  const supabase = await createClient();
  const { data: pending } = await supabase
    .from('profiles').select('*').eq('status', 'pending').order('created_at');
  const { data: plants } = await supabase
    .from('plants').select('*').order('name');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Registrations</h1>
        <p className="mt-1 text-sm text-neutral-500">
          Nobody can sign in until you approve them here and assign a plant.
        </p>
      </div>
      <AdminUsers pending={(pending ?? []) as Profile[]} plants={(plants ?? []) as Plant[]} />
    </div>
  );
}
export const instant = false;
