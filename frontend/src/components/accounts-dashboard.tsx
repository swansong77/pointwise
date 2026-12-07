'use client';

import clsx from 'clsx';
import Link from 'next/link';
import { Fragment, useEffect, useRef, useState } from 'react';
import { AddProgramDialog } from '@/components/add-program';
import { BrandLogo } from '@/components/brand-logo';
import { Button, EmptyState, ErrorText, Field, Input, Spinner } from '@/components/ui';
import { accountText, type AccountsDashboardData, CARD_TOOLS, type ChangeLog, dollars, type DashRow, eventLine, expiryText, filterGroups, OUTCOME_LABEL, signed, SOURCE_LABEL, STRIPE } from '@/lib/accounts-dashboard';
import { barHeights, type HistoryResponse } from '@/lib/loyalty';
import { useApiMutation, useAuthedQuery } from '@/lib/queries';

const KEYS = [['loyalty'], ['sync-status'], ['household']] as const;
const num = (n: number) => n.toLocaleString('en-US');

/**
 * Accounts (AwardWallet parity): a Persons sidebar, Active / Archived, the portfolio balance, changes to confirm, what
 * expires within a year, and every account grouped by category then person, with totals.
 */
export function AccountsDashboard() {
  const [person, setPerson] = useState<string | null>(null);
  const [tab, setTab] = useState<'active' | 'archived'>('active');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState<null | 'auto' | 'manual'>(null);
  const [addPerson, setAddPerson] = useState(false);
  const [history, setHistory] = useState<DashRow | null>(null);
  const path = `/loyalty/dashboard/accounts?tab=${tab}${person ? `&profileId=${person}` : ''}`;
  const d = useAuthedQuery<AccountsDashboardData>(['loyalty', 'dashboard-accounts', tab, person], path);
  const confirm = useApiMutation<{ ids?: string[] }>((b) => ({ path: '/loyalty/changes/confirm', method: 'POST', body: b }), KEYS);
  const refresh = useApiMutation<void>(() => ({ path: '/loyalty/refresh', method: 'POST' }), KEYS);
  const groups = d.data ? filterGroups(d.data.groups, q) : [];
  const allRows = groups.flatMap((g) => g.persons.flatMap((p) => p.rows));
  const withSubs = allRows.filter((r) => r.subAccounts.length > 0).map((r) => r.id);
  const toggle = (id: string) => setOpen((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  return (
    <div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]" data-testid="accounts-dashboard">
      <aside className="space-y-6 text-sm" aria-label="Persons and tools">
        <section>
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">Persons</h2>
          <ul className="space-y-0.5" data-testid="persons">
            {(d.data?.persons ?? []).map((p) => (
              <li key={p.id ?? 'all'}>
                <button
                  type="button"
                  aria-pressed={person === p.id}
                  onClick={() => setPerson(p.id)}
                  className={clsx('flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left', person === p.id ? 'bg-brand-50 font-semibold text-brand-700 dark:bg-brand-900 dark:text-brand-100' : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800')}
                >
                  <span className="truncate">{p.id ? p.name : 'All'}</span>
                  <span className="tabular-nums text-xs text-slate-600">{p.count}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-col gap-1 px-2">
            <button type="button" className="text-left text-brand-700 hover:underline dark:text-brand-100" onClick={() => setAddPerson(true)} data-testid="add-person">
              + Add New Person
            </button>
            <Link href="/household" className="text-brand-700 hover:underline dark:text-brand-100">
              Manage Connections
            </Link>
          </div>
        </section>
        <section>
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">Manually track</h2>
          <div className="flex flex-col gap-1 px-2">
            <button type="button" className="text-left text-brand-700 hover:underline dark:text-brand-100" onClick={() => setAdding('manual')} data-testid="manually-track">
              A program not in the list
            </button>
            <Link href="/certificates" className="text-brand-700 hover:underline dark:text-brand-100">
              Gift cards, vouchers, certificates
            </Link>
          </div>
        </section>
        <section>
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">Credit card optimization tools</h2>
          <ul className="space-y-1 px-2" data-testid="card-tools">
            {CARD_TOOLS.map((t) => (
              <li key={t.href}>
                <Link href={t.href} className="text-brand-700 hover:underline dark:text-brand-100">
                  {t.label}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </aside>

      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div role="tablist" aria-label="Active or archived" className="flex gap-1 border-b border-slate-200 dark:border-slate-700">
            {(['active', 'archived'] as const).map((t) => (
              <button
                key={t}
                role="tab"
                type="button"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                data-testid={`tab-${t}`}
                className={clsx('-mb-px border-b-2 px-3 py-2 text-sm', tab === t ? 'border-brand-600 font-semibold text-brand-700 dark:text-brand-100' : 'border-transparent text-slate-600 dark:text-slate-300')}
              >
                {t === 'active' ? 'Active' : 'Archived'}
                {d.data ? <span className="ml-1 tabular-nums text-xs text-slate-600">{t === 'active' ? d.data.activeCount : d.data.archivedCount}</span> : null}
              </button>
            ))}
          </div>
          <div className="text-right" data-testid="portfolio">
            <p className="text-xs uppercase tracking-wide text-slate-600 dark:text-slate-400">Portfolio balance</p>
            <p className="text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">{d.data ? dollars(d.data.portfolio.valueCents) : '—'}</p>
          </div>
        </div>

        {d.data && d.data.unconfirmed.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-100" role="status" data-testid="unconfirmed-banner">
            <span>
              {d.data.unconfirmed.length} balance{d.data.unconfirmed.length === 1 ? ' has' : 's have'} changed and {d.data.unconfirmed.length === 1 ? 'needs' : 'need'} your OK.
            </span>
            <Button type="button" variant="secondary" className="ml-auto px-3 py-1 text-xs" loading={confirm.isPending} onClick={() => confirm.mutate({})} data-testid="confirm-all">
              Confirm all
            </Button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2" data-testid="toolbar">
          <Button type="button" onClick={() => setAdding('auto')} data-testid="toolbar-add">
            + Add a program
          </Button>
          <Button type="button" variant="secondary" loading={refresh.isPending} onClick={() => refresh.mutate()} data-testid="toolbar-refresh">
            Update all
          </Button>
          <Button type="button" variant="ghost" onClick={() => setOpen(open.size ? new Set() : new Set(withSubs))} disabled={!withSubs.length} data-testid="toolbar-expand">
            {open.size ? 'Collapse all' : 'Expand all'}
          </Button>
          <div className="ml-auto w-full sm:w-64">
            <label htmlFor="accounts-filter" className="sr-only">
              Filter accounts
            </label>
            <Input id="accounts-filter" type="search" placeholder="Filter by program, person or digits" value={q} onChange={(e) => setQ(e.target.value)} data-testid="accounts-filter" />
          </div>
        </div>
        <ErrorText error={confirm.error ?? refresh.error} />

        {d.data && d.data.expiringWithinYear.accounts > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" data-testid="expiring-strip">
            <strong className="tabular-nums">{dollars(d.data.expiringWithinYear.valueCents)} expiring in the next 12 months</strong>
            <span className="tabular-nums">
              {num(d.data.expiringWithinYear.points)} points in {d.data.expiringWithinYear.accounts} account{d.data.expiringWithinYear.accounts === 1 ? '' : 's'}
            </span>
            <span className="text-xs">
              Next: {d.data.expiringWithinYear.next.map((n) => `${n.programName} (${n.member}, ${n.daysLeft} d)`).join(' · ')}
            </span>
          </div>
        )}

        {d.isLoading && <Spinner />}
        <ErrorText error={d.error} />
        {d.data && groups.length === 0 && (
          <EmptyState title={q ? 'Nothing matches' : tab === 'archived' ? 'Nothing archived' : 'No accounts yet'}>{tab === 'active' && !q ? 'Add an airline, hotel, card or other program to start.' : null}</EmptyState>
        )}
        {groups.length > 0 && (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
            <table className="w-full min-w-[720px] text-sm" data-testid="accounts-table">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                <tr>
                  <th scope="col" className="w-1 p-0" aria-label="Status colour" />
                  <th scope="col" className="px-3 py-2">Award program</th>
                  <th scope="col" className="px-3 py-2">Account</th>
                  <th scope="col" className="px-3 py-2">Status</th>
                  <th scope="col" className="px-3 py-2 text-right">Balance</th>
                  <th scope="col" className="px-3 py-2 text-right">Cash equivalent</th>
                  <th scope="col" className="px-3 py-2 text-right">Expire</th>
                </tr>
              </thead>
              {groups.map((g) => (
                <tbody key={g.category} data-testid="category-group" data-category={g.category}>
                  <tr className="bg-slate-100 dark:bg-slate-800">
                    <th scope="colgroup" colSpan={5} className="px-3 py-2 text-left text-sm font-semibold text-slate-800 dark:text-slate-100">
                      {g.label} <span className="font-normal text-slate-600">· {g.totals.accounts}</span>
                    </th>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-800 dark:text-slate-100">{dollars(g.totals.valueCents)}</td>
                    <td />
                  </tr>
                  {g.persons.map((p) => (
                    <Fragment key={p.memberId}>
                      {(g.persons.length > 1 || !person) && (
                        <tr>
                          <th scope="rowgroup" colSpan={7} className="px-3 pb-1 pt-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
                            {p.member}
                          </th>
                        </tr>
                      )}
                      {p.rows.map((r) => (
                        <AccountRow key={r.id} r={r} open={open.has(r.id)} onHistory={() => setHistory(r)} onToggle={() => toggle(r.id)} onOk={() => r.unconfirmed && confirm.mutate({ ids: [r.unconfirmed.observationId] })} busy={confirm.isPending} />
                      ))}
                    </Fragment>
                  ))}
                </tbody>
              ))}
              <tfoot>
                <tr className="border-t-2 border-slate-300 font-semibold dark:border-slate-600" data-testid="totals-row">
                  <td />
                  <td className="px-3 py-2" colSpan={3}>
                    Total · {allRows.length} account{allRows.length === 1 ? '' : 's'}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-sky-700 dark:text-sky-300">{signed(allRows.reduce((s, r) => s + (r.unconfirmed?.delta ?? 0), 0))}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{dollars(allRows.reduce((s, r) => s + r.valueCents, 0))}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
      {adding && <AddProgramDialog initialTab={adding} onClose={() => setAdding(null)} />}
      {addPerson && <AddPersonDialog onClose={() => setAddPerson(false)} />}
      {history && <HistoryDrawer r={history} onClose={() => setHistory(null)} />}
    </div>
  );
}

function AccountRow({ r, open, onToggle, onOk, onHistory, busy }: { r: DashRow; open: boolean; onToggle: () => void; onOk: () => void; onHistory: () => void; busy: boolean }) {
  return (
    <>
      <tr className="border-t border-slate-100 dark:border-slate-800" data-testid="account-row" data-state={r.state}>
        <td className={clsx('w-1 p-0', STRIPE[r.state])} aria-hidden />
        <td className="px-3 py-2">
          <div className="flex items-center gap-2">
            {r.subAccounts.length > 0 ? (
              <button type="button" onClick={onToggle} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} ${r.subAccounts.length} sub-account${r.subAccounts.length === 1 ? '' : 's'} of ${r.programName}`} className="w-4 text-slate-600" data-testid="expand-row">
                {open ? '▾' : '▸'}
              </button>
            ) : (
              <span className="w-4" />
            )}
            <BrandLogo brand={{ code: r.programCode, name: r.programName }} name={r.programName} size="sm" decorative />
            <Link href={`/loyalty/accounts/${r.id}/edit`} className="font-medium text-slate-900 hover:underline dark:text-slate-100">
              {r.programName}
            </Link>
            <button type="button" onClick={onHistory} className="text-xs text-brand-700 hover:underline dark:text-brand-100" aria-label={`History of ${r.programName}`} data-testid="open-history">
              History
            </button>
            {r.watching && <span className="rounded bg-sky-100 px-1.5 text-[10px] font-semibold uppercase text-sky-800 dark:bg-sky-900 dark:text-sky-100">Watch</span>}
          </div>
        </td>
        <td className="px-3 py-2 font-mono text-xs text-slate-600 dark:text-slate-300">{accountText(r)}</td>
        <td className="px-3 py-2 text-xs">
          <span className="text-slate-700 dark:text-slate-200">{r.statusLevel ?? r.stateText}</span>
          {r.statusLevel && <span className="block text-slate-600">{r.stateText}</span>}
        </td>
        <td className="px-3 py-2 text-right tabular-nums">
          <span className="font-semibold text-slate-900 dark:text-slate-50">{num(r.balance)}</span>
          {r.unconfirmed ? (
            <span className="ml-2 inline-flex items-center gap-1 text-xs text-sky-700 dark:text-sky-300" data-testid="delta">
              → {num(r.unconfirmed.to)} ({signed(r.unconfirmed.delta)})
              <button type="button" disabled={busy} onClick={onOk} className="rounded border border-sky-300 px-1.5 py-0.5 font-semibold hover:bg-sky-100 dark:border-sky-700 dark:hover:bg-sky-900" data-testid="ok">
                OK
              </button>
            </span>
          ) : r.lastChange ? (
            <span className={clsx('ml-2 text-xs', r.lastChange.points > 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400')}>{signed(r.lastChange.points)}</span>
          ) : null}
        </td>
        <td className="px-3 py-2 text-right tabular-nums text-slate-700 dark:text-slate-200">{dollars(r.valueCents)}</td>
        <td className={clsx('px-3 py-2 text-right tabular-nums text-xs', r.expiringSoon ? 'font-semibold text-amber-700 dark:text-amber-400' : 'text-slate-600 dark:text-slate-300')}>{expiryText(r)}</td>
      </tr>
      {open &&
        r.subAccounts.map((s, n) => (
          <tr key={`${r.id}-sub-${n}`} className="bg-slate-50/60 text-xs dark:bg-slate-800/40" data-testid="sub-account">
            <td className="p-0" />
            <td className="py-1.5 pl-12 pr-3 text-slate-700 dark:text-slate-200">{s.name}</td>
            <td className="px-3 py-1.5 font-mono text-slate-600">{s.last4 ? `••${s.last4}` : ''}</td>
            <td className="px-3 py-1.5 text-slate-600">{s.kind === 'CARD' ? 'Earning card' : s.kind === 'STATUS' ? 'Elite status' : 'Certificate'}</td>
            <td className="px-3 py-1.5 text-right tabular-nums">{s.balance != null ? num(s.balance) : ''}</td>
            <td className="px-3 py-1.5 text-right tabular-nums">{s.valueCents != null ? dollars(s.valueCents) : ''}</td>
            <td className={clsx('px-3 py-1.5 text-right tabular-nums', s.expiringSoon && 'font-semibold text-amber-700 dark:text-amber-400')}>
              {s.expiresAt ? new Date(s.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''}
              {s.expiringSoon ? ' · <6m' : ''}
            </td>
          </tr>
        ))}
    </>
  );
}

/** Add New Person: first and last name, e-mail, and an optional invitation to their own sign-in. */
export function AddPersonDialog({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ firstName: '', lastName: '', email: '', invite: false });
  const [done, setDone] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const add = useApiMutation<Record<string, unknown>, { id: string; nickname: string }>((b) => ({ path: '/household/members', method: 'POST', body: b }), KEYS);
  const invite = useApiMutation<string, { url?: string; emailed?: boolean }>((id) => ({ path: `/household/members/${id}/invite`, method: 'POST' }), KEYS);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    ref.current?.querySelector<HTMLElement>('input')?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const valid = f.firstName.trim().length > 0 && (!f.invite || /.+@.+\..+/.test(f.email));
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 p-4 sm:p-8" onClick={onClose}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="add-person-title" className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl dark:bg-slate-900" onClick={(e) => e.stopPropagation()} data-testid="add-person-dialog">
        <h2 id="add-person-title" className="mb-4 text-lg font-semibold text-slate-900 dark:text-slate-50">
          Add New Person
        </h2>
        {done ? (
          <div className="space-y-3 text-sm" data-testid="add-person-done">
            <p>{done}</p>
            <Button type="button" onClick={onClose}>
              Done
            </Button>
          </div>
        ) : (
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate(
                { firstName: f.firstName.trim(), ...(f.lastName.trim() ? { lastName: f.lastName.trim() } : {}), ...(f.email.trim() ? { email: f.email.trim() } : {}) },
                {
                  onSuccess: (p) => {
                    if (!f.invite) return setDone(`${p.nickname} was added.`);
                    invite.mutate(p.id, { onSuccess: (r) => setDone(r.emailed ? `${p.nickname} was added and an invitation was e-mailed.` : `${p.nickname} was added. Send them this invitation link: ${r.url ?? ''}`) });
                  },
                },
              );
            }}
          >
            <div className="grid grid-cols-2 gap-3">
              <Field label="First name" htmlFor="person-first">
                <Input id="person-first" value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} maxLength={40} autoComplete="off" />
              </Field>
              <Field label="Last name" htmlFor="person-last">
                <Input id="person-last" value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} maxLength={40} autoComplete="off" />
              </Field>
            </div>
            <Field label="E-mail (optional)" htmlFor="person-email" hint="Matches their forwarded program e-mails to them.">
              <Input id="person-email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="off" />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={f.invite} onChange={(e) => setF({ ...f, invite: e.target.checked })} data-testid="person-invite" />
              Invite them to their own PointWise sign-in
            </label>
            <div className="flex items-center gap-2">
              <Button type="submit" disabled={!valid} loading={add.isPending || invite.isPending} data-testid="person-save">
                Add person
              </Button>
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
            </div>
            <ErrorText error={add.error ?? invite.error} />
          </form>
        )}
      </div>
    </div>
  );
}

/** A side panel: the balance by month and every change with where it came from. */
function HistoryDrawer({ r, onClose }: { r: DashRow; onClose: () => void }) {
  const hist = useAuthedQuery<HistoryResponse>(['loyalty', 'history', r.id], `/loyalty/accounts/${r.id}/history?months=12`);
  const log = useAuthedQuery<ChangeLog>(['loyalty', 'changes', r.id], `/loyalty/accounts/${r.id}/changes`);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const heights = hist.data ? barHeights(hist.data.months) : [];
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/30" onClick={onClose}>
      <aside role="dialog" aria-modal="true" aria-labelledby="history-title" className="h-full w-full max-w-md overflow-y-auto bg-white p-5 shadow-xl dark:bg-slate-900" onClick={(e) => e.stopPropagation()} data-testid="history-drawer">
        <div className="mb-4 flex items-center justify-between">
          <h2 id="history-title" className="text-lg font-semibold text-slate-900 dark:text-slate-50">
            {r.programName} · {r.member}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close history" className="rounded p-1 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800">
            ✕
          </button>
        </div>
        {(hist.isLoading || log.isLoading) && <Spinner />}
        {hist.data && (
          <section aria-label="Balance by month" className="mb-5">
            <div className="flex h-24 items-end gap-1" role="img" aria-label={`Balance by month, from ${num(hist.data.growth.startBalance)} to ${num(hist.data.growth.endBalance)}`}>
              {hist.data.months.map((m, i) => (
                <div key={m.month} className="flex-1 rounded-t bg-brand-500" style={{ height: `${Math.max(heights[i], 2)}%` }} title={`${m.month}: ${num(m.balance)}`} />
              ))}
            </div>
            <p className="mt-1 text-xs tabular-nums text-slate-600 dark:text-slate-300">
              {hist.data.months[0]?.month} → {hist.data.months[hist.data.months.length - 1]?.month} · change {signed(hist.data.growth.change) || '0'}
            </p>
          </section>
        )}
        {log.data && (
          <>
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">Balance changes</h3>
            {log.data.events.length === 0 ? (
              <p className="mb-4 text-sm text-slate-600">None yet.</p>
            ) : (
              <ul className="mb-4 space-y-1 text-sm tabular-nums" data-testid="history-events">
                {log.data.events.map((e, i) => (
                  <li key={i}>
                    {eventLine(e)}
                    {e.note ? <span className="text-slate-600 dark:text-slate-400"> · {e.note}</span> : null}
                  </li>
                ))}
              </ul>
            )}
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">What each source reported</h3>
            {log.data.observations.length === 0 ? (
              <p className="text-sm text-slate-600">Nothing yet.</p>
            ) : (
              <ul className="space-y-1 text-sm" data-testid="history-sources">
                {log.data.observations.map((o) => (
                  <li key={o.id}>
                    {new Date(o.observedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })} · {SOURCE_LABEL[o.sourceType] ?? o.sourceType}: {o.field} {typeof o.value === 'number' ? num(o.value) : String(o.value ?? '')} · {OUTCOME_LABEL[o.outcome] ?? o.outcome.toLowerCase()}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        <ErrorText error={hist.error ?? log.error} />
      </aside>
    </div>
  );
}
