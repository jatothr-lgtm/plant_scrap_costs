'use client';

import { useState, useTransition } from 'react';
import { RefreshCw } from 'lucide-react';
import { syncSheetNow } from '@/lib/actions';
import { Alert, Button } from '@/components/ui';

/** Admin button: make the Google Sheet fetch the latest entries now. */
export function SheetSync({ sheetUrl }: { sheetUrl: string | null }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: 'green' | 'red' | 'amber'; text: string } | null>(null);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={pending}
                onClick={() => start(async () => {
                  setMsg(null);
                  const r = await syncSheetNow();
                  setMsg(r.ok ? { tone: 'green', text: r.message ?? 'Done.' } : { tone: r.notice ? 'amber' : 'red', text: r.error });
                })}>
          <RefreshCw className={pending ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
          {pending ? 'Updating the sheet…' : 'Update Google Sheet now'}
        </Button>
        {sheetUrl && (
          <a href={sheetUrl} target="_blank" rel="noreferrer"
             className="text-sm font-semibold text-brand-700 hover:underline dark:text-brand-200">
            Open the sheet
          </a>
        )}
      </div>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
    </div>
  );
}
