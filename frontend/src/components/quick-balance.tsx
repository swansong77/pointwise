'use client';

import { useEffect, useState } from 'react';
import { Button, ErrorText, Input } from '@/components/ui';
import { useApiMutation } from '@/lib/queries';

const KEYS = [['loyalty'], ['sync-status'], ['household']] as const;

/**
 * Type the balance yourself: always allowed, whatever else updates the account (a typed balance is the member's own
 * override). Not a <form>, so it also sits inside the account edit form.
 */
export function QuickBalance({ accountId, balance, unit, program, autoFocus = false, onDone }: { accountId: string; balance: number; unit: string; program: string; autoFocus?: boolean; onDone?: () => void }) {
  const [value, setValue] = useState(String(balance));
  const [saved, setSaved] = useState<number | null>(null);
  const save = useApiMutation<number>((b) => ({ path: `/loyalty/accounts/${accountId}`, method: 'PATCH', body: { balance: b } }), KEYS);
  const id = `quick-balance-${accountId}`;
  useEffect(() => {
    if (autoFocus) (document.getElementById(id) as HTMLInputElement | null)?.select();
  }, [autoFocus, id]);
  const n = Number(value.replace(/[,\s]/g, ''));
  const valid = value.trim() !== '' && Number.isInteger(n) && n >= 0 && n <= 1_000_000_000;
  const submit = () => {
    if (!valid || save.isPending) return;
    save.mutate(n, {
      onSuccess: () => {
        setSaved(n);
        onDone?.();
      },
    });
  };
  return (
    <div className="flex flex-wrap items-end gap-2" data-testid="quick-balance">
      <div>
        <label htmlFor={id} className="mb-1 block text-xs font-medium text-slate-700">
          New {program} balance ({unit})
        </label>
        <Input
          id={id}
          inputMode="numeric"
          className="w-40 tabular-nums"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submit();
            }
          }}
        />
      </div>
      <Button type="button" onClick={submit} disabled={!valid} loading={save.isPending} data-testid="quick-balance-save">
        Save balance
      </Button>
      {saved != null && (
        <span className="text-xs text-emerald-800" role="status">
          Saved: {saved.toLocaleString('en-US')} {unit}.
        </span>
      )}
      <ErrorText error={save.error} />
    </div>
  );
}
