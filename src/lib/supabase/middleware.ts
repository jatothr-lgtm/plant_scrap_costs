import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

const PUBLIC = ['/login', '/register', '/pending', '/auth'];

// Machine endpoints called by the scheduler. They carry no user session and
// check their own bearer secret (src/lib/cron-auth.ts), so the login redirect
// must not swallow them.
const MACHINE = ['/api/sheets/sync', '/api/sheets/export', '/api/cron/'];

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (toSet) => {
          toSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          toSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options));
        },
      },
    },
  );

  const path = request.nextUrl.pathname;
  if (MACHINE.some((p) => path.startsWith(p))) return response;

  const { data: { user } } = await supabase.auth.getUser();
  const isPublic = PUBLIC.some((p) => path.startsWith(p));

  if (!user && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }

  // Whether the account is approved is checked once, by the app layout, which
  // sends a pending user to /pending; repeating that query here added a
  // database round trip to every request and every prefetch. The database
  // (RLS) refuses a pending user's reads and writes either way.

  return response;
}
