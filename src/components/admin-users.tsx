'use client';
import { useState, useTransition } from 'react';
import { approveRegistration, rejectRegistration } from '@/lib/actions';
import { Alert, Badge, Button, Card, CardBody, Select } from '@/components/ui';
import type { Plant, Profile } from '@/lib/types';

export function AdminUsers({ pending, plants }: { pending: Profile[]; plants: Plant[] }) {
  const [busy, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  const [choice, setChoice] = useState<Record<string, { role: string; plant: string }>>({});

  function get(id: string, requested?: string | null) {
    return choice[id] ?? {
      role: 'data_entry',
      plant: plants.find((p) => p.name === requested || p.code === requested)?.id ?? plants[0]?.id ?? '',
    };
  }

  if (!pending.length) return <Alert tone="green">No registrations waiting.</Alert>;

  return (
    <div className="space-y-4">
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      {pending.map((u) => {
        const c = get(u.id, u.requested_plant_code);
        return (
          <Card key={u.id}><CardBody className="space-y-3">
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{u.full_name}</p>
                <p className="text-xs text-neutral-500">{u.email}{u.phone ? ` · ${u.phone}` : ''}</p>
              </div>
              <Badge tone="amber">pending</Badge>
            </div>
            <p className="text-sm text-neutral-500">
              Requested plant: <strong>{u.requested_plant_code ?? '—'}</strong>
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Select value={c.role}
                      onChange={(e) => setChoice({ ...choice, [u.id]: { ...c, role: e.target.value } })}>
                <option value="data_entry">Data Entry</option>
                <option value="plant_head">Plant Head</option>
                <option value="viewer">Viewer</option>
                <option value="admin">Admin</option>
              </Select>
              <Select value={c.plant}
                      onChange={(e) => setChoice({ ...choice, [u.id]: { ...c, plant: e.target.value } })}>
                {plants.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </div>
            <div className="flex gap-2">
              <Button disabled={busy} onClick={() => start(async () => {
                const r = await approveRegistration(u.id, c.role, [c.plant]);
                setMsg(r.ok ? { tone: 'green', text: 'Access granted.' } : { tone: 'red', text: r.error });
              })}>Approve</Button>
              <Button variant="ghost" disabled={busy} onClick={() => start(async () => {
                const r = await rejectRegistration(u.id);
                setMsg(r.ok ? { tone: 'green', text: 'Rejected.' } : { tone: 'red', text: r.error });
              })}>Reject</Button>
            </div>
          </CardBody></Card>
        );
      })}
    </div>
  );
}
