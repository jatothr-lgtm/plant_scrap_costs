'use client';
import { useState } from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { registerSchema } from '@/lib/validation/schemas';
import { Alert, Button, Card, CardBody, CardHeader, Input, Label, Select } from '@/components/ui';

const PLANTS = ['Kundli', 'Indore', 'Purnea', 'UD Foods', 'Rebela', 'Gajraula'];

export default function RegisterPage() {
  const [form, setForm] = useState({
    full_name: '', email: '', phone: '', password: '', requested_plant_code: 'Kundli',
  });
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  function set(k: string, v: string) { setForm((f) => ({ ...f, [k]: v })); }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const parsed = registerSchema.safeParse(form);
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }

    setBusy(true);
    const supabase = createClient();
    const { data, error } = await supabase.auth.signUp({
      email: form.email, password: form.password,
    });
    if (error) { setError(error.message); setBusy(false); return; }

    if (data.user) {
      // The profile row is created in a 'pending' state; an Admin must approve it.
      await supabase.from('profiles').insert({
        id: data.user.id,
        full_name: form.full_name,
        email: form.email,
        phone: form.phone,
        requested_plant_code: form.requested_plant_code,
        status: 'pending',
        role: 'data_entry',
      });
    }
    setDone(true); setBusy(false);
  }

  if (done) {
    return (
      <Card><CardBody>
        <Alert tone="green" title="Request submitted">
          Your account has been created but is not active yet. An administrator has to approve it
          and assign your plant before you can sign in. You will be notified once that is done.
        </Alert>
        <p className="mt-4 text-center text-sm">
          <Link href="/login" className="underline">Back to sign in</Link>
        </p>
      </CardBody></Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <h1 className="text-lg font-semibold">Request access</h1>
        <p className="mt-0.5 text-sm text-neutral-500">
          An administrator approves every new account before it can be used.
        </p>
      </CardHeader>
      <CardBody>
        <form onSubmit={onSubmit} className="space-y-4">
          <div><Label htmlFor="n">Full name</Label>
            <Input id="n" value={form.full_name} onChange={(e) => set('full_name', e.target.value)} /></div>
          <div><Label htmlFor="e">Email</Label>
            <Input id="e" type="email" value={form.email} onChange={(e) => set('email', e.target.value)} /></div>
          <div><Label htmlFor="p">Phone</Label>
            <Input id="p" inputMode="numeric" placeholder="10 digits"
                   value={form.phone} onChange={(e) => set('phone', e.target.value)} /></div>
          <div><Label htmlFor="pl">Plant you work at</Label>
            <Select id="pl" value={form.requested_plant_code}
                    onChange={(e) => set('requested_plant_code', e.target.value)}>
              {PLANTS.map((p) => <option key={p}>{p}</option>)}
            </Select></div>
          <div><Label htmlFor="pw">Password</Label>
            <Input id="pw" type="password" value={form.password}
                   onChange={(e) => set('password', e.target.value)} /></div>
          {error && <Alert tone="red">{error}</Alert>}
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? 'Submitting…' : 'Request access'}
          </Button>
          <p className="text-center text-sm text-neutral-500">
            Already approved? <Link href="/login" className="underline">Sign in</Link>
          </p>
        </form>
      </CardBody>
    </Card>
  );
}
