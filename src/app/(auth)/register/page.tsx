'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { registerSchema } from '@/lib/validation/schemas';
import { registerAndSignIn } from '@/lib/register';
import { Alert, Button, Card, CardBody, CardHeader, Input, Label } from '@/components/ui';
import { PasswordInput } from '@/components/password-input';

export default function RegisterPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [checkEmail, setCheckEmail] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const parsed = registerSchema.safeParse({ email, password });
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }

    setBusy(true);
    // The server creates the account already confirmed and signs it in, so
    // there is no confirmation email to wait for.
    const res = await registerAndSignIn(parsed.data);
    if (res.ok) { router.push('/dashboard'); router.refresh(); return; }
    if (!res.noServiceKey) { setError(res.error); setBusy(false); return; }

    // Fallback when the server has no service key: the ordinary sign-up.
    // The database creates the profile (pending, data entry) as soon as the
    // account exists; the browser does not write it.
    const supabase = createClient();
    const { data, error } = await supabase.auth.signUp({
      email: parsed.data.email,
      password: parsed.data.password,
      options: { emailRedirectTo: `${window.location.origin}/login` },
    });
    if (error) { setError(error.message); setBusy(false); return; }
    if (data.session) { router.push('/dashboard'); router.refresh(); return; }
    setCheckEmail(true); setBusy(false);
  }

  if (checkEmail) {
    return (
      <Card><CardBody>
        <Alert tone="green" title="Check your email">
          We sent a confirmation link to <strong>{email}</strong>. Open it, then sign in with your
          email and password.
        </Alert>
        <p className="mt-4 text-center text-sm">
          <Link href="/login" className="underline">Go to sign in</Link>
        </p>
      </CardBody></Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <h1 className="text-lg font-semibold">Create your account</h1>
        <p className="mt-0.5 text-sm text-neutral-500">
          Create your account with your email and a password.
        </p>
      </CardHeader>
      <CardBody>
        <form onSubmit={onSubmit} className="space-y-4">
          <div><Label htmlFor="email">Email</Label>
            <Input id="email" type="email" autoComplete="email" required
                   value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <div><Label htmlFor="password">Password</Label>
            <PasswordInput id="password" autoComplete="new-password" required minLength={8}
                           placeholder="At least 8 characters"
                           value={password} onChange={(e) => setPassword(e.target.value)} /></div>
          {error && <Alert tone="red">{error}</Alert>}
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? 'Creating account…' : 'Register now'}
          </Button>
          <p className="text-center text-sm text-neutral-500">
            Already registered? <Link href="/login" className="font-semibold text-brand-700 hover:underline dark:text-brand-200">Sign in</Link>
          </p>
          <p className="text-center text-xs text-neutral-400">
            An administrator assigns your plant before you can record entries.
          </p>
        </form>
      </CardBody>
    </Card>
  );
}
