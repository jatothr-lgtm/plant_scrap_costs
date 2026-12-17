import { createClient } from '@/lib/supabase/server';

/**
 * Settings live in the `app_settings` table, never in code: changing a tolerance
 * band or the draft purge window must not need a deploy (Decision 3).
 * These defaults are only a fallback for the first render after a cold start —
 * the database is the source of truth, and it enforces the bands itself.
 */
export interface OcrTolerance {
  accept_abs: number;
  accept_pct: number;
  warn_pct: number;
}

export const DEFAULT_TOLERANCE: OcrTolerance = {
  accept_abs: 1, accept_pct: 0.5, warn_pct: 5,
};

export interface AppSettings {
  ocr_tolerance: OcrTolerance;
  draft_purge_hours: number;
  override_monthly_cap: number;
  item_match_min_score: number;
  manual_entry_alert_pct: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
  ocr_tolerance: DEFAULT_TOLERANCE,
  draft_purge_hours: 24,
  override_monthly_cap: 5,
  item_match_min_score: 80,
  manual_entry_alert_pct: 20,
};

export async function loadSettings(): Promise<AppSettings> {
  const supabase = await createClient();
  const { data } = await supabase.from('app_settings').select('key, value');
  const out = { ...DEFAULT_SETTINGS };
  for (const row of data ?? []) {
    (out as Record<string, unknown>)[row.key] = row.value as unknown;
  }
  return out;
}
