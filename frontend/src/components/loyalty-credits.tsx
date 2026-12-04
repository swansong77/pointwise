'use client';

/**
 * Program credits on the Loyalty page: each program's credits (TravelBank cash, Travel Funds, F&B credits…) listed one
 * by one under that program, apart from its points. Points value is an estimate; a credit is cash to spend with the
 * program, so the two are shown as two numbers, and any combined total comes after both.
 */
import clsx from 'clsx';
import { useState } from 'react';
import { BrandLogo } from '@/components/brand-logo';
import { Badge, Button, EmptyState, ErrorText, Field, Input, Panel, Select, Spinner } from '@/components/ui';
import { money } from '@/lib/format';
import { CREDIT_STATUS_LABEL, creditAmountLine, creditExpiryLine, CreditItem, dollarsToCents, ProgramCredits, ProgramCreditsView } from '@/lib/loyalty-credits';
import { BAND_CLASS } from '@/lib/loyalty-tracker';
import { useApiMutation, useAuthedQuery } from '@/lib/queries';

interface HouseholdMember {
  id: string;
  nickname: string;
  relationship?: string;
  isPrimary?: boolean;
}

const REFRESH = [['loyalty'], ['analytics'], ['chief']] as const;
const ROLE: Record<string, string> = { SPOUSE: 'Spouse', PARTNER: 'Partner', CHILD: 'Child', PARENT: 'Parent', BUSINESS_PARTNER: 'Business partner' };
const memberLabel = (m: HouseholdMember) => (m.isPrimary ? `${m.nickname} (Me)` : ROLE[m.relationship ?? ''] ? `${m.nickname} (${ROLE[m.relationship ?? '']})` : m.nickname);

function Stat({ label, value, hint, tone, testId }: { label: string; value: string; hint?: string; tone?: string; testId: string }) {
  return (
    <div className="rounded-lg border border-slate-200 p-3" data-testid={testId}>
      <dt className="text-xs text-slate-600">{label}</dt>
      <dd className={clsx('text-lg font-semibold tabular-nums', tone)}>{value}</dd>
      {hint && <p className="text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

// ───────────── one credit ─────────────

function CreditRow({ c, showMember }: { c: CreditItem; showMember: boolean }) {
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [f, setF] = useState({ balance: '', annual: '', resets: '', expiresAt: '', source: '', notes: '' });
  const patch = useApiMutation<Record<string, unknown>>((body) => ({ path: `/loyalty/program-credits/${c.id}`, method: 'PATCH', body }), REFRESH);
  const remove = useApiMutation<void>(() => ({ path: `/loyalty/program-credits/${c.id}`, method: 'DELETE' }), REFRESH);
  const open = () => {
    setF({ balance: (c.balanceCents / 100).toFixed(2), annual: c.annualCents != null ? (c.annualCents / 100).toFixed(2) : '', resets: c.resets ?? '', expiresAt: c.expiresAt ?? '', source: c.source ?? '', notes: c.notes ?? '' });
    setEditing(true);
  };
  const id = `credit-${c.id}`;
  return (
    <li className={clsx('py-3', !c.live && 'opacity-70')} data-testid="program-credit" data-credit-id={c.id} data-member={c.member}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-slate-900">
            {c.type}
            {showMember && <span className="font-normal text-slate-600"> · {c.member}</span>}
          </p>
          <p className="text-sm text-slate-700" data-testid="credit-amount">{creditAmountLine(c)}</p>
          <p className="text-xs text-slate-600">
            {creditExpiryLine(c)}
            {c.source ? ` · from ${c.source}` : ''}
            {c.notes ? ` · ${c.notes}` : ''}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {c.live ? (
            <span className={clsx('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium', BAND_CLASS[c.band])} data-testid="credit-band">
              {c.expiringSoon ? 'Expires soon' : c.status === 'RESERVED' ? 'Reserved' : 'Available'}
            </span>
          ) : (
            <Badge tone="slate">{CREDIT_STATUS_LABEL[c.status]}</Badge>
          )}
        </div>
      </div>
      <div className="mt-1 flex flex-wrap gap-3 text-xs">
        <button type="button" className="text-brand-700 hover:underline" onClick={() => (editing ? setEditing(false) : open())} aria-expanded={editing}>
          {editing ? 'Close' : 'Edit'}
        </button>
        {c.live ? (
          <>
            <button type="button" className="text-brand-700 hover:underline" onClick={() => patch.mutate({ status: 'USED' })}>Mark used</button>
            <button type="button" className="text-brand-700 hover:underline" onClick={() => patch.mutate({ status: 'EXPIRED' })}>Mark expired</button>
          </>
        ) : (
          <button type="button" className="text-brand-700 hover:underline" onClick={() => patch.mutate({ status: 'AVAILABLE' })}>Mark available</button>
        )}
        {confirmDelete ? (
          <>
            <button type="button" className="font-semibold text-red-700 hover:underline" onClick={() => remove.mutate()}>Delete this credit</button>
            <button type="button" className="text-slate-600 hover:underline" onClick={() => setConfirmDelete(false)}>Keep it</button>
          </>
        ) : (
          <button type="button" className="text-red-700 hover:underline" onClick={() => setConfirmDelete(true)}>Delete</button>
        )}
      </div>
      <ErrorText error={patch.error ?? remove.error} />
      {editing && (
        <form
          className="mt-2 grid gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-3"
          data-testid="credit-edit"
          onSubmit={(e) => {
            e.preventDefault();
            patch.mutate(
              { balanceCents: dollarsToCents(f.balance) ?? 0, annualCents: dollarsToCents(f.annual), resets: f.resets.trim() || null, expiresAt: f.expiresAt ? new Date(f.expiresAt).toISOString() : null, source: f.source.trim() || null, notes: f.notes.trim() || null },
              { onSuccess: () => setEditing(false) },
            );
          }}
        >
          <Field label="Balance ($)" htmlFor={`${id}-bal`}><Input id={`${id}-bal`} inputMode="decimal" value={f.balance} onChange={(e) => setF({ ...f, balance: e.target.value })} /></Field>
          <Field label="Annual value ($)" htmlFor={`${id}-ann`}><Input id={`${id}-ann`} inputMode="decimal" value={f.annual} onChange={(e) => setF({ ...f, annual: e.target.value })} /></Field>
          <Field label="Resets" htmlFor={`${id}-res`}><Input id={`${id}-res`} value={f.resets} placeholder="Calendar year" onChange={(e) => setF({ ...f, resets: e.target.value })} /></Field>
          <Field label="Expires" htmlFor={`${id}-exp`}><Input id={`${id}-exp`} type="date" value={f.expiresAt} onChange={(e) => setF({ ...f, expiresAt: e.target.value })} /></Field>
          <Field label="Source card" htmlFor={`${id}-src`}><Input id={`${id}-src`} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></Field>
          <Field label="Notes" htmlFor={`${id}-notes`}><Input id={`${id}-notes`} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
          <div className="flex gap-2 sm:col-span-3">
            <Button type="submit" loading={patch.isPending}>Save</Button>
            <Button type="button" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </li>
  );
}

// ───────────── adding a credit ─────────────

function AddCredit({ program, members, defaultMemberId, onDone }: { program: Pick<ProgramCredits, 'program' | 'programCode' | 'key'> | null; members: HouseholdMember[]; defaultMemberId: string; onDone: () => void }) {
  const [f, setF] = useState({ programName: '', memberId: defaultMemberId, type: '', balance: '', annual: '', resets: '', expiresAt: '', source: '', notes: '' });
  const add = useApiMutation<Record<string, unknown>>((body) => ({ path: '/loyalty/program-credits', method: 'POST', body }), REFRESH);
  const id = `add-credit-${program?.key ?? 'new'}`;
  const programOf = () => (program ? (program.programCode ? { programCode: program.programCode } : { programName: program.program }) : { programName: f.programName.trim() });
  return (
    <form
      className="mt-2 grid gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-3"
      data-testid="credit-add"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate(
          {
            profileId: f.memberId || members[0]?.id,
            ...programOf(),
            type: f.type.trim(),
            ...(dollarsToCents(f.balance) != null && { balanceCents: dollarsToCents(f.balance) }),
            ...(dollarsToCents(f.annual) != null && { annualCents: dollarsToCents(f.annual) }),
            ...(f.resets.trim() && { resets: f.resets.trim() }),
            ...(f.expiresAt && { expiresAt: new Date(f.expiresAt).toISOString() }),
            ...(f.source.trim() && { source: f.source.trim() }),
            ...(f.notes.trim() && { notes: f.notes.trim() }),
          },
          { onSuccess: onDone },
        );
      }}
    >
      {!program && (
        <Field label="Program" htmlFor={`${id}-prog`}><Input id={`${id}-prog`} value={f.programName} placeholder="Southwest Rapid Rewards" onChange={(e) => setF({ ...f, programName: e.target.value })} /></Field>
      )}
      <Field label="Household member" htmlFor={`${id}-member`}>
        <Select id={`${id}-member`} value={f.memberId || members[0]?.id || ''} onChange={(e) => setF({ ...f, memberId: e.target.value })}>
          {members.map((m) => (
            <option key={m.id} value={m.id}>{memberLabel(m)}</option>
          ))}
        </Select>
      </Field>
      <Field label="Credit type" htmlFor={`${id}-type`}><Input id={`${id}-type`} value={f.type} placeholder="TravelBank cash" onChange={(e) => setF({ ...f, type: e.target.value })} /></Field>
      <Field label="Balance ($)" htmlFor={`${id}-bal`}><Input id={`${id}-bal`} inputMode="decimal" value={f.balance} onChange={(e) => setF({ ...f, balance: e.target.value })} /></Field>
      <Field label="Annual value ($)" htmlFor={`${id}-ann`}><Input id={`${id}-ann`} inputMode="decimal" value={f.annual} onChange={(e) => setF({ ...f, annual: e.target.value })} /></Field>
      <Field label="Resets" htmlFor={`${id}-res`}><Input id={`${id}-res`} value={f.resets} placeholder="Calendar year" onChange={(e) => setF({ ...f, resets: e.target.value })} /></Field>
      <Field label="Expires" htmlFor={`${id}-exp`}><Input id={`${id}-exp`} type="date" value={f.expiresAt} onChange={(e) => setF({ ...f, expiresAt: e.target.value })} /></Field>
      <Field label="Source card" htmlFor={`${id}-src`}><Input id={`${id}-src`} value={f.source} placeholder="United Explorer" onChange={(e) => setF({ ...f, source: e.target.value })} /></Field>
      <Field label="Notes" htmlFor={`${id}-notes`}><Input id={`${id}-notes`} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      <div className="flex gap-2 sm:col-span-3">
        <Button type="submit" loading={add.isPending} disabled={f.type.trim().length < 2 || (!program && f.programName.trim().length < 2)}>Add credit</Button>
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
      <ErrorText error={add.error} />
    </form>
  );
}

// ───────────── one program ─────────────

function ProgramCard({ g, members, defaultMemberId, showMember }: { g: ProgramCredits; members: HouseholdMember[]; defaultMemberId: string; showMember: boolean }) {
  const [adding, setAdding] = useState(false);
  const has = g.credits.length > 0;
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-4" data-testid="credit-program" data-program={g.program}>
      <div className="flex flex-wrap items-center gap-2">
        <BrandLogo brand={{ code: g.programCode, name: g.program }} name={g.program} size="md" decorative />
        <h3 className="font-semibold text-slate-900">{g.program}</h3>
        {g.expiringSoonCents > 0 && <Badge tone="red">{money(g.expiringSoonCents)} expiring soon</Badge>}
        <dl className="ml-auto flex gap-4 text-sm">
          <div data-testid="program-points-value">
            <dt className="text-xs text-slate-600">Points value</dt>
            <dd className="tabular-nums">{g.accounts ? money(g.pointsValueCents) : '—'}</dd>
          </div>
          <div data-testid="program-credits-total">
            <dt className="text-xs text-slate-600">Credits</dt>
            <dd className={clsx('font-semibold tabular-nums', g.creditsCents > 0 ? 'text-emerald-700' : 'text-slate-500')}>{money(g.creditsCents)}</dd>
          </div>
        </dl>
      </div>
      {has && (
        <ul className="mt-2 divide-y divide-slate-100" aria-label={`${g.program} credits`}>
          {g.credits.map((c) => (
            <CreditRow key={c.id} c={c} showMember={showMember} />
          ))}
        </ul>
      )}
      {adding ? (
        <AddCredit program={g} members={members} defaultMemberId={defaultMemberId} onDone={() => setAdding(false)} />
      ) : (
        <button type="button" className="mt-2 text-xs text-brand-700 hover:underline" onClick={() => setAdding(true)}>
          {has ? 'Add another credit' : 'No credits · add one'}
        </button>
      )}
    </li>
  );
}

// ───────────── the tab ─────────────

export function ProgramCreditsTab() {
  const members = useAuthedQuery<HouseholdMember[]>(['household', 'members'], '/household/members');
  const [memberId, setMemberId] = useState('');
  const [addingOther, setAddingOther] = useState(false);
  const q = useAuthedQuery<ProgramCreditsView>(['loyalty', 'program-credits', memberId], `/loyalty/program-credits${memberId ? `?memberId=${encodeURIComponent(memberId)}` : ''}`);
  const list = members.data ?? [];
  const defaultMemberId = memberId || list.find((m) => m.isPrimary)?.id || list[0]?.id || '';
  const v = q.data;
  const withCredits = v?.programs.filter((g) => g.credits.length > 0) ?? [];
  const without = v?.programs.filter((g) => g.credits.length === 0) ?? [];
  return (
    <div className="space-y-5" data-testid="program-credits-tab">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Household member" htmlFor="credits-member">
          <Select id="credits-member" value={memberId} onChange={(e) => setMemberId(e.target.value)}>
            <option value="">Everyone</option>
            {list.map((m) => (
              <option key={m.id} value={m.id}>{memberLabel(m)}</option>
            ))}
          </Select>
        </Field>
        <p className="text-sm text-slate-600">Credits are cash to spend with the program. Points value is an estimate (¢ per point), so the two are kept apart.</p>
      </div>
      {q.isLoading && <Spinner label="Loading program credits" />}
      <ErrorText error={q.error} />
      {v && (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Points value" value={money(v.totals.pointsValueCents)} hint="Estimate, at each program's ¢ per point" testId="credits-points-value" />
            <Stat label="Program credits" value={money(v.totals.creditsCents)} hint={`${v.totals.liveCredits} available`} tone="text-emerald-700" testId="credits-total" />
            <Stat label="Credits expiring in 30 days" value={money(v.totals.expiringSoonCents)} tone={v.totals.expiringSoonCents > 0 ? 'text-red-700' : undefined} testId="credits-expiring" />
            <Stat label="Points value + credits" value={money(v.totals.combinedCents)} testId="credits-combined" />
          </dl>
          {!memberId && v.byMember.length > 1 && (
            <Panel title="By member">
              <ul className="divide-y divide-slate-100 text-sm" data-testid="credits-by-member">
                {v.byMember.map((m) => (
                  <li key={m.memberId} className="flex flex-wrap justify-between gap-2 py-1.5">
                    <span className="font-medium">{m.member}</span>
                    <span className="text-slate-700">points {money(m.pointsValueCents)} · credits <strong className="text-emerald-700">{money(m.creditsCents)}</strong></span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          {withCredits.length === 0 && <EmptyState title="No program credits yet">Add TravelBank cash, Travel Funds or a hotel credit under its program below, or import the Credits tab of the tracker.</EmptyState>}
          {withCredits.length > 0 && (
            <ul className="space-y-3" data-testid="programs-with-credits">
              {withCredits.map((g) => (
                <ProgramCard key={g.key} g={g} members={list} defaultMemberId={defaultMemberId} showMember={!memberId} />
              ))}
            </ul>
          )}
          {without.length > 0 && (
            <details className="rounded-xl border border-slate-200 bg-white p-4" data-testid="programs-without-credits">
              <summary className="cursor-pointer text-sm font-medium text-slate-700">Programs without credits ({without.length})</summary>
              <ul className="mt-3 space-y-3">
                {without.map((g) => (
                  <ProgramCard key={g.key} g={g} members={list} defaultMemberId={defaultMemberId} showMember={!memberId} />
                ))}
              </ul>
            </details>
          )}
          <div>
            {addingOther ? (
              <Panel title="Add a credit to another program">
                <AddCredit program={null} members={list} defaultMemberId={defaultMemberId} onDone={() => setAddingOther(false)} />
              </Panel>
            ) : (
              <Button type="button" variant="secondary" onClick={() => setAddingOther(true)}>Add a credit to another program</Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
