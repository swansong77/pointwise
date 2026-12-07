'use client';

import clsx from 'clsx';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { BrandLogo } from '@/components/brand-logo';
import { Button, ErrorText, Field, Input, Select, Spinner } from '@/components/ui';
import type { AccountView, Member } from '@/lib/loyalty';
import { type CatalogEntry, type CatalogResponse, cleanName, SYNC_MODE_LABEL } from '@/lib/loyalty-catalog';
import { useApiMutation, useAuthedQuery } from '@/lib/queries';

const KEYS = [['loyalty'], ['sync-status']] as const;
type Tab = 'auto' | 'manual' | 'documents';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'auto', label: 'Track a program' },
  { id: 'manual', label: 'Track manually' },
  { id: 'documents', label: 'Gift cards & vouchers' },
];
const MANUAL_KINDS = [
  ['AIRLINE', 'Airline'],
  ['HOTEL', 'Hotel'],
  ['RENTAL_CAR', 'Rental car'],
  ['TRAIN', 'Train'],
  ['CRUISE', 'Cruise'],
  ['SHOPPING', 'Shopping'],
  ['DINING', 'Dining'],
  ['ACTIVITY', 'Activities'],
  ['OTHER', 'Other'],
] as const;

function useDebounced(v: string, ms = 200) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

/** "Add a program": search the catalog (names, other names, sites), pick a category, or start from the popular grid. */
export function AddProgramDialog({ onClose, initialTab = 'auto' }: { onClose: () => void; initialTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [picked, setPicked] = useState<CatalogEntry | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    ref.current?.querySelector<HTMLElement>('input,button')?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 sm:p-8" onClick={onClose}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="add-program-title" className="w-full max-w-3xl rounded-xl bg-white shadow-xl" onClick={(e) => e.stopPropagation()} data-testid="add-program">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h2 id="add-program-title" className="text-lg font-semibold text-slate-900">
            {picked ? `Add ${cleanName(picked.name)}` : 'Add a program to track'}
          </h2>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Close">
            ✕
          </button>
        </div>
        {picked ? (
          <AddAccountForm entry={picked} onBack={() => setPicked(null)} onDone={onClose} />
        ) : (
          <>
            <div role="tablist" aria-label="How to track" className="flex gap-1 border-b border-slate-200 px-5">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  role="tab"
                  type="button"
                  aria-selected={tab === t.id}
                  onClick={() => setTab(t.id)}
                  data-testid={`add-tab-${t.id}`}
                  className={clsx('-mb-px border-b-2 px-3 py-2 text-sm', tab === t.id ? 'border-brand-600 font-semibold text-brand-700' : 'border-transparent text-slate-600 hover:text-slate-900')}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="p-5" role="tabpanel">
              {tab === 'auto' && <CatalogPicker onPick={setPicked} />}
              {tab === 'manual' && <ManualForm onDone={onClose} />}
              {tab === 'documents' && (
                <div className="space-y-3 text-sm text-slate-700" data-testid="add-documents">
                  <p>Gift cards, vouchers, free night and companion certificates and travel credits are tracked as certificates, with their own expiry alerts.</p>
                  <Link href="/loyalty?tab=certificates" className="inline-flex rounded-lg bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700" onClick={onClose}>
                    Add a certificate or voucher
                  </Link>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function CatalogPicker({ onPick }: { onPick: (e: CatalogEntry) => void }) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const dq = useDebounced(q);
  const path = `/loyalty/catalog?limit=60${dq ? `&q=${encodeURIComponent(dq)}` : ''}${cat ? `&category=${encodeURIComponent(cat)}` : ''}`;
  const res = useAuthedQuery<CatalogResponse>(['loyalty', 'catalog', dq, cat], path);
  const showPopular = !dq && !cat;
  const list = showPopular ? res.data?.popular ?? [] : res.data?.results ?? [];
  return (
    <div className="space-y-4">
      <Field label="Search programs" htmlFor="catalog-q" hint="A program name, another name for it, or its website.">
        <Input id="catalog-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Marriott, SkyMiles, amtrak.com…" autoComplete="off" data-testid="catalog-search" />
      </Field>
      <div role="group" aria-label="Category" className="flex flex-wrap gap-1" data-testid="catalog-categories">
        <Chip on={!cat} onClick={() => setCat('')}>
          All{res.data ? ` · ${res.data.total}` : ''}
        </Chip>
        {(res.data?.categories ?? []).filter((c) => c.count > 0).map((c) => (
          <Chip key={c.category} on={cat === c.category} onClick={() => setCat(c.category)}>
            {c.label} · {c.count}
          </Chip>
        ))}
      </div>
      {res.isLoading && <Spinner />}
      <ErrorText error={res.error} />
      {res.data && (
        <>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{showPopular ? 'Popular' : `${list.length} program${list.length === 1 ? '' : 's'}`}</p>
          {list.length === 0 ? (
            <p className="text-sm text-slate-600">Nothing matches. Use “Track manually” to add a program that is not in the catalog.</p>
          ) : showPopular ? (
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="catalog-popular">
              {list.map((e) => (
                <li key={`${e.type}:${e.code}`}>
                  <button type="button" onClick={() => onPick(e)} className="flex h-full w-full flex-col items-center gap-2 rounded-lg border border-slate-200 p-3 text-center text-sm hover:border-brand-400 hover:bg-brand-50">
                    <BrandLogo brand={{ code: e.code, name: e.name }} name={e.name} size="md" decorative />
                    <span className="line-clamp-2 font-medium text-slate-800">{cleanName(e.shortName ?? e.name)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200" data-testid="catalog-results">
              {list.map((e) => (
                <li key={`${e.type}:${e.code}`}>
                  <button type="button" onClick={() => onPick(e)} className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-slate-50" data-testid="catalog-result">
                    <BrandLogo brand={{ code: e.code, name: e.name }} name={e.name} size="sm" decorative />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-slate-900">{cleanName(e.name)}</span>
                      <span className="block truncate text-xs text-slate-500">
                        {e.category}
                        {e.domains[0] ? ` · ${e.domains[0]}` : ''}
                        {e.syncModes.length ? ` · ${e.syncModes.map((m) => SYNC_MODE_LABEL[m] ?? m).join(', ')}` : ''}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs tabular-nums text-slate-500">{e.centsPerPoint.toFixed(2)}¢</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-slate-500">
            {res.data.attribution.text}{' '}
            <a href={res.data.attribution.url} target="_blank" rel="noreferrer" className="underline">
              Source
            </a>
          </p>
        </>
      )}
    </div>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={clsx('rounded-full px-3 py-1 text-xs', on ? 'bg-brand-600 font-semibold text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200')}>
      {children}
    </button>
  );
}

function OwnerSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const m = useAuthedQuery<Member[]>(['household', 'members'], '/household/members');
  const list = m.data ?? [];
  useEffect(() => {
    if (!value && list[0]) onChange(list[0].id);
  }, [value, list, onChange]);
  return (
    <div className="flex items-center gap-2">
      <Select id="owner" value={value} onChange={(e) => onChange(e.target.value)} className="flex-1">
        {list.map((x) => (
          <option key={x.id} value={x.id}>
            {x.nickname}
          </option>
        ))}
      </Select>
      <Link href="/household" className="shrink-0 text-xs text-brand-700 hover:underline">
        + Add person
      </Link>
    </div>
  );
}

/** Step 2: whose account, the balance, the account number, and optionally the sign-in to store. */
function AddAccountForm({ entry, onBack, onDone }: { entry: CatalogEntry; onBack: () => void; onDone: () => void }) {
  const router = useRouter();
  const [owner, setOwner] = useState('');
  const [balance, setBalance] = useState('');
  const [number, setNumber] = useState('');
  const [store, setStore] = useState(false);
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const create = useApiMutation<Record<string, unknown>, AccountView>((b) => ({ path: '/loyalty/accounts', method: 'POST', body: b }), KEYS);
  const saveCred = useApiMutation<{ id: string; login: string; password: string }>((v) => ({ path: `/loyalty/accounts/${v.id}/credential`, method: 'PUT', body: { login: v.login, password: v.password } }), KEYS);
  const blocked = ['CHASE_UR', 'C1_MILES'].includes(entry.code);
  return (
    <form
      className="grid gap-4 p-5 sm:grid-cols-2"
      data-testid="add-account-form"
      onSubmit={(e) => {
        e.preventDefault();
        const body: Record<string, unknown> = { profileId: owner, balance: Number(balance) || 0, ...(number.trim() ? { accountNumber: number.trim() } : {}) };
        body[entry.type === 'currency' ? 'currencyCode' : 'programCode'] = entry.code;
        create.mutate(body, {
          onSuccess: (acct) => {
            const done = () => {
              onDone();
              router.push(`/loyalty/accounts/${acct.id}/edit`);
            };
            if (store && login && password) saveCred.mutate({ id: acct.id, login, password }, { onSuccess: done });
            else done();
          },
        });
      }}
    >
      <div className="flex items-center gap-3 sm:col-span-2">
        <BrandLogo brand={{ code: entry.code, name: entry.name }} name={entry.name} size="md" decorative />
        <div className="text-sm">
          <p className="font-medium text-slate-900">{cleanName(entry.name)}</p>
          <p className="text-slate-500">
            {entry.category}
            {entry.domains[0] ? ` · ${entry.domains[0]}` : ''}
          </p>
        </div>
        <button type="button" onClick={onBack} className="ml-auto text-xs text-brand-700 hover:underline">
          ← Another program
        </button>
      </div>
      <Field label="Account owner" htmlFor="owner">
        <OwnerSelect value={owner} onChange={setOwner} />
      </Field>
      <Field label="Current balance" htmlFor="add-balance">
        <Input id="add-balance" type="number" min="0" inputMode="numeric" value={balance} onChange={(e) => setBalance(e.target.value)} />
      </Field>
      <Field label="Account number (optional)" htmlFor="add-number" hint="Stored encrypted; only the last 4 are shown.">
        <Input id="add-number" value={number} onChange={(e) => setNumber(e.target.value)} autoComplete="off" />
      </Field>
      <div className="sm:col-span-2">
        {blocked ? (
          <p className="text-xs text-slate-500">PointWise never stores sign-ins for this program (its terms don't allow automated access).</p>
        ) : (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={store} onChange={(e) => setStore(e.target.checked)} data-testid="store-signin" />
            Store the sign-in on PointWise (encrypted) for PointWise Sync and extension auto-login
          </label>
        )}
      </div>
      {store && !blocked && (
        <>
          <Field label="Sign-in (member number, user name or e-mail)" htmlFor="add-login">
            <Input id="add-login" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="off" />
          </Field>
          <Field label="Password" htmlFor="add-password">
            <Input id="add-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </Field>
        </>
      )}
      <div className="flex items-center gap-2 sm:col-span-2">
        <Button type="submit" loading={create.isPending || saveCred.isPending} disabled={!owner || (store && (!login || !password))} data-testid="add-account-save">
          Add account
        </Button>
        <Button type="button" variant="ghost" onClick={onBack}>
          Back
        </Button>
        <ErrorText error={create.error ?? saveCred.error} />
      </div>
    </form>
  );
}

/** A program that is not in the catalog: name and kind, tracked by hand. */
function ManualForm({ onDone }: { onDone: () => void }) {
  const [owner, setOwner] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState('OTHER');
  const [balance, setBalance] = useState('');
  const create = useApiMutation<Record<string, unknown>>((b) => ({ path: '/loyalty/accounts', method: 'POST', body: b }), KEYS);
  return (
    <form
      className="grid gap-4 sm:grid-cols-2"
      data-testid="manual-form"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate({ profileId: owner, customName: name.trim(), customKind: kind, balance: Number(balance) || 0 }, { onSuccess: onDone });
      }}
    >
      <Field label="Program name" htmlFor="manual-name">
        <Input id="manual-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="A local or new program" />
      </Field>
      <Field label="Kind" htmlFor="manual-kind">
        <Select id="manual-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          {MANUAL_KINDS.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Account owner" htmlFor="owner">
        <OwnerSelect value={owner} onChange={setOwner} />
      </Field>
      <Field label="Current balance" htmlFor="manual-balance">
        <Input id="manual-balance" type="number" min="0" value={balance} onChange={(e) => setBalance(e.target.value)} />
      </Field>
      <div className="sm:col-span-2">
        <Button type="submit" loading={create.isPending} disabled={!owner || name.trim().length < 2} data-testid="manual-save">
          Track it
        </Button>
        <ErrorText error={create.error} />
      </div>
    </form>
  );
}
