'use client';

import { useState, useTransition } from 'react';
import { decidePlantAccess } from '@/lib/actions';
import { Alert, Badge, Button, Card, CardBody, Select } from '@/components/ui';
import { formatDate } from '@/lib/format';

export interface AccessRequestRow {
  id: string;
  requested_at: string;
  plant_name: string;
  user_email: string;
  user_name: string;
  user_role: string;
}

/** Pending plant access requests, oldest first, with Approve / Reject. */
export function AdminAccess({ requests, canSetRole = true }: { requests: AccessRequestRow[]; canSetRole?: boolean }) {
  const [busy, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [done, setDone] = useState<Record<string, boolean>>({});

  const open = requests.filter((r) => !done[r.id]);
  if (!open.length) {
    return <>{msg && <Alert tone={msg.tone}>{msg.text}</Alert>}<Alert tone="green">No access requests waiting.</Alert></>;
  }

  return (
    <div className="space-y-4">
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      {open.map((r) => {
        const role = roles[r.id] ?? r.user_role;
        return (
          <Card key={r.id}><CardBody className="space-y-3">
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{r.user_name}</p>
                <p className="text-xs text-neutral-500">{r.user_email} · asked {formatDate(r.requested_at)}</p>
              </div>
              <Badge tone="amber">wants {r.plant_name}</Badge>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {canSetRole && <div className="w-44"><Select value={role} aria-label="Role"
                      onChange={(e) => setRoles({ ...roles, [r.id]: e.target.value })}>
                <option value="data_entry">Data Entry</option>
                <option value="plant_head">Plant Head</option>
                <option value="viewer">Viewer</option>
                <option value="admin">Admin</option>
              </Select></div>}
              <Button disabled={busy} onClick={() => start(async () => {
                const res = await decidePlantAccess(r.id, true, canSetRole ? role : undefined);
                setMsg(res.ok ? { tone: 'green', text: `${r.user_email} can now use ${r.plant_name}.` } : { tone: 'red', text: res.error });
                if (res.ok) setDone((d) => ({ ...d, [r.id]: true }));
              })}>Approve</Button>
              <Button variant="ghost" disabled={busy} onClick={() => start(async () => {
                const res = await decidePlantAccess(r.id, false);
                setMsg(res.ok ? { tone: 'green', text: 'Request rejected.' } : { tone: 'red', text: res.error });
                if (res.ok) setDone((d) => ({ ...d, [r.id]: true }));
              })}>Reject</Button>
            </div>
          </CardBody></Card>
        );
      })}
    </div>
  );
}
