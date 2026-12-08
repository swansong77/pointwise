'use client';

import { useSession } from 'next-auth/react';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, ErrorText, Field, Input, Panel, Spinner } from '@/components/ui';
import { shortDate } from '@/lib/format';
import { addPasskey, isCancel, passkeysSupported } from '@/lib/passkey';
import { useApiMutation, useAuthedQuery } from '@/lib/queries';

export interface PasskeyRow {
  id: string;
  name: string;
  deviceType: string;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

const KEY = ['me', 'passkeys'] as const;

/**
 * Passkeys: sign in with a fingerprint, face or device PIN instead of a password. Only shown working where the browser can use them
 * (https or localhost); on a plain-http address the section says why not.
 */
export function PasskeySettings() {
  const { data: session } = useSession();
  const qc = useQueryClient();
  const list = useAuthedQuery<PasskeyRow[]>([...KEY], '/me/passkeys');
  const remove = useApiMutation<string>((id) => ({ path: `/me/passkeys/${id}`, method: 'DELETE' }), [[...KEY]]);
  const rename = useApiMutation<{ id: string; name: string }>(({ id, name }) => ({ path: `/me/passkeys/${id}`, method: 'PATCH', body: { name } }), [[...KEY]]);
  const [supported, setSupported] = useState(true);
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const rows = Array.isArray(list.data) ? list.data : [];
  useEffect(() => {
    setSupported(passkeysSupported());
  }, []);

  async function add() {
    if (!session?.accessToken) return;
    setError(null);
    setAdding(true);
    try {
      await addPasskey(session.accessToken, name || undefined);
      setName('');
      await qc.invalidateQueries({ queryKey: [...KEY] });
    } catch (e) {
      if (!isCancel(e)) setError(e);
    } finally {
      setAdding(false);
    }
  }

  return (
    <Panel title="Passkeys" data-testid="passkeys">
      <p className="text-sm text-slate-700">
        Sign in with your fingerprint, face or device PIN instead of a password. A passkey cannot be guessed or phished, and it already counts as two steps.
      </p>
      {list.isLoading ? (
        <Spinner label="Loading passkeys" />
      ) : (
        <ul className="mt-3 divide-y divide-slate-100" data-testid="passkey-list">
          {rows.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              {editing?.id === p.id ? (
                <form
                  className="flex items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    rename.mutate(editing, { onSuccess: () => setEditing(null) });
                  }}
                >
                  <Input aria-label="Passkey name" value={editing.name} maxLength={60} onChange={(e) => setEditing({ id: p.id, name: e.target.value })} className="w-48" />
                  <Button type="submit" variant="secondary" className="px-2 py-1 text-xs" loading={rename.isPending} disabled={!editing.name.trim()}>
                    Save
                  </Button>
                </form>
              ) : (
                <div>
                  <div className="font-medium text-slate-800">{p.name}</div>
                  <div className="text-xs text-slate-500">
                    {p.backedUp ? 'Synced' : 'This device only'} · added {shortDate(p.createdAt)}
                    {p.lastUsedAt ? ` · last used ${shortDate(p.lastUsedAt)}` : ' · not used yet'}
                  </div>
                </div>
              )}
              <div className="flex gap-2">
                {editing?.id !== p.id && (
                  <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setEditing({ id: p.id, name: p.name })}>
                    Rename
                  </Button>
                )}
                <Button
                  variant="danger"
                  className="px-2 py-1 text-xs"
                  aria-label={`Remove passkey ${p.name}`}
                  loading={remove.isPending && remove.variables === p.id}
                  onClick={() => {
                    if (window.confirm(`Remove the passkey "${p.name}"? It will no longer sign in to PointWise.`)) remove.mutate(p.id);
                  }}
                >
                  Remove
                </Button>
              </div>
            </li>
          ))}
          {!list.isError && rows.length === 0 && <li className="py-2 text-sm text-slate-500">No passkeys yet.</li>}
        </ul>
      )}
      {supported ? (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field label="Name (optional)" htmlFor="passkey-name">
            <Input id="passkey-name" placeholder="For example: My phone" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} className="w-56" />
          </Field>
          <Button onClick={add} loading={adding} data-testid="passkey-add">
            Add a passkey
          </Button>
        </div>
      ) : (
        <p className="mt-3 text-sm text-amber-800" data-testid="passkey-unsupported">
          Passkeys need a secure address (https). Open PointWise through its https address, for example through Tailscale, to add one.
        </p>
      )}
      <ErrorText error={error || remove.error || rename.error} />
    </Panel>
  );
}
