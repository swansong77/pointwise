'use client';

import clsx from 'clsx';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Badge, Button, EmptyState, ErrorText, Field, Input, Panel, Select, Spinner } from '@/components/ui';
import { API_BASE, json, useApi } from '@/lib/api';
import { money, shortDate } from '@/lib/format';
import { CERT_LABEL, CertificateView, CertOpportunity, KIND_LABEL, Member, Registry } from '@/lib/loyalty';
import {
  BAND_CLASS,
  BAND_LABEL,
  BUCKET_LABEL,
  CashbackRow,
  certificateCountLine,
  daysText,
  ExpiryDashboard,
  ExpiryItem,
  IMPORT_KIND_LABEL,
  IMPORT_KIND_SHEET,
  importRowTitle,
  ImportKind,
  LoyaltyImportJob,
  LoyaltyImportResult,
  LoyaltySummary,
  looksLikeSheetUrl,
  ProgramTotal,
  RedemptionPlan,
  TYPE_LABEL,
  ValueCreated,
} from '@/lib/loyalty-tracker';
import { useApiMutation, useAuthedQuery } from '@/lib/queries';

const REFRESH = [['loyalty'], ['household'], ['cashback'], ['analytics']] as const;

function useMembers() {
  return useAuthedQuery<Member[]>(['household', 'members'], '/household/members');
}

function BandBadge({ band, children }: { band: ExpiryItem['band']; children: React.ReactNode }) {
  return <span className={clsx('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium', BAND_CLASS[band])}>{children}</span>;
}

// ───────────── expiration dashboard ─────────────

function ExpiryRow({ i }: { i: ExpiryItem }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm" data-testid="expiry-row" data-band={i.band}>
      <div className="min-w-0">
        <p className="font-medium text-slate-900">
          {i.label} <span className="font-normal text-slate-600">· {i.owner}</span>
        </p>
        <p className="text-xs text-slate-600">
          {TYPE_LABEL[i.type]} · {i.balance != null && i.type === 'POINTS' ? `${i.balance.toLocaleString('en-US')} ${i.unit} · ` : ''}
          {shortDate(i.date)} · {i.suggestion}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="text-sm font-semibold tabular-nums">{money(i.valueCents)}</span>
        <BandBadge band={i.band}>{i.daysLeft < 0 ? 'Expired' : daysText(i.daysLeft)}</BandBadge>
      </div>
    </li>
  );
}

/** Certificates by 30 / 60 / 90 / 180 days, points expiring, status and cash back — coloured red, orange, yellow, green. */
export function ExpiryDashboardView({ only }: { only?: 'certificates' }) {
  const q = useAuthedQuery<ExpiryDashboard>(['loyalty', 'expiration-dashboard'], '/loyalty/expiration-dashboard');
  if (q.isLoading) return <Spinner label="Loading expirations" />;
  if (q.error) return <ErrorText error={q.error} />;
  const d = q.data;
  if (!d) return null;
  return (
    <div className="space-y-6" data-testid="expiry-dashboard">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="expiry-buckets">
        {(['D30', 'D60', 'D90', 'D180'] as const).map((b) => (
          <div key={b} className={clsx('rounded-2xl p-4', BAND_CLASS[b === 'D30' ? 'RED' : b === 'D180' ? 'YELLOW' : 'ORANGE'])}>
            <p className="text-xs font-semibold uppercase tracking-wide">{BUCKET_LABEL[b]}</p>
            <p className="mt-1 text-2xl font-semibold">{d.totals[b].count}</p>
            <p className="text-xs">{money(d.totals[b].valueCents)} at stake</p>
          </div>
        ))}
      </div>
      <p className="flex flex-wrap gap-2 text-xs" aria-label="Colour key">
        {(['RED', 'ORANGE', 'YELLOW', 'GREEN', 'EXPIRED'] as const).map((b) => (
          <BandBadge key={b} band={b}>
            {BAND_LABEL[b]}
          </BandBadge>
        ))}
      </p>
      <Panel title="Certificates and travel credits expiring" data-testid="expiry-certificates">
        {(['D30', 'D60', 'D90', 'D180'] as const).every((b) => d.certificates[b].length === 0) ? (
          <p className="text-sm text-slate-600">Nothing expires in the next 180 days.</p>
        ) : (
          (['D30', 'D60', 'D90', 'D180'] as const).map((b) =>
            d.certificates[b].length ? (
              <div key={b} className="mb-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">{BUCKET_LABEL[b]}</h3>
                <ul className="divide-y divide-slate-100">
                  {d.certificates[b].map((i) => (
                    <ExpiryRow key={i.refId} i={i} />
                  ))}
                </ul>
              </div>
            ) : null,
          )
        )}
      </Panel>
      {only !== 'certificates' && (
        <>
          <Panel title="Points expiring" data-testid="expiry-points">
            {d.points.length === 0 ? (
              <p className="text-sm text-slate-600">No points have a known expiry date.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {d.points.map((i, n) => (
                  <ExpiryRow key={`${i.refId}-${n}`} i={i} />
                ))}
              </ul>
            )}
          </Panel>
          {(d.statuses.length > 0 || d.cashback.length > 0) && (
            <Panel title="Status and cash back">
              <ul className="divide-y divide-slate-100">
                {[...d.statuses, ...d.cashback].map((i) => (
                  <ExpiryRow key={i.refId} i={i} />
                ))}
              </ul>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}

// ───────────── household summary ─────────────

function ProgramTable({ rows, empty }: { rows: ProgramTotal[]; empty: string }) {
  if (!rows.length) return <p className="text-sm text-slate-600">{empty}</p>;
  return (
    <ul className="divide-y divide-slate-100 text-sm">
      {rows.map((r) => (
        <li key={r.code ?? r.program} className="py-2">
          <div className="flex justify-between gap-3">
            <span className="font-medium text-slate-900">{r.program}</span>
            <span className="tabular-nums">
              {r.points.toLocaleString('en-US')} {r.unit} · {money(r.valueCents)}
            </span>
          </div>
          <p className="text-xs text-slate-600">{r.members.map((m) => `${m.member} ${m.points.toLocaleString('en-US')}`).join(' · ')}</p>
        </li>
      ))}
    </ul>
  );
}

/** Bank points, airline and hotel points by program, certificates, program credits and cash back for the whole household. */
export function LoyaltySummaryView({ only }: { only?: 'bank' | 'hotels' | 'airlines' }) {
  const q = useAuthedQuery<LoyaltySummary>(['loyalty', 'summary'], '/loyalty/summary');
  if (q.isLoading) return <Spinner label="Loading the household summary" />;
  if (q.error) return <ErrorText error={q.error} />;
  const s = q.data;
  if (!s) return null;
  if (only === 'bank') return <Panel title="Bank rewards" data-testid="summary-bank"><ProgramTable rows={s.bank} empty="No transferable bank points recorded yet." /></Panel>;
  if (only === 'hotels') return <Panel title="Hotel points" data-testid="summary-hotels"><ProgramTable rows={s.hotels} empty="No hotel programs recorded yet." /></Panel>;
  if (only === 'airlines') return <Panel title="Airline miles" data-testid="summary-airlines"><ProgramTable rows={s.airlines} empty="No airline programs recorded yet." /></Panel>;
  // every line of Everything has a tile, so the tiles add up to it (other programs included)
  const c = s.certificates;
  const fx = (cents: number) => money(cents, { fixed: true });
  const programs = (rows: ProgramTotal[]) => (rows.length ? `${rows.length} program${rows.length === 1 ? '' : 's'}` : 'none recorded');
  const credits = s.credits?.count ?? 0;
  const sites = s.cashback.sites.length;
  // each tile: label, value, and up to two short lines of detail (every tile has one, so they read evenly)
  const tiles: Array<{ label: string; cents: number; notes: string[]; total?: true }> = [
    { label: 'Bank programs', cents: s.totals.bankCents, notes: [programs(s.bank)] },
    { label: 'Airlines', cents: s.totals.airlinesCents, notes: [programs(s.airlines)] },
    { label: 'Hotels', cents: s.totals.hotelsCents, notes: [programs(s.hotels)] },
    { label: 'Other programs', cents: s.totals.otherCents, notes: [programs(s.other)] },
    // short enough for one line each in a quarter-width tile
    { label: 'Certificates', cents: s.totals.certificatesCents, notes: [c.count ? `${c.count} certificate${c.count === 1 ? '' : 's'}${c.unvaluedCount ? `, ${c.unvaluedCount} unvalued` : ''}` : 'none recorded', ...(c.estimatedCents ? [`${fx(c.estimatedCents)} estimated`] : [])] },
    { label: 'Program credits', cents: s.totals.creditsCents ?? 0, notes: [credits ? `${credits} credit${credits === 1 ? '' : 's'}` : 'none recorded'] },
    { label: 'Cash back', cents: s.totals.cashbackCents, notes: [sites ? `${sites} balance${sites === 1 ? '' : 's'}` : 'none recorded', ...(s.cashback.pendingCents ? [`${fx(s.cashback.pendingCents)} pending`] : [])] },
    { label: 'Everything', cents: s.totals.totalCents, notes: ['the 7 tiles added up'], total: true },
  ];
  return (
    <div className="space-y-4" data-testid="loyalty-summary">
      {/* 4 × 2 once the main column is wide enough (lg: the sidebar takes ~250px from md up), 2 × 4 below, one column on very narrow phones; never an orphaned row */}
      <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 lg:grid-cols-4" data-testid="summary-tiles">
        {tiles.map((t) => (
          <div
            key={t.label}
            className={`flex h-full min-w-0 flex-col rounded-xl border p-3 ${t.total ? 'border-brand-500/40 bg-brand-50' : 'border-slate-200 bg-white'}`}
            data-testid={`summary-tile-${t.label.toLowerCase().replace(/ /g, '-')}`}
          >
            <p className={`text-xs ${t.total ? 'font-semibold text-brand-700' : 'text-slate-600'}`}>{t.label}</p>
            <p className={`mt-1 whitespace-nowrap text-lg font-semibold tabular-nums ${t.total ? 'text-brand-900' : 'text-slate-900'}`}>{fx(t.cents)}</p>
            {/* label, value and detail start at the same height in every tile; the detail keeps a two-line slot */}
            <div className="min-h-[2rem] pt-1 text-xs leading-4 text-slate-600">
              {t.notes.map((n) => (
                <p key={n} className="break-words">
                  {n}
                </p>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Bank programs"><ProgramTable rows={s.bank} empty="None recorded." /></Panel>
        <Panel title="Airlines"><ProgramTable rows={s.airlines} empty="None recorded." /></Panel>
        <Panel title="Hotels"><ProgramTable rows={s.hotels} empty="None recorded." /></Panel>
      </div>
      <Panel title="By member">
        <ul className="divide-y divide-slate-100 text-sm">
          {s.byMember.map((m) => (
            <li key={m.member} className="flex flex-wrap justify-between gap-2 py-2">
              <span className="font-medium">{m.member}</span>
              <span className="text-slate-700">
                points {money(m.pointsValueCents)} · credits {money(m.creditsCents ?? 0)} · certificates {money(m.certificatesValueCents)}
                {m.certificatesCount ? ` (${certificateCountLine(m.certificatesCount, m.certificatesUnvalued)})` : ''} · cash back {money(m.cashbackCents)} · <strong>{money(m.totalCents)}</strong>
              </span>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}

// ───────────── cash back ─────────────

/** Each member's cash-back balances, as reported or imported; editable. */
export function CashbackBalances() {
  const q = useAuthedQuery<CashbackRow[]>(['loyalty', 'cashback'], '/loyalty/cashback');
  const sites = useAuthedQuery<Array<{ code: string; name: string }>>(['cashback', 'sites'], '/cashback/sites');
  const members = useMembers();
  const [form, setForm] = useState({ profileId: '', siteCode: '', balance: '', pending: '' });
  const save = useApiMutation<void>(() => ({ path: '/loyalty/cashback', method: 'PUT', body: { profileId: form.profileId || (Array.isArray(members.data) ? members.data[0]?.id : undefined), siteCode: form.siteCode || (Array.isArray(sites.data) ? sites.data[0]?.code : undefined), balanceCents: Math.round(Number(form.balance || 0) * 100), pendingCents: Math.round(Number(form.pending || 0) * 100) } }), REFRESH);
  const rows = Array.isArray(q.data) ? q.data : [];
  const siteList = Array.isArray(sites.data) ? sites.data : [];
  const memberList = Array.isArray(members.data) ? members.data : [];
  const total = rows.reduce((s, r) => s + r.balanceCents + r.pendingCents, 0);
  return (
    <Panel title="Cash-back balances" action={<span className="text-sm font-semibold">{money(total)}</span>} data-testid="cashback-balances">
      {q.isLoading ? (
        <Spinner />
      ) : !rows.length ? (
        <p className="text-sm text-slate-600">No balances yet. Add one below or import the tracker.</p>
      ) : (
        <ul className="mb-4 divide-y divide-slate-100 text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap justify-between gap-2 py-2">
              <span>
                <span className="font-medium">{r.site}</span> · {r.member}
              </span>
              <span className="tabular-nums text-slate-700">
                {money(r.balanceCents)}
                {r.pendingCents ? ` + ${money(r.pendingCents)} pending` : ''}
                {r.expiresAt ? ` · expires ${shortDate(r.expiresAt)}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      <form
        className="grid gap-3 sm:grid-cols-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Member" htmlFor="cb-member">
          <Select id="cb-member" value={form.profileId} onChange={(e) => setForm({ ...form, profileId: e.target.value })}>
            {memberList.map((m) => (
              <option key={m.id} value={m.id}>
                {m.nickname}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Site" htmlFor="cb-site">
          <Select id="cb-site" value={form.siteCode} onChange={(e) => setForm({ ...form, siteCode: e.target.value })}>
            {siteList.map((s) => (
              <option key={s.code} value={s.code}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Balance ($)" htmlFor="cb-balance">
          <Input id="cb-balance" inputMode="decimal" value={form.balance} onChange={(e) => setForm({ ...form, balance: e.target.value })} />
        </Field>
        <Field label="Pending ($)" htmlFor="cb-pending">
          <Input id="cb-pending" inputMode="decimal" value={form.pending} onChange={(e) => setForm({ ...form, pending: e.target.value })} />
        </Field>
        <div className="flex items-end">
          <Button type="submit" loading={save.isPending} disabled={!memberList.length || !siteList.length}>
            Save balance
          </Button>
        </div>
      </form>
      {save.error && <ErrorText error={save.error} />}
    </Panel>
  );
}

// ───────────── certificates by kind ─────────────

/** One kind of certificate (free nights, companion, upgrades, travel credits): list, status changes and a quick add. */
export function CertificateList({ category, title }: { category: string; title: string }) {
  const q = useAuthedQuery<CertificateView[]>(['loyalty', 'certificates', category], `/loyalty/certificates?category=${category}`);
  const members = useMembers();
  const [form, setForm] = useState({ profileId: '', name: '', expiresAt: '', value: '', quantity: '1' });
  const credit = category === 'TRAVEL_CREDIT';
  const add = useApiMutation<void>(
    () => ({
      path: '/loyalty/certificates',
      method: 'POST',
      body: {
        profileId: form.profileId || members.data?.[0]?.id,
        category,
        name: form.name,
        quantity: Math.max(1, Number(form.quantity) || 1),
        ...(form.expiresAt ? { expiresAt: form.expiresAt } : {}),
        ...(form.value ? (credit ? { valueCents: Math.round(Number(form.value) * 100) } : { potentialValueCents: Math.round(Number(form.value) * 100) }) : {}),
      },
    }),
    REFRESH,
  );
  const setStatus = useApiMutation<{ id: string; status: string }>(({ id, status }) => ({ path: `/loyalty/certificates/${id}`, method: 'PATCH', body: { status } }), REFRESH);
  const remove = useApiMutation<string>((id) => ({ path: `/loyalty/certificates/${id}`, method: 'DELETE' }), REFRESH);
  const rows = q.data ?? [];
  return (
    <div className="space-y-4">
      <Panel title={title} data-testid="certificate-list">
        {q.isLoading ? (
          <Spinner />
        ) : !rows.length ? (
          <EmptyState title={`No ${title.toLowerCase()} recorded`}>Add one below, or import the Loyalty Membership Tracker.</EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {rows.map((c) => {
              // the same figure the Overview and the Certificates hub add up
              const worth = c.worth ?? { cents: (c.valueCents ?? c.potentialValueCents) * Math.max(1, c.quantity), basis: 'ENTERED' as const };
              const live = c.status === 'AVAILABLE' || c.status === 'RESERVED';
              return (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="certificate-row">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900">
                      {c.name}
                      {c.quantity > 1 ? ` ×${c.quantity}` : ''} <span className="font-normal text-slate-600">· {c.member}</span>
                    </p>
                    <p className="text-xs text-slate-600">
                      {c.program ?? CERT_LABEL[c.category]} · {c.expiresAt ? `expires ${shortDate(c.expiresAt)}` : 'no expiry recorded'}
                      {c.restrictions ? ` · ${c.restrictions}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {worth.basis === 'NONE' ? (
                      <span className="text-xs text-slate-500">no value yet</span>
                    ) : (
                      <span className="tabular-nums font-semibold">
                        {money(worth.cents)}
                        {worth.basis === 'ESTIMATED' && <span className="ml-1 text-xs font-normal text-slate-500">est.</span>}
                      </span>
                    )}
                    <Badge tone={c.status === 'RESERVED' ? 'brand' : live ? 'green' : 'slate'}>{c.status.toLowerCase()}</Badge>
                    {live && (
                      <>
                        {c.status === 'AVAILABLE' ? (
                          <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setStatus.mutate({ id: c.id, status: 'RESERVED' })}>
                            Reserve
                          </Button>
                        ) : (
                          <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setStatus.mutate({ id: c.id, status: 'AVAILABLE' })}>
                            Unreserve
                          </Button>
                        )}
                        <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setStatus.mutate({ id: c.id, status: 'USED' })}>
                          Mark used
                        </Button>
                      </>
                    )}
                    <Button variant="ghost" className="px-2 py-1 text-xs" aria-label={`Delete ${c.name}`} onClick={() => window.confirm(`Delete ${c.name}?`) && remove.mutate(c.id)}>
                      Delete
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
      <Panel title={credit ? 'Add a travel credit' : 'Add a certificate'}>
        <form
          className="grid gap-3 sm:grid-cols-5"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate(undefined, { onSuccess: () => setForm({ ...form, name: '', expiresAt: '', value: '', quantity: '1' }) });
          }}
        >
          <Field label="Member" htmlFor="cert-member">
            <Select id="cert-member" value={form.profileId} onChange={(e) => setForm({ ...form, profileId: e.target.value })}>
              {(members.data ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.nickname}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Name" htmlFor="cert-name">
            <Input id="cert-name" required minLength={2} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={credit ? 'United TravelBank' : 'Hilton Free Night Reward'} />
          </Field>
          <Field label="Expires" htmlFor="cert-exp">
            <Input id="cert-exp" type="date" value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} />
          </Field>
          <Field label={credit ? 'Amount ($)' : 'Value each ($)'} htmlFor="cert-value">
            <Input id="cert-value" inputMode="decimal" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} />
          </Field>
          <div className="flex items-end">
            <Button type="submit" loading={add.isPending} disabled={!form.name.trim()}>
              Add
            </Button>
          </div>
        </form>
        {add.error && <ErrorText error={add.error} />}
      </Panel>
    </div>
  );
}

/** Where each certificate is worth the most, the most urgent first. */
export function CertificateOpportunities() {
  const q = useAuthedQuery<CertOpportunity[]>(['loyalty', 'cert-ops'], '/loyalty/certificates/opportunities');
  if (q.isLoading) return <Spinner />;
  const rows = q.data ?? [];
  return (
    <Panel title="Use these first" data-testid="cert-opportunities">
      {!rows.length ? (
        <p className="text-sm text-slate-600">No unused certificates.</p>
      ) : (
        <ol className="space-y-2 text-sm">
          {rows.map((o) => (
            <li key={o.certId} className="flex flex-wrap items-center justify-between gap-2">
              <span>{o.message}</span>
              <Badge tone={o.urgency === 'HIGH' ? 'red' : o.urgency === 'MEDIUM' ? 'amber' : 'slate'}>{o.urgency.toLowerCase()}</Badge>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

// ───────────── program directory ─────────────

/** Every program and bank currency PointWise knows, with its expiry policy and planning value. */
export function ProgramDirectory() {
  const q = useAuthedQuery<Registry>(['loyalty', 'programs'], '/loyalty/programs');
  const [filter, setFilter] = useState('');
  if (q.isLoading) return <Spinner />;
  if (!q.data) return null;
  const f = filter.toLowerCase();
  const rows = [...q.data.currencies.map((c) => ({ ...c, kind: 'BANK' })), ...q.data.programs].filter((p) => !f || p.name.toLowerCase().includes(f) || (KIND_LABEL[p.kind] ?? p.kind).toLowerCase().includes(f));
  const policy = (p: { policy: { type: string; months: number | null; verified: boolean } }) =>
    p.policy.type === 'NEVER' ? 'Never expires' : p.policy.type === 'ACTIVITY' ? `Expires after ${p.policy.months ?? '?'} months without activity` : p.policy.type === 'FIXED' ? `Expires ${p.policy.months ?? '?'} months after earning` : p.policy.type === 'WHILE_CARD_OPEN' ? 'Kept while a card is open' : 'Expiry policy unknown';
  return (
    <Panel title="Program directory" data-testid="program-directory">
      <Field label="Find a program" htmlFor="dir-filter">
        <Input id="dir-filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Hilton, airline, merchant…" />
      </Field>
      <ul className="mt-3 divide-y divide-slate-100 text-sm">
        {rows.map((p) => (
          <li key={p.code} className="flex flex-wrap justify-between gap-2 py-2">
            <span>
              <span className="font-medium">{p.name}</span> <Badge>{p.kind === 'BANK' ? 'Bank' : KIND_LABEL[p.kind] ?? p.kind}</Badge>
            </span>
            <span className="text-slate-700">
              {policy(p)}
              {p.policy.verified ? '' : ' (unverified)'} · about {p.centsPerPoint}¢ a point
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

// ───────────── redemption planner ─────────────

/** "Family trip to Hawaii, 5 nights": what to use, in order. */
export function RedemptionPlanner() {
  const api = useApi();
  const [form, setForm] = useState({ destination: '', nights: '5', travelers: '2', include: 'BOTH' });
  const plan = useMutation({
    mutationFn: () => api<RedemptionPlan>('/loyalty/redemption-plan', { method: 'POST', ...json({ destination: form.destination, nights: Number(form.nights) || 5, travelers: Number(form.travelers) || 2, include: form.include }) }),
  });
  const p = plan.data;
  return (
    <Panel title="Pay for a trip with rewards" data-testid="redemption-planner">
      <form
        className="grid gap-3 sm:grid-cols-5"
        onSubmit={(e) => {
          e.preventDefault();
          plan.mutate();
        }}
      >
        <Field label="Destination" htmlFor="rp-dest">
          <Input id="rp-dest" required minLength={2} value={form.destination} onChange={(e) => setForm({ ...form, destination: e.target.value })} placeholder="Maui, Hawaii" />
        </Field>
        <Field label="Nights" htmlFor="rp-nights">
          <Input id="rp-nights" type="number" min={1} max={30} value={form.nights} onChange={(e) => setForm({ ...form, nights: e.target.value })} />
        </Field>
        <Field label="Travellers" htmlFor="rp-travelers">
          <Input id="rp-travelers" type="number" min={1} max={10} value={form.travelers} onChange={(e) => setForm({ ...form, travelers: e.target.value })} />
        </Field>
        <Field label="Plan" htmlFor="rp-include">
          <Select id="rp-include" value={form.include} onChange={(e) => setForm({ ...form, include: e.target.value })}>
            <option value="BOTH">Stay and flights</option>
            <option value="HOTEL">Stay only</option>
            <option value="FLIGHT">Flights only</option>
          </Select>
        </Field>
        <div className="flex items-end">
          <Button type="submit" loading={plan.isPending} disabled={form.destination.trim().length < 2}>
            Make a plan
          </Button>
        </div>
      </form>
      {plan.error && <ErrorText error={plan.error} />}
      {p && (
        <div className="mt-4 space-y-3" data-testid="redemption-plan">
          <p className="text-sm font-medium text-slate-900">
            {p.nights} night{p.nights === 1 ? '' : 's'} in {p.destination} for {p.travelers}: about {money(p.totalValueCents)} paid with rewards.
          </p>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            {p.steps.map((s, i) => (
              <li key={i}>
                {s.text} {s.urgent && <Badge tone="amber">Use first</Badge>}
              </li>
            ))}
          </ol>
          <ul className="text-xs text-slate-600">
            {p.assumptions.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

// ───────────── value created ─────────────

export function ValueCreatedView() {
  const q = useAuthedQuery<ValueCreated>(['analytics', 'value-created'], '/analytics/value-created');
  if (q.isLoading) return <Spinner label="Adding up the value created" />;
  if (q.error) return <ErrorText error={q.error} />;
  const v = q.data;
  if (!v) return null;
  const max = Math.max(1, ...v.byMonth.map((m) => m.cents));
  return (
    <div className="space-y-6" data-testid="value-created">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {(
          [
            ['Lifetime', v.lifetime.totalCents],
            ['This year', v.annual.totalCents],
            ['This month', v.monthly.totalCents],
            ['Household', v.household.totalCents],
          ] as const
        ).map(([label, cents]) => (
          <div key={label} className="rounded-2xl border border-slate-200 bg-white p-4" data-testid={`value-${label.toLowerCase().replace(' ', '-')}`}>
            <p className="text-xs uppercase tracking-wide text-slate-600">{label}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{money(cents)}</p>
          </div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Where it came from">
          {v.lifetime.byComponent.length === 0 ? (
            <p className="text-sm text-slate-600">Nothing recorded yet. Redeemed offers, used credits and certificates, and points kept from expiring all count.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {v.lifetime.byComponent.map((c) => (
                <li key={c.component} className="flex justify-between gap-2">
                  <span>{c.label}</span>
                  <span className="tabular-nums font-medium">{money(c.cents)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="Per member">
          <ul className="space-y-1 text-sm">
            {v.perMember.map((m) => (
              <li key={m.member} className="flex justify-between gap-2">
                <span>{m.member}</span>
                <span className="tabular-nums font-medium">{money(m.totalCents)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
      <Panel title="Last twelve months">
        <table className="w-full text-sm">
          <caption className="sr-only">Value created per month</caption>
          <thead>
            <tr className="text-left text-xs text-slate-600">
              <th scope="col" className="py-1 font-medium">Month</th>
              <th scope="col" className="py-1 font-medium">Value</th>
              <th scope="col" className="w-1/2 py-1 font-medium">
                <span className="sr-only">Bar</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {v.byMonth.map((m) => (
              <tr key={m.month}>
                <td className="py-0.5">{m.month}</td>
                <td className="py-0.5 tabular-nums">{money(m.cents)}</td>
                <td className="py-0.5">
                  <div className="h-2 rounded bg-brand-500" style={{ width: `${Math.round((m.cents / max) * 100)}%` }} aria-hidden />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
      <ul className="text-xs text-slate-600">
        {v.notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </div>
  );
}

// ───────────── import and export ─────────────

const RESULT_TONE = { NEW: 'green', UPDATE: 'brand', DUPLICATE: 'slate', SKIPPED: 'amber', ERROR: 'red' } as const;

/** Download one of the tracker's files with the member's sign-in. */
export function useDownload() {
  const { data: session } = useSession();
  return async (path: string, name: string) => {
    const res = await fetch(`${API_BASE}${path}`, { headers: session?.accessToken ? { Authorization: `Bearer ${session.accessToken}` } : {} });
    if (!res.ok) throw new Error('The download failed.');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await res.blob());
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  };
}

/** The Loyalty Membership Tracker: import from Excel, CSV or a Google Sheet (previewed first), and export. */
export function LoyaltyTrackerImport() {
  const api = useApi();
  const qc = useQueryClient();
  const download = useDownload();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [job, setJob] = useState<LoyaltyImportJob | null>(null);
  const [tab, setTab] = useState<ImportKind>('LOYALTY');
  const [msg, setMsg] = useState<string | null>(null);
  const done = (j: LoyaltyImportJob) => {
    setJob(j);
    setMsg(null);
    void qc.invalidateQueries({ queryKey: ['imports'] });
  };
  const upload = useMutation({
    mutationFn: async () => {
      const fd = new FormData();
      fd.append('file', file as File);
      return api<LoyaltyImportJob>('/imports/loyalty', { method: 'POST', body: fd });
    },
    onSuccess: done,
  });
  const fromSheet = useMutation({ mutationFn: () => api<LoyaltyImportJob>('/imports/loyalty/sheet-url', { method: 'POST', ...json({ url: url.trim() }) }), onSuccess: done });
  const commit = useMutation({
    mutationFn: () => api<LoyaltyImportResult>(`/imports/loyalty/${job?.id}/commit`, { method: 'POST' }),
    onSuccess: async () => {
      await Promise.all([['loyalty'], ['household'], ['imports'], ['analytics']].map((k) => qc.invalidateQueries({ queryKey: k })));
    },
  });
  const s = job?.summary;
  const rows = job?.rows.filter((r) => r.kind === tab) ?? [];
  const count = (k: ImportKind) => (k === 'LOYALTY' ? s?.programs : k === 'MEMBERSHIP' ? s?.memberships : k === 'CERTIFICATE' ? s?.certificates : k === 'CREDIT' ? s?.credits : k === 'STATUS' ? s?.statuses : s?.cashback);
  const result = commit.data;
  const memberships = (result?.membershipsCreated ?? 0) + (result?.membershipsUpdated ?? 0);

  return (
    <Panel title="Loyalty Membership Tracker" data-testid="loyalty-import">
      <p className="mb-3 text-sm text-slate-600">
        Programs and points (with their Archived, Don't Expire, Updating and Goal settings), certificates, credits, elite status, cash back and trips for the whole household, from the tracker workbook, a CSV or a Google Sheet. You see every row before anything changes; rows already tracked are marked as duplicates. Only the last 4 characters of an account number are kept.
      </p>
      <div className="mb-4 flex flex-wrap gap-2">
        <Button variant="secondary" type="button" onClick={() => void download('/imports/loyalty/template.xlsx', 'PointWise Loyalty Membership Tracker.xlsx').catch((e) => setMsg((e as Error).message))}>
          Download the empty tracker
        </Button>
        <Button variant="secondary" type="button" data-testid="loyalty-export" onClick={() => void download('/loyalty/export.xlsx', 'PointWise Loyalty Membership Tracker.xlsx').catch((e) => setMsg((e as Error).message))}>
          Export my tracker (.xlsx)
        </Button>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (file) upload.mutate();
          }}
        >
          <Field label="Excel or CSV file" htmlFor="loyalty-file" hint=".xlsx or .csv, up to 5 MB">
            <input id="loyalty-file" ref={fileRef} type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="block w-full text-sm" />
          </Field>
          <Button type="submit" loading={upload.isPending} disabled={!file}>
            Preview the file
          </Button>
          {upload.error && <ErrorText error={upload.error} />}
        </form>
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            fromSheet.mutate();
          }}
        >
          <Field label="Google Sheets link" htmlFor="loyalty-sheet" hint='The sheet must be shared with "anyone with the link", or published to the web as CSV. Nothing is logged in to.'>
            <Input id="loyalty-sheet" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" />
          </Field>
          <Button type="submit" variant="secondary" loading={fromSheet.isPending} disabled={!looksLikeSheetUrl(url)}>
            Preview the sheet
          </Button>
          {fromSheet.error && <ErrorText error={fromSheet.error} />}
        </form>
      </div>
      {msg && <p className="mt-2 text-sm text-red-700">{msg}</p>}

      {job && s && (
        <div className="mt-6 space-y-3" data-testid="loyalty-preview">
          <p className="text-sm text-slate-700">
            Read {s.sheetsRead.map((x) => `${x.name} (${x.rows})`).join(', ') || 'no tracker sheets'}.{s.newMembers.length ? ` New household members: ${s.newMembers.join(', ')}.` : ''}
          </p>
          <div role="tablist" aria-label="Rows by kind" className="flex flex-wrap gap-1">
            {(Object.keys(IMPORT_KIND_LABEL) as ImportKind[]).map((k) => {
              const c = count(k);
              return (
                <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} data-testid={`loyalty-tab-${k}`} className={clsx('rounded-lg px-3 py-1.5 text-sm', tab === k ? 'bg-brand-600 font-semibold text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200')}>
                  {IMPORT_KIND_LABEL[k]} {c ? `(${c.NEW} new, ${c.UPDATE} updated, ${c.DUPLICATE} duplicate${c.ERROR ? `, ${c.ERROR} error` : ''}${c.SKIPPED ? `, ${c.SKIPPED} skipped` : ''})` : ''}
                </button>
              );
            })}
          </div>
          <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 text-sm">
            {rows.length === 0 && <li className="p-3 text-slate-600">No rows of this kind.</li>}
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 p-2" data-testid="loyalty-row">
                <div className="min-w-0">
                  <p>
                    <span className="mr-1 text-xs text-slate-500" title={`${IMPORT_KIND_SHEET[r.kind]} row ${r.rowNumber}`}>
                      Row {r.rowNumber}
                    </span>{' '}
                    <span>{importRowTitle(r.kind, r.data.parsed)}</span>
                    {r.data.parsed.owner ? <span className="text-slate-600"> · {String(r.data.parsed.owner)}</span> : null}
                  </p>
                  {r.message ? <p className="text-xs text-slate-600">{r.message}</p> : null}
                </div>
                <Badge tone={RESULT_TONE[r.result]}>{r.result.toLowerCase()}</Badge>
              </li>
            ))}
          </ul>
          {job.errors.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer text-slate-700">{job.errors.length} problem{job.errors.length === 1 ? '' : 's'} in the file</summary>
              <ul className="mt-1 list-disc pl-5 text-slate-700">
                {job.errors.slice(0, 50).map((e, i) => (
                  <li key={i}>
                    {e.sheet} row {e.row}: {e.message}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {!result ? (
            <div className="flex gap-2">
              <Button type="button" onClick={() => commit.mutate()} loading={commit.isPending} disabled={job.status !== 'PREVIEW'} data-testid="loyalty-commit">
                Import these rows
              </Button>
              <Button type="button" variant="ghost" onClick={() => setJob(null)}>
                Cancel
              </Button>
            </div>
          ) : (
            <p className="rounded-lg bg-green-50 p-3 text-sm text-green-900" data-testid="loyalty-result" role="status">
              Imported: {result.accountsCreated} new and {result.accountsUpdated} updated accounts,{memberships ? ` ${memberships} memberships${result.accountsMovedToMemberships ? ` (${result.accountsMovedToMemberships} moved from Loyalty programs)` : ''},` : ''} {result.certificatesCreated} certificates, {(result.creditsCreated ?? 0) + (result.creditsUpdated ?? 0)} credits, {result.statusesCreated + result.statusesUpdated} statuses, {result.cashbackUpdated} cash-back balances{result.tripsCreated ? `, ${result.tripsCreated} trip${result.tripsCreated === 1 ? '' : 's'}` : ''}
              {result.membersCreated ? `, ${result.membersCreated} new member${result.membersCreated === 1 ? '' : 's'}` : ''}.{result.failed.length ? ` ${result.failed.length} row(s) could not be applied.` : ''}{' '}
              <Link href="/loyalty" className="underline">
                See your loyalty assets
              </Link>
            </p>
          )}
          {commit.error && <ErrorText error={commit.error} />}
        </div>
      )}
    </Panel>
  );
}
