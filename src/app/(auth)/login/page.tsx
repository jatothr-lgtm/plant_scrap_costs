'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { Alert, Button, Card, CardBody, CardHeader, Input, Label } from '@/components/ui';
import { PasswordInput } from '@/components/password-input';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const supabase = createClient();
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) { setError(error.message); setBusy(false); return; }
    // Back to a deep link (e.g. an invoice from the Google Sheet) if there was
    // one; only same-site paths, never another origin.
    const next = new URLSearchParams(window.location.search).get('next');
    if (next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\')) {
      window.location.assign(next);
      return;
    }
    router.replace('/dashboard');
  }

  return (
    <Card>
      <CardHeader>
        <h1 className="text-lg font-semibold">Welcome back</h1>
        <p className="mt-0.5 text-sm text-neutral-500">Sign in to record scrap sales and expenses.</p>
      </CardHeader>
      <CardBody>
        <form onSubmit={onSubmit} className="space-y-4">
          <div><Label htmlFor="email">Email</Label>
            <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <div><Label htmlFor="password">Password</Label>
            <PasswordInput id="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></div>
          {error && <Alert tone="red">{error}</Alert>}
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </Button>
          <p className="text-center text-sm text-neutral-500">
            New here? <Link href="/register" className="font-semibold text-brand-700 hover:underline dark:text-brand-200">Register now</Link>
          </p>
        </form>
      </CardBody>
    </Card>
  );
}
