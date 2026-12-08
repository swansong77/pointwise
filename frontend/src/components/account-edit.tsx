'use client';

import clsx from 'clsx';
import { QuickBalance } from '@/components/quick-balance';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { BrandLogo } from '@/components/brand-logo';
import { Button, EmptyState, ErrorText, Field, Input, Select, Spinner } from '@/components/ui';
import type { Member } from '@/lib/loyalty';
import { pointsLabel } from '@/lib/loyalty';
import { applyToggle, LIVE_SOURCES, EXPIRY_RULES, type ExpiryRule, ruleText, type CredentialStatus, type EditableAccount, formFromAccount, liveSyncText, type SettingsForm, settingsPatch, validateSettings } from '@/lib/loyalty-catalog';
import { useApiMutation, useAuthedQuery } from '@/lib/queries';

const KEYS = [['loyalty'], ['sync-status']] as const;
const TONE = { green: 'border-emerald-200 bg-emerald-50 text-emerald-900', amber: 'border-amber-200 bg-amber-50 text-amber-900', slate: 'border-slate-200 bg-slate-50 text-slate-700' } as const;

function Toggle({ id, label, hint, checked, onChange, disabled }: { id: string; label: string; hint: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div>
        <label htmlFor={id} className="text-sm font-medium text-slate-900">
          {label}
        </label>
        <p className="text-xs text-slate-600">{hint}</p>
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        data-testid={`toggle-${id}`}
        className={clsx('relative mt-1 inline-flex h-6 w-11 shrink-0 rounded-full transition disabled:opacity-40', checked ? 'bg-brand-600' : 'bg-slate-300')}
      >
        <span className={clsx('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition', checked ? 'left-[22px]' : 'left-0.5')} />
      </button>
    </div>
  );
}

/** The account edit form (AwardWallet parity): owner, identifier, sign-in, expiry and the update settings. */
export function AccountEditForm({ id }: { id: string }) {
  const accounts = useAuthedQuery<EditableAccount[]>(['loyalty', 'accounts'], '/loyalty/accounts');
  const a = accounts.data?.find((x) => x.id === id);
  if (accounts.isLoading) return <Spinner />;
  if (accounts.error) return <ErrorText error={accounts.error} />;
  if (!a) return <EmptyState title="Account not found">It may have been removed. <Link href="/loyalty?tab=programs" className="text-brand-700 underline">Back to programs</Link></EmptyState>;
  return <EditForm key={`${a.id}:${a.credentialStored}`} a={a} />;
}

function EditForm({ a }: { a: EditableAccount }) {
  const router = useRouter();
  const initial = useMemo(() => formFromAccount(a), [a]);
  const [f, setF] = useState<SettingsForm>(initial);
  const members = useAuthedQuery<Member[]>(['household', 'members'], '/household/members');
  const save = useApiMutation<Record<string, unknown>>((b) => ({ path: `/loyalty/accounts/${a.id}`, method: 'PATCH', body: b }), KEYS);
  const errors = validateSettings(f, a.credentialStored);
  const patch = settingsPatch(initial, f);
  const dirty = Object.keys(patch).length > 0;
  const set = <K extends keyof SettingsForm>(k: K, v: SettingsForm[K]) => setF((x) => ({ ...x, [k]: v }));
  const toggle = (k: Parameters<typeof applyToggle>[1]) => (on: boolean) => setF((x) => applyToggle(x, k, on));
  const banner = liveSyncText({ ...a, ...f });
  return (
    <form
      className="space-y-6"
      data-testid="account-edit"
      onSubmit={(e) => {
        e.preventDefault();
        if (Object.keys(errors).length || !dirty) return;
        save.mutate(patch, { onSuccess: () => router.push('/loyalty?tab=programs') });
      }}
    >
      <div className="flex items-center gap-3">
        <BrandLogo brand={{ code: a.programCode, name: a.programName }} name={a.programName} size="lg" decorative />
        <div>
          <h1 className="text-xl font-semibold text-slate-900">{a.programName}</h1>
          <p className="text-sm tabular-nums text-slate-600">
            {pointsLabel(a.balance, a.unit)}
            {a.accountLast4 ? ` · ••••${a.accountLast4}` : ''}
          </p>
        </div>
      </div>

      <div className={clsx('rounded-lg border px-4 py-3 text-sm', TONE[banner.tone])} role="status" data-testid="live-sync-banner">
        {banner.text}
      </div>

      <section className="grid gap-4 sm:grid-cols-2" aria-label="Account">
        <Field label="Account owner" htmlFor="edit-owner">
          <div className="flex items-center gap-2">
            <Select id="edit-owner" value={f.profileId} onChange={(e) => set('profileId', e.target.value)}>
              {(members.data ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.nickname}
                </option>
              ))}
            </Select>
            <Link href="/household" className="shrink-0 text-xs text-brand-700 hover:underline">
              + Add person
            </Link>
          </div>
        </Field>
        <Field label="Nickname (optional)" htmlFor="edit-nickname">
          <Input id="edit-nickname" value={f.nickname} onChange={(e) => set('nickname', e.target.value)} maxLength={60} />
        </Field>
        <Field label="Account number" htmlFor="edit-number" hint={a.accountLast4 ? `Saved as ••••${a.accountLast4}. Type a new one to replace it.` : 'Stored encrypted; only the last 4 are shown.'} error={errors.accountNumber}>
          <Input id="edit-number" value={f.accountNumber} onChange={(e) => set('accountNumber', e.target.value)} placeholder={a.accountLast4 ? `••••${a.accountLast4}` : ''} autoComplete="off" />
        </Field>
        <Field label="Goal (points)" htmlFor="edit-goal" error={errors.goalPoints}>
          <Input id="edit-goal" type="number" min="0" value={f.goalPoints} onChange={(e) => set('goalPoints', e.target.value)} />
        </Field>
      </section>

      <section className="space-y-3" aria-label="How it is updated">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">How PointWise gets the balance</h2>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-slate-900">Live updates</legend>
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Live updates">
            {LIVE_SOURCES.map((m) => {
              const disabled = m.id === 'SERVER_VAULT' && !a.credentialStored;
              return (
                <label key={m.id} className={clsx('flex cursor-pointer gap-2 rounded-lg border p-3 text-sm', f.credentialMode === m.id ? 'border-brand-500 bg-brand-50' : 'border-slate-200', disabled && 'cursor-not-allowed opacity-60')}>
                  <input type="radio" name="credentialMode" value={m.id} checked={f.credentialMode === m.id} disabled={disabled || (a.credentialStored && m.id !== 'SERVER_VAULT')} onChange={() => set('credentialMode', m.id)} data-testid={`live-${m.id}`} />
                  <span>
                    <span className="block font-medium text-slate-900">{m.label}</span>
                    <span className="block text-xs text-slate-600">{disabled ? 'Save a sign-in below first.' : m.hint}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-slate-900">Also</legend>
          <label className={clsx('flex cursor-pointer gap-2 rounded-lg border p-3 text-sm', f.emailUpdates ? 'border-brand-500 bg-brand-50' : 'border-slate-200')}>
            <input type="checkbox" checked={f.emailUpdates} onChange={(e) => set('emailUpdates', e.target.checked)} data-testid="email-updates" />
            <span>
              <span className="block font-medium text-slate-900">Program e-mails</span>
              <span className="block text-xs text-slate-600">Forwarded or mailbox e-mails update the balance, status and expiry too. An older e-mail never replaces a newer reading.</span>
            </span>
          </label>
          <div className="rounded-lg border border-slate-200 p-3 text-sm">
            <p className="font-medium text-slate-900">I type it in</p>
            <p className="mb-2 text-xs text-slate-600">Always allowed, whatever else is on: what you type is kept as your own correction.</p>
            <QuickBalance accountId={a.id} balance={a.balance} unit={a.unit} program={a.programName} />
          </div>
        </fieldset>
        <StoredSignIn accountId={a.id} />
      </section>

      <section className="grid gap-4 sm:grid-cols-2" aria-label="Expiration">
        <Field label="Expiration date" htmlFor="edit-expires" hint="The date the program shows, if you know it; otherwise PointWise predicts it.">
          <Input id="edit-expires" type="date" value={f.expiresAt} onChange={(e) => set('expiresAt', e.target.value)} disabled={f.doNotExpire} />
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" checked={f.doNotExpire} onChange={(e) => toggle('doNotExpire')(e.target.checked)} data-testid="dont-expire" />
          Don't expire (no expiry alerts)
        </label>
        <Field label="Expiry rule" htmlFor="edit-rule" hint={`The program: ${ruleText(a.programPolicy)}.`}>
          <Select id="edit-rule" value={f.expiryRule} onChange={(e) => set('expiryRule', e.target.value as ExpiryRule)} disabled={f.doNotExpire}>
            {EXPIRY_RULES.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </Select>
        </Field>
        {(f.expiryRule === 'ACTIVITY' || f.expiryRule === 'FIXED') && (
          <Field label="Months" htmlFor="edit-rule-months" error={errors.expiryMonths}>
            <Input id="edit-rule-months" type="number" min="1" max="240" value={f.expiryMonths} onChange={(e) => set('expiryMonths', e.target.value)} />
          </Field>
        )}
      </section>

      <section className="divide-y divide-slate-100 rounded-lg border border-slate-200 px-4" aria-label="Settings">
        <Toggle id="autoLogin" label="Auto-login" hint="The extension signs you in to the program site with the stored sign-in." checked={f.autoLogin} onChange={toggle('autoLogin')} disabled={!a.credentialStored || f.dontUpdate} />
        {errors.autoLogin && <p className="pb-2 text-xs text-red-700">{errors.autoLogin}</p>}
        <Toggle id="watch" label="Balance Watch" hint="Watch for points you transferred or expect, and check more often until they arrive." checked={f.watch} onChange={toggle('watch')} />
        {f.watch && (
          <div className="grid gap-3 py-3 sm:grid-cols-3" data-testid="watch-fields">
            <Field label="From" htmlFor="watch-source">
              <Input id="watch-source" value={f.watchSource} onChange={(e) => set('watchSource', e.target.value)} placeholder="e.g. Membership Rewards" maxLength={80} />
            </Field>
            <Field label="Expected points" htmlFor="watch-points" error={errors.watchPoints}>
              <Input id="watch-points" type="number" min="1" value={f.watchPoints} onChange={(e) => set('watchPoints', e.target.value)} />
            </Field>
            <Field label="Requested on" htmlFor="watch-date">
              <Input id="watch-date" type="date" value={f.watchRequestedAt} onChange={(e) => set('watchRequestedAt', e.target.value)} />
            </Field>
          </div>
        )}
        {errors.watch && <p className="pb-2 text-xs text-red-700">{errors.watch}</p>}
        <Toggle id="backgroundUpdating" label="Background updating" hint="Refresh this account on PointWise's schedule." checked={f.backgroundUpdating} onChange={toggle('backgroundUpdating')} />
        <Toggle id="dontUpdate" label="Don't update" hint="Never refresh this account; you update the balance yourself." checked={f.dontUpdate} onChange={toggle('dontUpdate')} />
        <Toggle id="archived" label="Archived" hint="Move it out of your active list and totals. Its history is kept." checked={f.archived} onChange={toggle('archived')} />
      </section>

      <Field label="Notes" htmlFor="edit-notes">
        <textarea id="edit-notes" value={f.notes} onChange={(e) => set('notes', e.target.value)} maxLength={1000} rows={3} className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      </Field>

      <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-4">
        <Button type="submit" disabled={!dirty || Object.keys(errors).length > 0} loading={save.isPending} data-testid="edit-save">
          Save
        </Button>
        <Button type="button" variant="secondary" onClick={() => setF(initial)} disabled={!dirty} data-testid="edit-discard">
          Discard
        </Button>
        <ErrorText error={save.error} />
      </div>
    </form>
  );
}

/** The stored sign-in: masked; save, replace, reveal after the PointWise password, remove. */
function StoredSignIn({ accountId }: { accountId: string }) {
  const st = useAuthedQuery<CredentialStatus>(['loyalty', 'credential', accountId], `/loyalty/accounts/${accountId}/credential`);
  const [editing, setEditing] = useState(false);
  const [login, setLogin] = useState('');
  const [login2, setLogin2] = useState('');
  const [password, setPassword] = useState('');
  const [pw, setPw] = useState('');
  const [revealed, setRevealed] = useState<{ login: string; login2: string | null; password: string } | null>(null);
  const keys = [...KEYS, ['loyalty', 'credential', accountId]] as const;
  const save = useApiMutation<Record<string, unknown>>((b) => ({ path: `/loyalty/accounts/${accountId}/credential`, method: 'PUT', body: b }), keys);
  const remove = useApiMutation<void>(() => ({ path: `/loyalty/accounts/${accountId}/credential`, method: 'DELETE' }), keys);
  const reveal = useApiMutation<{ password: string }, { login: string; login2: string | null; password: string }>((b) => ({ path: `/loyalty/accounts/${accountId}/credential/reveal`, method: 'POST', body: b }));
  if (!st.data) return st.isLoading ? <Spinner /> : <ErrorText error={st.error} />;
  if (st.data.blocked) return <p className="text-xs text-slate-600">PointWise never stores sign-ins for this program (its terms don't allow automated access).</p>;
  return (
    <div className="rounded-lg border border-slate-200 p-4 text-sm" data-testid="stored-signin">
      {st.data.stored && !editing ? (
        <div className="space-y-3">
          <p>
            Sign-in stored: <span className="font-mono">{st.data.loginMasked}</span>
            <span className="text-slate-500"> · password ••••••••</span>
          </p>
          {revealed ? (
            <div className="rounded bg-amber-50 p-3 font-mono text-xs" data-testid="revealed">
              <p>{revealed.login}</p>
              {revealed.login2 && <p>{revealed.login2}</p>}
              <p>{revealed.password}</p>
              <button type="button" className="mt-2 text-brand-700 underline" onClick={() => setRevealed(null)}>
                Hide
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Your PointWise password, to show it" htmlFor={`reveal-${accountId}`}>
                <Input id={`reveal-${accountId}`} type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
              </Field>
              <Button type="button" variant="secondary" disabled={!pw} loading={reveal.isPending} onClick={() => reveal.mutate({ password: pw }, { onSuccess: (r) => { setRevealed(r); setPw(''); } })} data-testid="reveal">
                Show
              </Button>
            </div>
          )}
          <ErrorText error={reveal.error} />
          <div className="flex gap-2">
            <Button type="button" variant="ghost" onClick={() => setEditing(true)}>
              Replace
            </Button>
            <Button type="button" variant="ghost" loading={remove.isPending} onClick={() => remove.mutate(undefined, { onSuccess: () => setRevealed(null) })} data-testid="remove-signin">
              Remove sign-in
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Sign-in" htmlFor={`cred-login-${accountId}`} hint="Member number, user name or e-mail.">
            <Input id={`cred-login-${accountId}`} value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="off" />
          </Field>
          <Field label="Second field (optional)" htmlFor={`cred-login2-${accountId}`} hint="A last name or PIN, if the program asks.">
            <Input id={`cred-login2-${accountId}`} value={login2} onChange={(e) => setLogin2(e.target.value)} autoComplete="off" />
          </Field>
          <Field label="Password" htmlFor={`cred-pass-${accountId}`}>
            <Input id={`cred-pass-${accountId}`} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </Field>
          <div className="flex items-center gap-2 sm:col-span-3">
            <Button
              type="button"
              variant="secondary"
              disabled={!login || !password}
              loading={save.isPending}
              data-testid="save-signin"
              onClick={() => save.mutate({ login, password, ...(login2 ? { login2 } : {}) }, { onSuccess: () => { setEditing(false); setLogin(''); setLogin2(''); setPassword(''); } })}
            >
              Store sign-in (encrypted)
            </Button>
            {editing && (
              <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            )}
            <ErrorText error={save.error} />
          </div>
        </div>
      )}
    </div>
  );
}
