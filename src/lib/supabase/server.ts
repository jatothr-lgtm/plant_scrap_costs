import { cache } from 'react';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { io } from 'next/cache';

export async function createClient() {
  const cookieStore = await cookies();
  // The Supabase client reads the clock (token expiry) as soon as it is used.
  // With partial prefetching, cookies() resolves during runtime prerenders too,
  // where a clock read is a prerender error; io() stops the prerender here so
  // everything Supabase does runs at request time only.
  await io();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: (toSet) => {
          try {
            toSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options));
          } catch {
            // called from a Server Component; middleware refreshes the session
          }
        },
      },
    },
  );
}

/**
 * The signed-in user, checked with the Auth server once per request. The
 * layout, the page and the shared loaders all ask for it; cache() makes that
 * one network call instead of one per caller.
 */
export const getCurrentUser = cache(async () => {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return user;
});

/** The signed-in user's profile row, read once per request. */
export const getCurrentProfile = cache(async () => {
  const user = await getCurrentUser();
  if (!user) return null;
  const supabase = await createClient();
  const { data } = await supabase.from('profiles').select('*').eq('id', user.id).single();
  return data;
});
