'use client';

import clsx from 'clsx';
import Link from 'next/link';
import { useState } from 'react';
import { Button, EmptyState, ErrorText, Field, Input, PageHeader, Panel, Select, Spinner } from '@/components/ui';
import { byMonth, dollars, type Trip, type TripKind, TRIP_ICON, tripDates } from '@/lib/accounts-dashboard';
import type { Member } from '@/lib/loyalty';
import { useApiMutation, useAuthedQuery } from '@/lib/queries';

const KEYS = [['trips']] as const;
const KINDS: Array<[TripKind, string]> = [
  ['FLIGHT', 'Flight'],
  ['HOTEL', 'Hotel'],
  ['CAR', 'Car rental'],
  ['TRAIN', 'Train'],
  ['CRUISE', 'Cruise'],
  ['OTHER', 'Other'],
];

/** Trips & bookings (AwardWallet parity): a timeline from booking e-mails and what you add yourself. */
export function TripsView() {
  const [when, setWhen] = useState<'upcoming' | 'past'>('upcoming');
  const q = useAuthedQuery<Trip[]>(['trips', when], `/trips?when=${when}`);
  const remove = useApiMutation<string>((id) => ({ path: `/trips/${id}`, method: 'DELETE' }), KEYS);
  return (
    <div className="space-y-6" data-testid="trips">
      <PageHeader title="Trips & bookings" subtitle="Flights, stays and cars from your booking e-mails and what you add here, by household member." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-4">
          <div role="tablist" aria-label="Upcoming or past" className="flex gap-1 border-b border-slate-200">
            {(['upcoming', 'past'] as const).map((w) => (
              <button key={w} role="tab" type="button" aria-selected={when === w} onClick={() => setWhen(w)} data-testid={`trips-${w}`} className={clsx('-mb-px border-b-2 px-3 py-2 text-sm', when === w ? 'border-brand-600 font-semibold text-brand-700' : 'border-transparent text-slate-600')}>
                {w === 'upcoming' ? 'Upcoming' : 'Past'}
              </button>
            ))}
          </div>
          {q.isLoading && <Spinner />}
          <ErrorText error={q.error ?? remove.error} />
          {q.data && q.data.length === 0 && <EmptyState title={when === 'upcoming' ? 'No upcoming trips' : 'No past trips'}>Forward booking confirmations to your PointWise address, paste one, or add a trip.</EmptyState>}
          {q.data &&
            byMonth(q.data).map((m) => (
              <section key={m.month} aria-label={m.month}>
                <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-600">{m.month}</h2>
                <ol className="space-y-2 border-l-2 border-slate-200 pl-4" data-testid="trip-month">
                  {m.trips.map((t) => (
                    <li key={t.id} className="relative rounded-lg border border-slate-200 bg-white p-3 text-sm" data-testid="trip">
                      <span className="absolute -left-[27px] top-3 text-base" aria-hidden>
                        {TRIP_ICON[t.kind]}
                      </span>
                      <div className="flex flex-wrap items-baseline gap-x-2">
                        <span className="font-medium text-slate-900">{t.title}</span>
                        <span className="tabular-nums text-slate-600">{tripDates(t)}</span>
                        {t.state === 'NOW' && <span className="rounded bg-emerald-100 px-1.5 text-xs font-semibold text-emerald-800">Now</span>}
                        <button type="button" className="ml-auto text-xs text-slate-600 hover:text-red-700" onClick={() => remove.mutate(t.id)} aria-label={`Remove ${t.title}`}>
                          Remove
                        </button>
                      </div>
                      <p className="text-xs text-slate-600">
                        {[t.provider, t.member, t.confirmationLast4 ? `conf. ••${t.confirmationLast4}` : null, t.pointsUsed ? `${t.pointsUsed.toLocaleString('en-US')} points` : null, t.cashCents ? dollars(t.cashCents) : null, t.source === 'EMAIL' ? 'from e-mail' : null].filter(Boolean).join(' · ')}
                      </p>
                      {t.notes && <p className="mt-1 text-xs text-slate-700">{t.notes}</p>}
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          <p className="text-xs text-slate-600">
            Planning the next one? <Link href="/loyalty?tab=award" className="text-brand-700 underline">Award planner</Link> · <Link href="/travel" className="text-brand-700 underline">Travel planner</Link>
          </p>
        </div>
        <div className="space-y-4">
          <AddTrip />
          <PasteEmail />
        </div>
      </div>
    </div>
  );
}

function MemberField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const m = useAuthedQuery<Member[]>(['household', 'members'], '/household/members');
  return (
    <Field label="Who" htmlFor="trip-member">
      <Select id="trip-member" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Household</option>
        {(m.data ?? []).map((x) => (
          <option key={x.id} value={x.id}>
            {x.nickname}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function AddTrip() {
  const empty = { kind: 'FLIGHT' as TripKind, provider: '', title: '', start: '', end: '', confirmation: '', member: '' };
  const [f, setF] = useState(empty);
  const add = useApiMutation<Record<string, unknown>>((b) => ({ path: '/trips', method: 'POST', body: b }), KEYS);
  const valid = f.provider.trim() && f.title.trim() && f.start && (!f.end || f.end >= f.start);
  return (
    <Panel title="Add a trip">
      <form
        className="grid gap-3"
        data-testid="add-trip"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate(
            {
              kind: f.kind,
              provider: f.provider.trim(),
              title: f.title.trim(),
              startAt: new Date(`${f.start}T00:00:00Z`).toISOString(),
              ...(f.end ? { endAt: new Date(`${f.end}T00:00:00Z`).toISOString() } : {}),
              ...(f.confirmation.trim() ? { confirmation: f.confirmation.trim() } : {}),
              ...(f.member ? { profileId: f.member } : {}),
            },
            { onSuccess: () => setF(empty) },
          );
        }}
      >
        <Field label="Kind" htmlFor="trip-kind">
          <Select id="trip-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as TripKind })}>
            {KINDS.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Airline, hotel or company" htmlFor="trip-provider">
          <Input id="trip-provider" value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })} maxLength={80} />
        </Field>
        <Field label="What" htmlFor="trip-title" hint="e.g. SFO → JFK, or the hotel's name">
          <Input id="trip-title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={160} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="From" htmlFor="trip-start">
            <Input id="trip-start" type="date" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} />
          </Field>
          <Field label="To (optional)" htmlFor="trip-end">
            <Input id="trip-end" type="date" value={f.end} min={f.start} onChange={(e) => setF({ ...f, end: e.target.value })} />
          </Field>
        </div>
        <Field label="Confirmation (optional)" htmlFor="trip-conf" hint="Only the last 4 characters are kept.">
          <Input id="trip-conf" value={f.confirmation} onChange={(e) => setF({ ...f, confirmation: e.target.value })} autoComplete="off" />
        </Field>
        <MemberField value={f.member} onChange={(v) => setF({ ...f, member: v })} />
        <Button type="submit" disabled={!valid} loading={add.isPending} data-testid="trip-save">
          Add trip
        </Button>
        <ErrorText error={add.error} />
      </form>
    </Panel>
  );
}

/** Paste a confirmation e-mail: read here and on the server, saved as a trip, the text not kept. */
function PasteEmail() {
  const [f, setF] = useState({ fromDomain: '', subject: '', text: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const imp = useApiMutation<typeof f, { saved: boolean; reason?: string; trip?: Trip }>((b) => ({ path: '/trips/import/email', method: 'POST', body: b }), KEYS);
  return (
    <Panel title="Paste a booking e-mail">
      <form
        className="grid gap-3"
        data-testid="paste-trip"
        onSubmit={(e) => {
          e.preventDefault();
          imp.mutate(f, { onSuccess: (r) => { setMsg(r.saved ? `Added: ${r.trip?.title}` : r.reason ?? 'Nothing added.'); if (r.saved) setF({ fromDomain: '', subject: '', text: '' }); } });
        }}
      >
        <Field label="Sender's domain" htmlFor="paste-domain" hint="e.g. united.com">
          <Input id="paste-domain" value={f.fromDomain} onChange={(e) => setF({ ...f, fromDomain: e.target.value })} />
        </Field>
        <Field label="Subject" htmlFor="paste-subject">
          <Input id="paste-subject" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} />
        </Field>
        <Field label="E-mail text" htmlFor="paste-text" hint="Read once and not stored.">
          <textarea id="paste-text" rows={5} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </Field>
        <Button type="submit" variant="secondary" disabled={!f.fromDomain.trim() || f.text.trim().length < 10} loading={imp.isPending} data-testid="paste-save">
          Read it
        </Button>
        {msg && <p className="text-sm text-slate-700" role="status" data-testid="paste-result">{msg}</p>}
        <ErrorText error={imp.error} />
      </form>
    </Panel>
  );
}
