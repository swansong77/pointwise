'use client';

import clsx from 'clsx';
import Link from 'next/link';
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { AddProgramDialog } from '@/components/add-program';
import { QuickBalance } from '@/components/quick-balance';
import { sourcesText } from '@/lib/loyalty-catalog';
import { BrandLogo } from '@/components/brand-logo';
import { Button, EmptyState, ErrorText, Field, Input, Spinner } from '@/components/ui';
import { accountText, type AccountsDashboardData, CARD_TOOLS, cardSubView, type ChangeLog, dollars, type DashRow, eventLine, expiryText, filterGroups, OUTCOME_LABEL, type RetryResult, signed, SOURCE_LABEL, statusView, STRIPE, TONE_CLASS, verificationView } from '@/lib/accounts-dashboard';
import { barHeights, type HistoryResponse } from '@/lib/loyalty';
import { useApiMutation, useAuthedQuery } from '@/lib/queries';

const KEYS = [['loyalty'], ['sync-status'], ['household']] as const;
const num = (n: number) => n.toLocaleString('en-US');
/** a Refresh that PointWise Sync runs in the background: poll the page for this long, then stop */
const POLL_MS = 4_000;
const POLL_FOR_MS = 120_000;

/**
 * How many table columns show at this width (stripe, program and balance always; Status from sm, Cash equivalent and
 * Expire from md, Account from xl; actions always). Full-width rows span exactly these: a colSpan wider than the shown
 * columns would add empty columns and squeeze the program names.
 */
function useVisibleColumns(): number {
  const count = () => {
    if (typeof window === 'undefined' || !window.matchMedia) return 8;
    const at = (px: number) => window.matchMedia(`(min-width: ${px}px)`).matches;
    return 4 + (at(640) ? 1 : 0) + (at(768) ? 2 : 0) + (at(1280) ? 1 : 0);
  };
  const [n, setN] = useState(count);
  useEffect(() => {
    if (!window.matchMedia) return;
    const qs = [640, 768, 1280].map((px) => window.matchMedia(`(min-width: ${px}px)`));
    const on = () => setN(count());
    qs.forEach((q) => q.addEventListener?.('change', on));
    on();
    return () => qs.forEach((q) => q.removeEventListener?.('change', on));
  }, []);
  return n;
}

/**
 * Accounts (AwardWallet parity) on PointWise's light theme: Active / Archived and the portfolio balance, a Persons pill
 * bar, the toolbar (Add a program ▾, Update all, Expand all, Tools ▾, filter), changes to confirm, what expires within a
 * year, and every account grouped by category then person, each row with its update status and Refresh / History / Edit.
 */
export function AccountsDashboard() {
  const [person, setPerson] = useState<string | null>(null);
  const [tab, setTab] = useState<'active' | 'archived'>('active');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState<null | 'auto' | 'manual'>(null);
  const [addPerson, setAddPerson] = useState(false);
  const [history, setHistory] = useState<DashRow | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState<Record<string, RetryResult>>({});
  // a by-hand account's Refresh opens its balance field instead
  const [typing, setTyping] = useState<string | null>(null);
  const pollUntil = useRef(0);
  const cols = useVisibleColumns();
  const path = `/loyalty/dashboard/accounts?tab=${tab}${person ? `&profileId=${person}` : ''}`;
  const d = useAuthedQuery<AccountsDashboardData>(['loyalty', 'dashboard-accounts', tab, person], path, {
    // while a Refresh runs in the background, keep the rows current without reloading the page
    refetchInterval: (data) => (data?.groups.some((g) => g.persons.some((p) => p.rows.some((r) => r.state === 'UPDATING'))) && Date.now() < pollUntil.current ? POLL_MS : false),
  });
  const confirm = useApiMutation<{ ids?: string[] }>((b) => ({ path: '/loyalty/changes/confirm', method: 'POST', body: b }), KEYS);
  const reconcile = useApiMutation<{ id: string; mode: 'CALCULATED' | 'REPORTED' }>(({ id, mode }) => ({ path: `/loyalty/accounts/${id}/reconcile`, method: 'POST', body: { mode } }), KEYS);
  const updateAll = useApiMutation<void>(() => ({ path: '/sync-status/refresh-stale', method: 'POST' }), KEYS);
  const retry = useApiMutation<string, RetryResult>((id) => ({ path: `/sync-status/loyalty/${id}/retry`, method: 'POST' }), KEYS);
  const groups = d.data ? filterGroups(d.data.groups, q) : [];
  const allRows = groups.flatMap((g) => g.persons.flatMap((p) => p.rows));
  const withSubs = allRows.filter((r) => r.subAccounts.length > 0).map((r) => r.id);
  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const setBusyId = (id: string, on: boolean) =>
    setBusy((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  const refreshRow = (r: DashRow) => {
    if (busy.has(r.id)) return;
    setNotes(({ [r.id]: _drop, ...rest }) => rest);
    // typed in by hand only (no live source, e-mails off, no PointWise Sync): nothing to check, so type it
    if (byHandOnly(r)) {
      setTyping(r.id);
      return;
    }
    setBusyId(r.id, true);
    retry.mutate(r.id, {
      onSuccess: (res) => {
        if (res.status === 'RUNNING') pollUntil.current = Date.now() + POLL_FOR_MS;
        if (res.manualOnly) setTyping(r.id);
        // what each source did (the mailbox's real outcome, PointWise Sync, the program site for the extension)
        else setNotes((n) => ({ ...n, [r.id]: res }));
      },
      onError: (e) => setNotes((n) => ({ ...n, [r.id]: { dispatched: false, status: null, channel: null, action: null, message: e instanceof Error ? e.message : 'The refresh could not be started.' } })),
      onSettled: () => setBusyId(r.id, false),
    });
  };

  return (
    <div className="space-y-4" data-testid="accounts-dashboard">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div role="tablist" aria-label="Active or archived" className="flex gap-1 border-b border-slate-200">
          {(['active', 'archived'] as const).map((t) => (
            <button
              key={t}
              role="tab"
              type="button"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              data-testid={`tab-${t}`}
              className={clsx('-mb-px border-b-2 px-3 py-2 text-sm', tab === t ? 'border-brand-600 font-semibold text-brand-700' : 'border-transparent text-slate-600 hover:text-slate-900')}
            >
              {t === 'active' ? 'Active' : 'Archived'}
              {d.data ? <span className={clsx('ml-1.5 rounded-full px-1.5 text-xs tabular-nums', tab === t ? 'bg-brand-50 text-brand-700' : 'bg-slate-100 text-slate-700')}>{t === 'active' ? d.data.activeCount : d.data.archivedCount}</span> : null}
            </button>
          ))}
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-right" data-testid="portfolio">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-600">Portfolio balance</p>
          <p className="text-2xl font-semibold tabular-nums text-slate-900">{d.data ? dollars(d.data.portfolio.valueCents) : '—'}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Persons" data-testid="persons">
        {(d.data?.persons ?? []).map((p) => (
          <button
            key={p.id ?? 'all'}
            type="button"
            aria-pressed={person === p.id}
            onClick={() => setPerson(p.id)}
            className={clsx('inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm', person === p.id ? 'border-brand-600 bg-brand-600 font-semibold text-white' : 'border-slate-300 bg-white text-slate-800 hover:border-slate-400 hover:bg-slate-50')}
          >
            <span className="max-w-[12rem] truncate">{p.id ? p.name : 'All'}</span>
            <span className={clsx('tabular-nums text-xs', person === p.id ? 'text-brand-100' : 'text-slate-600')}>{p.count}</span>
          </button>
        ))}
        <span className="ml-auto flex items-center gap-3 text-sm">
          <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setAddPerson(true)} data-testid="add-person">
            + Add person
          </button>
          <Link href="/household" className="font-medium text-brand-700 hover:underline">
            Manage
          </Link>
        </span>
      </div>

      {d.data && d.data.unconfirmed.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900" role="status" data-testid="unconfirmed-banner">
          <span>
            {d.data.unconfirmed.length} balance{d.data.unconfirmed.length === 1 ? ' has' : 's have'} changed and {d.data.unconfirmed.length === 1 ? 'needs' : 'need'} your OK.
          </span>
          <Button type="button" variant="secondary" className="ml-auto px-3 py-1 text-xs" loading={confirm.isPending} onClick={() => confirm.mutate({})} data-testid="confirm-all">
            Confirm all
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2" data-testid="toolbar">
        <div className="inline-flex rounded-lg shadow-sm">
          <Button type="button" className="rounded-r-none" onClick={() => setAdding('auto')} data-testid="toolbar-add">
            + Add a program
          </Button>
          <MenuButton label="More ways to add" triggerClass="rounded-l-none border-l border-brand-700 bg-brand-600 px-2 text-white hover:bg-brand-700" trigger="▾" testid="add-menu">
            {(close) => (
              <>
                <MenuItem onClick={() => { close(); setAdding('auto'); }}>Add Award Program (Catalog)</MenuItem>
                <MenuItem onClick={() => { close(); setAdding('manual'); }} testid="manually-track">
                  Manually Track Unlisted Program
                </MenuItem>
                <MenuItem href="/certificates" onClick={close}>
                  Track Gift Card / Voucher / Certificate
                </MenuItem>
              </>
            )}
          </MenuButton>
        </div>
        <Button type="button" variant="secondary" loading={updateAll.isPending} onClick={() => updateAll.mutate(undefined, { onSuccess: () => (pollUntil.current = Date.now() + POLL_FOR_MS) })} data-testid="toolbar-refresh">
          ↻ Update all
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(open.size ? new Set() : new Set(withSubs))} disabled={!withSubs.length} data-testid="toolbar-expand">
          {open.size ? 'Collapse all' : 'Expand all'}
        </Button>
        <MenuButton label="Tools" trigger="Tools ▾" triggerClass="border border-slate-300 bg-white px-3 text-slate-800 hover:bg-slate-50" testid="tools-menu" listTestid="card-tools">
          {(close) =>
            CARD_TOOLS.map((t) => (
              <MenuItem key={t.href} href={t.href} onClick={close}>
                {t.label}
              </MenuItem>
            ))
          }
        </MenuButton>
        <div className="ml-auto w-full sm:w-64">
          <label htmlFor="accounts-filter" className="sr-only">
            Filter accounts
          </label>
          <Input id="accounts-filter" type="search" placeholder="Filter by program, person or digits" value={q} onChange={(e) => setQ(e.target.value)} data-testid="accounts-filter" />
        </div>
      </div>
      <ErrorText error={confirm.error ?? reconcile.error ?? updateAll.error} />

      {d.data && d.data.expiringWithinYear.accounts > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900" data-testid="expiring-strip">
          <strong className="tabular-nums">{dollars(d.data.expiringWithinYear.valueCents)} expiring in the next 12 months</strong>
          <span className="tabular-nums">
            {num(d.data.expiringWithinYear.points)} points in {d.data.expiringWithinYear.accounts} account{d.data.expiringWithinYear.accounts === 1 ? '' : 's'}
          </span>
          <span className="text-xs">Next: {d.data.expiringWithinYear.next.map((n) => `${n.programName} (${n.member}, ${n.daysLeft} d)`).join(' · ')}</span>
        </div>
      )}

      {d.isLoading && <Spinner />}
      <ErrorText error={d.error} />
      {d.data && groups.length === 0 && <EmptyState title={q ? 'Nothing matches' : tab === 'archived' ? 'Nothing archived' : 'No accounts yet'}>{tab === 'active' && !q ? 'Add an airline, hotel, card or other program to start.' : null}</EmptyState>}
      {groups.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="w-full table-fixed text-sm" data-testid="accounts-table">
            <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-600">
              <tr>
                <th scope="col" className="w-1 p-0">
                  <span className="sr-only">Status colour</span>
                </th>
                <th scope="col" className="px-3 py-2">Award program</th>
                <th scope="col" className="hidden w-28 px-3 py-2 xl:table-cell">Account</th>
                <th scope="col" className="hidden w-36 px-3 py-2 sm:table-cell xl:w-40">Status</th>
                <th scope="col" className="w-24 px-3 py-2 text-right sm:w-28">Balance</th>
                <th scope="col" className="hidden w-24 px-3 py-2 text-right md:table-cell">Cash equivalent</th>
                <th scope="col" className="hidden w-24 px-3 py-2 text-right md:table-cell">Expire</th>
                <th scope="col" className="w-[4.75rem] px-2 py-2 text-right sm:w-[6.5rem]">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            {groups.map((g) => (
              <tbody key={g.category} data-testid="category-group" data-category={g.category}>
                <tr className="border-t border-slate-200 bg-slate-100">
                  <th scope="colgroup" colSpan={cols} className="px-3 py-2 text-left text-sm font-semibold text-slate-900">
                    <span className="flex items-baseline justify-between gap-3">
                      <span>
                        {g.label} <span className="font-normal text-slate-600">· {g.totals.accounts}</span>
                      </span>
                      <span className="tabular-nums">{dollars(g.totals.valueCents)}</span>
                    </span>
                  </th>
                </tr>
                {g.persons.map((p) => (
                  <Fragment key={p.memberId}>
                    {(g.persons.length > 1 || !person) && (
                      <tr>
                        <th scope="rowgroup" colSpan={cols} className="px-3 pb-1 pt-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-600">
                          {p.member}
                        </th>
                      </tr>
                    )}
                    {p.rows.map((r) => (
                      <AccountRow
                        key={r.id}
                        r={r}
                        cols={cols}
                        open={open.has(r.id)}
                        updating={busy.has(r.id)}
                        note={notes[r.id] ?? null}
                        onDismissNote={() => setNotes(({ [r.id]: _drop, ...rest }) => rest)}
                        typing={typing === r.id}
                        onTypeIt={() => {
                          setNotes(({ [r.id]: _drop, ...rest }) => rest);
                          setTyping(r.id);
                        }}
                        onDoneTyping={() => setTyping(null)}
                        onRefresh={() => refreshRow(r)}
                        onHistory={() => setHistory(r)}
                        onToggle={() => toggle(r.id)}
                        onOk={() => r.unconfirmed && confirm.mutate({ ids: [r.unconfirmed.observationId] })}
                        onReconcile={(mode) => reconcile.mutate({ id: r.id, mode })}
                        reconciling={reconcile.isPending}
                        confirming={confirm.isPending}
                      />
                    ))}
                  </Fragment>
                ))}
              </tbody>
            ))}
            <tfoot>
              <tr className="border-t-2 border-slate-300 bg-slate-50 font-semibold text-slate-900" data-testid="totals-row">
                <td />
                <td className="px-3 py-2" colSpan={1}>
                  Total · {allRows.length} account{allRows.length === 1 ? '' : 's'}
                </td>
                <td className="hidden xl:table-cell" />
                <td className="hidden sm:table-cell" />
                <td className="px-3 py-2 text-right tabular-nums">
                  <span className="text-sky-800">{signed(allRows.reduce((s, r) => s + (r.unconfirmed?.delta ?? 0), 0))}</span>
                  <span className="block md:hidden">{dollars(allRows.reduce((s, r) => s + r.valueCents, 0))}</span>
                </td>
                <td className="hidden px-3 py-2 text-right tabular-nums md:table-cell">{dollars(allRows.reduce((s, r) => s + r.valueCents, 0))}</td>
                <td className="hidden md:table-cell" />
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {adding && <AddProgramDialog initialTab={adding} onClose={() => setAdding(null)} />}
      {addPerson && <AddPersonDialog onClose={() => setAddPerson(false)} />}
      {history && <HistoryDrawer r={history} onClose={() => setHistory(null)} />}
    </div>
  );
}

/** A small menu: a button that opens a list of actions or links. Esc and a click outside close it; arrows move. */
function MenuButton({ label, trigger, triggerClass, testid, listTestid, children }: { label: string; trigger: ReactNode; triggerClass: string; testid: string; listTestid?: string; children: (close: () => void) => ReactNode }) {
  const [shown, setShown] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const close = () => setShown(false);
  useEffect(() => {
    if (!shown) return;
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setShown(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShown(false);
        btn.current?.focus();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const items = Array.from(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
      if (!items.length) return;
      e.preventDefault();
      const at = items.indexOf(document.activeElement as HTMLElement);
      items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    box.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [shown]);
  return (
    <div ref={box} className="relative">
      <button ref={btn} type="button" aria-haspopup="menu" aria-expanded={shown} aria-label={label} onClick={() => setShown(!shown)} className={clsx('inline-flex h-full items-center rounded-lg py-2 text-sm font-medium', triggerClass)} data-testid={testid}>
        {trigger}
      </button>
      {shown && (
        <div role="menu" aria-label={label} className="absolute left-0 z-30 mt-1 min-w-[16rem] rounded-lg border border-slate-200 bg-white py-1 shadow-lg" data-testid={listTestid}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

function MenuItem({ href, onClick, testid, children }: { href?: string; onClick?: () => void; testid?: string; children: ReactNode }) {
  const cls = 'block w-full px-3 py-2 text-left text-sm text-slate-800 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none';
  return href ? (
    <Link role="menuitem" href={href} onClick={onClick} className={cls} data-testid={testid}>
      {children}
    </Link>
  ) : (
    <button role="menuitem" type="button" onClick={onClick} className={cls} data-testid={testid}>
      {children}
    </button>
  );
}

const SOURCE_NAME: Record<string, string> = { SYNC_SERVICE: 'PointWise Sync', MAILBOX: 'E-mail', EXTENSION: 'Extension' };

/** No live source, e-mails off and no PointWise Sync link: only the member's typing updates it. */
const byHandOnly = (r: DashRow) => !!r.sources && r.sources.live === 'NONE' && !r.sources.email && r.sync?.channel !== 'SYNC_SERVICE';

const iconBtn = 'inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600 disabled:cursor-not-allowed disabled:opacity-40';

function AccountRow(props: {
  r: DashRow;
  cols: number;
  open: boolean;
  updating: boolean;
  note: RetryResult | null;
  typing: boolean;
  onDoneTyping: () => void;
  confirming: boolean;
  reconciling: boolean;
  onToggle: () => void;
  onOk: () => void;
  onReconcile: (mode: 'CALCULATED' | 'REPORTED') => void;
  onHistory: () => void;
  onRefresh: () => void;
  onDismissNote: () => void;
  onTypeIt: () => void;
}) {
  const { r, open, updating, note } = props;
  const sv = statusView(r, new Date(), updating);
  const vv = verificationView(r);
  const hasCardSubs = r.subAccounts.some((s) => s.kind === 'CARD');
  const running = updating || r.state === 'UPDATING';
  const fixHref = sv.fix?.url ?? `/loyalty/accounts/${r.id}/edit`;
  const status = (
    <>
      {r.statusLevel && <p className="mb-1 truncate font-medium text-slate-800">{r.statusLevel}</p>}
      <span className={clsx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ring-1 ring-inset', TONE_CLASS[sv.tone])} title={sv.fix?.text ?? undefined}>
        {running && <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />}
        {sv.label}
      </span>
      {vv && (
        <span className={clsx('ml-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset sm:ml-0 sm:mt-1', TONE_CLASS[vv.tone])} data-testid="verification-badge" title={vv.detail ?? undefined}>
          {vv.label === 'Matched' ? '✓ Matched' : vv.label === 'Difference Detected' ? '⚠ Difference Detected' : vv.label}
        </span>
      )}
      {r.invalidNegative && (
        <span className={clsx('ml-1 inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset sm:ml-0 sm:mt-1', TONE_CLASS.bad)} data-testid="invalid-balance-badge">
          Invalid negative balance
        </span>
      )}
      {sv.detail && <span className="ml-1 text-slate-600 sm:ml-0 sm:mt-0.5 sm:block">{sv.detail}</span>}
      {vv?.detail && <span className="ml-1 text-slate-600 sm:ml-0 sm:mt-0.5 sm:block">{vv.detail}</span>}
      {r.sources && (
        <span className="ml-1 text-slate-600 sm:ml-0 sm:block" data-testid="row-sources">
          {sourcesText(r.sources)}
        </span>
      )}
      {sv.fix && (
        <Link href={fixHref} className="ml-1 font-medium text-red-800 underline sm:ml-0 sm:mt-0.5 sm:inline-block" title={sv.fix.text}>
          Fix
        </Link>
      )}
    </>
  );
  return (
    <>
      <tr className="border-t border-slate-100 align-top hover:bg-slate-50/60" data-testid="account-row" data-state={running ? 'UPDATING' : r.state}>
        <td className={clsx('w-1 p-0', STRIPE[running ? 'UPDATING' : r.state])} aria-hidden />
        <td className="px-3 py-2.5">
          <div className="flex items-start gap-2">
            {r.subAccounts.length > 0 ? (
              <button type="button" onClick={props.onToggle} aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} ${r.subAccounts.length} sub-account${r.subAccounts.length === 1 ? '' : 's'} of ${r.programName}`} className="mt-1 w-4 shrink-0 text-slate-600" data-testid="expand-row">
                {open ? '▾' : '▸'}
              </button>
            ) : (
              <span className="w-4 shrink-0" />
            )}
            <BrandLogo brand={{ code: r.programCode, name: r.programName }} name={r.programName} size="sm" decorative />
            <div className="min-w-0">
              <Link href={`/loyalty/accounts/${r.id}/edit`} className="line-clamp-2 font-medium text-slate-900 hover:underline" title={r.programName}>
                {r.programName}
              </Link>
              {r.subAccounts.some((s) => s.kind === 'CARD') && (
                <p className="text-[11px] text-slate-600">
                  {r.subAccounts.filter((s) => s.kind === 'CARD').length} contributor{r.subAccounts.filter((s) => s.kind === 'CARD').length === 1 ? '' : 's'}
                </p>
              )}
              <p className="font-mono text-xs text-slate-600 xl:hidden">{accountText(r)}</p>
              {r.watching && <span className="mt-0.5 inline-block rounded bg-sky-100 px-1.5 text-[10px] font-semibold uppercase text-sky-800">Balance Watch</span>}
              {/* on a phone the Status column folds in here */}
              <div className="mt-1 text-xs sm:hidden">{status}</div>
            </div>
          </div>
        </td>
        <td className="hidden truncate px-3 py-2.5 font-mono text-xs text-slate-600 xl:table-cell" title={accountText(r)}>
          {accountText(r)}
        </td>
        <td className="hidden px-3 py-2.5 text-xs sm:table-cell" data-testid="row-status">
          {status}
        </td>
        <td className="px-3 py-2.5 text-right tabular-nums">
          <p className="font-semibold text-slate-900">{num(r.balance)}</p>
          {r.unconfirmed ? (
            <p className="mt-0.5 flex flex-wrap items-center justify-end gap-1 text-xs text-sky-800" data-testid="delta">
              → {num(r.unconfirmed.to)} ({signed(r.unconfirmed.delta)})
              <button type="button" disabled={props.confirming} onClick={props.onOk} className="rounded border border-sky-300 bg-white px-1.5 py-0.5 font-semibold hover:bg-sky-100" data-testid="ok">
                OK
              </button>
            </p>
          ) : r.lastChange ? (
            <p className={clsx('mt-0.5 text-xs font-medium', r.lastChange.points > 0 ? 'text-emerald-700' : 'text-red-700')}>{signed(r.lastChange.points)}</p>
          ) : null}
          <p className="mt-0.5 text-xs text-slate-600 md:hidden">
            {dollars(r.valueCents)}
            {r.expiresAt ? ` · ${expiryText(r)}` : ''}
          </p>
        </td>
        <td className="hidden px-3 py-2.5 text-right tabular-nums text-slate-800 md:table-cell">{dollars(r.valueCents)}</td>
        <td className={clsx('hidden px-3 py-2.5 text-right text-xs tabular-nums md:table-cell', r.expiringSoon ? 'font-semibold text-amber-800' : 'text-slate-600')}>{expiryText(r)}</td>
        <td className="px-1 py-2 sm:px-2">
          <div className="flex items-center justify-end gap-0">
            <button type="button" className={iconBtn} onClick={props.onRefresh} disabled={!r.canRefresh || running} aria-busy={running} aria-label={`Refresh ${r.programName}`} title={r.canRefresh ? 'Refresh' : 'Updating is off for this account'} data-testid="refresh-row">
              <span className={clsx('text-base leading-none', running && 'inline-block animate-spin')} aria-hidden>
                ↻
              </span>
            </button>
            <button type="button" className={iconBtn} onClick={props.onHistory} aria-label={`History of ${r.programName}`} title="History" data-testid="open-history">
              <span aria-hidden>🕒</span>
            </button>
            <Link href={`/loyalty/accounts/${r.id}/edit`} className={clsx(iconBtn, 'hidden sm:inline-flex')} aria-label={`Edit ${r.programName}`} title="Edit" data-testid="edit-row">
              <span aria-hidden>✎</span>
            </Link>
          </div>
        </td>
      </tr>
      {note && (
        <tr className="bg-slate-50" data-testid="refresh-note">
          <td className="p-0" />
          <td colSpan={props.cols - 1} className="px-3 py-2 text-xs text-slate-700">
            <div className="flex items-start gap-3" role="status">
              {note.results?.length ? (
                <ul className="space-y-0.5" data-testid="refresh-results">
                  {note.results.map((x, i) => (
                    <li key={i} data-source={x.source} className={clsx(x.outcome === 'UPDATED' && 'font-medium text-emerald-800', (x.outcome === 'FAILED' || x.outcome === 'NEEDS_YOU') && 'font-medium text-red-800')}>
                      <span className="font-medium text-slate-900">{SOURCE_NAME[x.source]}:</span> {x.message}
                      {x.url && (
                        <a href={x.url} className="ml-1 font-medium text-brand-700 underline" target={x.url.startsWith('http') ? '_blank' : undefined} rel="noreferrer">
                          Open
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <span>{note.message}</span>
              )}
              <span className="ml-auto flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1">
                {(note.extension?.url ?? note.action?.url) && (
                  <a href={(note.extension?.url ?? note.action?.url) as string} className="font-medium text-brand-700 underline" target="_blank" rel="noreferrer" data-testid="open-program">
                    Open {note.extension?.program ?? 'it'}
                  </a>
                )}
                <button type="button" className="font-medium text-brand-700 underline" onClick={props.onTypeIt}>
                  Type it in
                </button>
                <button type="button" onClick={props.onDismissNote} className="text-slate-600 hover:text-slate-900" aria-label="Dismiss">
                  ✕
                </button>
              </span>
            </div>
          </td>
        </tr>
      )}
      {props.typing && (
        <tr className="bg-slate-50" data-testid="quick-balance-row">
          <td className="p-0" />
          <td colSpan={props.cols - 1} className="px-3 py-2">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <QuickBalance accountId={r.id} balance={r.balance} unit={r.unit} program={r.programName} autoFocus onDone={props.onDoneTyping} />
              <button type="button" onClick={props.onDoneTyping} className="text-xs text-slate-600 hover:text-slate-900" aria-label="Close">
                ✕
              </button>
            </div>
          </td>
        </tr>
      )}
      {open &&
        r.subAccounts.map((s, n) => {
          const cs = s.kind === 'CARD' ? cardSubView(s) : null;
          return (
            <tr key={`${r.id}-sub-${n}`} className="bg-slate-50/60 text-xs" data-testid="sub-account">
              <td className="p-0" />
              <td className="py-1.5 pl-12 pr-3 text-slate-800">
                <span>{s.cardProductName ?? s.name}</span>
                {s.last4 && <span className="ml-1.5 font-mono text-slate-600 xl:hidden">••{s.last4}</span>}
                {s.cardNickname && s.cardNickname !== (s.cardProductName ?? s.name) && (
                  <span className="ml-1.5 text-[11px] text-slate-500">({s.cardNickname})</span>
                )}
                {s.accountHolderName && (
                  <span className="ml-1.5 rounded bg-slate-100 px-1 py-0.5 text-[10px] font-medium text-slate-600">
                    {s.accountHolderName}
                  </span>
                )}
                {s.cardholder === 'AUTHORIZED_USER' && <span className="ml-1.5 rounded bg-slate-200 px-1 py-0.5 text-[10px] font-medium text-slate-700">AU</span>}
                {s.suspectIdentity && (
                  <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900">
                    Needs card match
                  </span>
                )}
              </td>
              <td className="hidden px-3 py-1.5 font-mono text-slate-600 xl:table-cell">{s.last4 ? `••${s.last4}` : ''}</td>
              <td className="hidden px-3 py-1.5 text-slate-600 sm:table-cell">
                {s.kind === 'CARD' && cs ? (
                  <div className="space-y-0.5">
                    <span className={clsx('inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-medium ring-1 ring-inset', TONE_CLASS[cs.tone])}>
                      {cs.label}
                    </span>
                    <span className="block text-[11px] text-slate-600">
                      {[s.captureSource ? SOURCE_LABEL[s.captureSource] ?? s.captureSource : null, cs.updated].filter(Boolean).join(' · ') || 'Earning card'}
                    </span>
                    {s.lastError && <span className="block text-[11px] text-red-700">{s.lastError}</span>}
                  </div>
                ) : s.kind === 'STATUS' ? (
                  'Elite status'
                ) : (
                  'Certificate'
                )}
              </td>
              <td className="px-3 py-1.5 text-right tabular-nums text-slate-800">
                {s.balance != null ? num(s.balance) : s.kind === 'CARD' ? '—' : ''}
              </td>
              <td className="hidden px-3 py-1.5 text-right tabular-nums text-slate-800 md:table-cell">{s.valueCents != null ? dollars(s.valueCents) : ''}</td>
              <td className={clsx('hidden px-3 py-1.5 text-right tabular-nums md:table-cell', s.expiringSoon ? 'font-semibold text-amber-800' : 'text-slate-600')}>
                {s.expiresAt ? new Date(s.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''}
                {s.expiringSoon ? ' · <6m' : ''}
              </td>
              <td className="px-2 py-1.5 text-right">
                {s.kind === 'CARD' && r.canRefresh && (
                  <button type="button" onClick={props.onRefresh} className="text-[11px] font-medium text-brand-700 hover:underline" title={`Refresh ${s.name}`}>
                    ↻
                  </button>
                )}
              </td>
            </tr>
          );
        })}
      {open && hasCardSubs && (r.calculatedBalance != null || r.reportedBalance != null || (r.verificationStatus && r.verificationStatus !== 'UNVERIFIED')) && (
        <tr className="bg-slate-50 text-xs text-slate-700" data-testid="reconciliation-summary">
          <td className="p-0" />
          <td colSpan={props.cols - 1} className="py-2 pl-12 pr-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 bg-white px-3 py-1.5">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>
                  Verification:{' '}
                  <strong className={r.verificationStatus === 'MATCHED' ? 'text-emerald-800' : r.verificationStatus === 'MISMATCH' ? 'text-amber-800' : 'text-sky-800'}>
                    {r.verificationStatus === 'MATCHED' && r.reportedBalance == null ? 'Sum of cards (no portal total to compare)' : r.verificationStatus === 'MATCHED' ? '✅ Matched' : r.verificationStatus === 'MISMATCH' ? '⚠ Difference Detected' : 'Partial coverage'}
                  </strong>
                </span>
                {r.calculatedBalance != null && <span className="tabular-nums">Card sum: <strong>{num(r.calculatedBalance)}</strong> {r.unit}</span>}
                {r.verificationStatus === 'PARTIAL' && r.calculatedBalance != null && r.calculatedBalance < r.balance && (
                  <span className="tabular-nums text-slate-600">Preserved total: <strong>{num(r.balance)}</strong> {r.unit}</span>
                )}
                {r.reportedBalance != null && <span className="tabular-nums">Reported total: <strong>{num(r.reportedBalance)}</strong> {r.unit}</span>}
                {r.reconciliationDelta != null && r.reconciliationDelta !== 0 && (
                  <span className="tabular-nums text-amber-800">Diff: <strong>{signed(r.reconciliationDelta)}</strong></span>
                )}
              </div>
              {r.verificationStatus === 'MISMATCH' && (
                <div className="flex items-center gap-2">
                  {r.calculatedBalance != null && (
                    <button type="button" disabled={props.reconciling} onClick={() => props.onReconcile('CALCULATED')} className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 font-medium hover:bg-slate-100" data-testid="reconcile-calculated">
                      Accept card sum
                    </button>
                  )}
                  {r.reportedBalance != null && (
                    <button type="button" disabled={props.reconciling} onClick={() => props.onReconcile('REPORTED')} className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 font-medium hover:bg-slate-100" data-testid="reconcile-reported">
                      Accept reported total
                    </button>
                  )}
                </div>
              )}
            </div>
          </td>
        </tr>
      )}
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
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="add-person-title" className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()} data-testid="add-person-dialog">
        <h2 id="add-person-title" className="mb-4 text-lg font-semibold text-slate-900">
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
      <aside role="dialog" aria-modal="true" aria-labelledby="history-title" className="h-full w-full max-w-md overflow-y-auto bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()} data-testid="history-drawer">
        <div className="mb-4 flex items-center justify-between">
          <h2 id="history-title" className="text-lg font-semibold text-slate-900">
            {r.programName} · {r.member}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close history" className="rounded p-1 text-slate-600 hover:bg-slate-100">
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
            <p className="mt-1 text-xs tabular-nums text-slate-600">
              {hist.data.months[0]?.month} → {hist.data.months[hist.data.months.length - 1]?.month} · change {signed(hist.data.growth.change) || '0'}
            </p>
          </section>
        )}
        {log.data && (
          <>
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-600">Balance changes</h3>
            {log.data.events.length === 0 ? (
              <p className="mb-4 text-sm text-slate-600">None yet.</p>
            ) : (
              <ul className="mb-4 space-y-1 text-sm tabular-nums" data-testid="history-events">
                {log.data.events.map((e, i) => (
                  <li key={i}>
                    {eventLine(e)}
                    {e.note ? <span className="text-slate-600"> · {e.note}</span> : null}
                  </li>
                ))}
              </ul>
            )}
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-600">What each source reported</h3>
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
