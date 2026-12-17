'use server';

import { createClient as createServiceClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { registerSchema } from '@/lib/validation/schemas';

export type RegisterResult =
  | { ok: true }
  | { ok: false; error: string; alreadyRegistered?: boolean; noServiceKey?: boolean };

/**
 * Register and sign in, in one step, with no confirmation email.
 *
 * The account is created through the Auth admin API with the email already
 * marked confirmed, so Supabase sends no email (and its email rate limit never
 * blocks a sign-up). The new user is then signed in on this request, and the
 * session cookies are set before the browser moves on. Anyone can register;
 * access to a plant's data still needs an Admin's approval for that plant.
 *
 * The service key is read on the server only and never reaches the browser.
 */
export async function registerAndSignIn(raw: unknown): Promise<RegisterResult> {
  const parsed = registerSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const email = parsed.data.email.toLowerCase();
  const { password } = parsed.data;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    return { ok: false, error: 'Registration is not configured on the server.', noServiceKey: true };
  }
  const admin = createServiceClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let existed = false;
  const { error: createErr } = await admin.auth.admin.createUser({
    email, password, email_confirm: true,
  });
  if (createErr) {
    const taken = createErr.code === 'email_exists' || /already (been )?registered/i.test(createErr.message);
    if (!taken) return { ok: false, error: createErr.message };
    existed = true;
    // An account made before confirmation was switched off may still be
    // waiting on its email link: confirm it so its owner can sign in. The
    // password is not changed here.
    const id = await findUserId(admin, email);
    if (id) await admin.auth.admin.updateUserById(id, { email_confirm: true });
  }

  const supabase = await createClient();
  const { error: signInErr } = await supabase.auth.signInWithPassword({ email, password });
  if (signInErr) {
    return existed
      ? { ok: false, alreadyRegistered: true,
          error: 'This email is already registered. Sign in with your password, or ask an Admin to reset it.' }
      : { ok: false, error: signInErr.message };
  }
  return { ok: true };
}

type AdminAuth = { auth: { admin: Pick<ReturnType<typeof createServiceClient>['auth']['admin'], 'listUsers'> } };

async function findUserId(admin: AdminAuth, email: string): Promise<string | null> {
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error || !data.users.length) return null;
    const hit = data.users.find((u) => u.email?.toLowerCase() === email);
    if (hit) return hit.id;
    if (data.users.length < 200) return null;
  }
  return null;
}
