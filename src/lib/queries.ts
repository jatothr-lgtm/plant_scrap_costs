import { cache } from 'react';
import { createClient, getCurrentUser, getCurrentProfile } from '@/lib/supabase/server';
import type { Item, LedgerSide, Plant, PlantAccessMap, Profile } from '@/lib/types';

/**
 * Every active plant, and where the signed-in user stands with each: granted
 * (in user_plants), a request pending or rejected, or never asked. Admins hold
 * every plant.
 */
export const loadPlantAccess = cache(async () => {
  const supabase = await createClient();
  const user = await getCurrentUser();
  const [profile, { data: plants }, { data: mine }, { data: requests }] = await Promise.all([
    getCurrentProfile(),
    supabase.from('plants').select('*').eq('is_active', true).order('name'),
    supabase.from('user_plants').select('plant_id').eq('user_id', user!.id),
    supabase.from('plant_access_requests').select('plant_id, status').eq('user_id', user!.id),
  ]);
  const isAdmin = profile?.role === 'admin';
  const held = new Set((mine ?? []).map((r) => r.plant_id));
  const asked = new Map((requests ?? []).map((r) => [r.plant_id, r.status as 'pending' | 'approved' | 'rejected']));
  const access: PlantAccessMap = {};
  for (const p of plants ?? []) {
    if (isAdmin || held.has(p.id)) access[p.id] = 'granted';
    else if (asked.get(p.id) === 'pending') access[p.id] = 'pending';
    else if (asked.get(p.id) === 'rejected') access[p.id] = 'rejected';
    else access[p.id] = 'none';
  }
  return { plants: (plants ?? []) as Plant[], access };
});

export async function loadEntryContext(side: LedgerSide) {
  const supabase = await createClient();
  const [profile, { plants, access }] = await Promise.all([getCurrentProfile(), loadPlantAccess()]);

  // Only approved items are selectable (FR-7).
  const { data: items } = await supabase
    .from('items')
    .select('*, categories(*)')
    .eq('ledger_side', side)
    .eq('is_active', true)
    .not('approved_by', 'is', null)
    .order('canonical_name');

  const { data: thresholdRows } = await supabase
    .from('category_thresholds').select('category_id, threshold_inr');

  const thresholds = Object.fromEntries(
    (thresholdRows ?? []).map((t) => [t.category_id, Number(t.threshold_inr)]),
  ) as Record<string, number>;

  return {
    profile: profile as Profile,
    plants,
    access,
    items: (items ?? []) as Item[],
    thresholds,
    canOverride: profile?.role === 'admin' || profile?.role === 'plant_head',
  };
}
