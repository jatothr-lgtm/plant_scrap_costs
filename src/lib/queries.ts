import { createClient } from '@/lib/supabase/server';
import type { Item, LedgerSide, Plant, Profile } from '@/lib/types';

export async function loadEntryContext(side: LedgerSide) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  const { data: profile } = await supabase
    .from('profiles').select('*').eq('id', user!.id).single();

  const { data: plants } = await supabase
    .from('plants').select('*').eq('is_active', true).order('name');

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
    plants: (plants ?? []) as Plant[],
    items: (items ?? []) as Item[],
    thresholds,
    canOverride: profile?.role === 'admin' || profile?.role === 'plant_head',
  };
}
